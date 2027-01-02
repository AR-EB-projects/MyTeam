"""Local tests. The manager uses temporary paths and stub service commands."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from contextlib import redirect_stdout
import errno
import hashlib
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest.mock import patch

HERE = Path(__file__).parent
loader = importlib.machinery.SourceFileLoader("release", str(HERE / "myteam-release"))
spec = importlib.util.spec_from_loader(loader.name, loader)
release = importlib.util.module_from_spec(spec)
loader.exec_module(release)
A = "20260101-0000-aaaaaaaaaaaa"
B = "20260101-0001-bbbbbbbbbbbb"
C = "20260101-0002-cccccccccccc"


def run_watch(base):
    # This process shares only the temporary service state and the actual lock.
    base = Path(base)

    def run(*args, **kwargs):
        assert args[3:] == ("/usr/bin/systemctl", "stop", release.SERVICE)
        (base / "running").unlink(missing_ok=True)

    manager = release.Releases(base, base / "hashes", run=run, trial_path=base / "trial")
    (base / "watch-ready").touch()
    release.dispatch(manager, ["watch"])
    (base / "watch-done").touch()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        for name in ("releases", "uploads", "shared/cache", "healthy"):
            (self.base / name).mkdir(parents=True)
        self.config = self.base / "shared/synthetic.cfg"
        self.hashes = self.base / "hashes"
        self.values = {
            "APP_ENV": "staging", "APP_BASE_URL": "https://staging.myteam7.com",
            "DATABASE_URL": "postgresql://myteam_staging:" + "x" * 32 + "@127.0.0.1:5432/myteam_staging?sslmode=disable&connection_limit=4",
            "DIRECT_URL": "postgresql://myteam_staging:" + "x" * 32 + "@127.0.0.1:5432/myteam_staging?sslmode=disable",
            "IRISPAY_ENABLED": "false", "ADMIN_SESSION_SECRET": "a" * 32, "CRON_SECRET": "b" * 32,
        }
        self.write_config()
        self.hashes.write_text(release.sha("synthetic-unrelated") + "\n")
        self.hashes.chmod(0o600)
        self.calls = []
        self.bad = set()
        self.bad_pages = {}
        self.running = None
        self.now = 0
        self.ready_at = 0
        self.migrations = []
        self.fail_migration = False
        self.fail_seed = False
        self.fail_load = False
        self.loaded = []
        self.seeded = False
        self.active_jobs = set()
        self.fail_watcher = False
        self.watcher = None
        self.manager = release.Releases(self.base, self.hashes, run=self.run_command,
                                        sleep=self.advance, clock=lambda: self.now, process_cwd=self.process_cwd,
                                        cache_owner=(os.getuid(), os.getgid()), trial_path=self.base / "trial",
                                        config=self.config, sync_files=lambda: None)

    def advance(self, seconds):
        self.now += seconds

    def write_config(self, extra=""):
        self.config.write_text("".join(f"{name}={value}\n" for name, value in self.values.items()) + extra)
        self.config.chmod(0o600)

    @property
    def running(self):
        path = self.base / "running"
        return path.read_text() if path.exists() else None

    @running.setter
    def running(self, value):
        path = self.base / "running"
        if value is None:
            path.unlink(missing_ok=True)
        else:
            path.write_text(value)

    def wait_for_path(self, name):
        deadline = time.monotonic() + 5
        while not (self.base / name).exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue((self.base / name).exists(), name)

    def run_command(self, *args, **kwargs):
        if args[0] == "/usr/bin/timeout":
            self.assertEqual(args[:4], ("/usr/bin/timeout", "--kill-after=10s", "640s", "/usr/bin/systemctl"))
            args = args[3:]
        self.calls.append(args)
        if args[0].endswith("systemd-run"):
            self.assertFalse(kwargs.get("pass_fds"))
            self.assertEqual(args[1:4], ("--collect", "--no-block", "--property=Type=exec"))
            self.assertRegex(args[4], r"^--unit=myteam-staging-watch-[0-9]+\.service$")
            self.assertEqual(args[5:], ("/usr/local/sbin/myteam-release", "watch"))
            if self.fail_watcher:
                raise subprocess.CalledProcessError(1, args)
            for name in ("watch-ready", "watch-done"):
                (self.base / name).unlink(missing_ok=True)
            self.watcher = subprocess.Popen([sys.executable, "-c",
                "from test_release import run_watch; import sys; run_watch(sys.argv[1])", str(self.base)],
                cwd=HERE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
            self.wait_for_path("watch-ready")
            # The watcher must wait for the real lock, even before maintenance starts.
            with self.assertRaises(subprocess.TimeoutExpired):
                self.watcher.wait(timeout=0.1)
            return None
        if args[0].endswith("systemctl"):
            action, unit = args[1], args[-1]
            if action == "show":
                if "--property=ExecMainStatus" in args:
                    return "23\n"
                if "--property=ActiveState" in args:
                    if unit.startswith("myteam-staging-watch-"):
                        return "active\n" if self.watcher and self.watcher.poll() is None else "failed\n"
                    return "activating\n" if unit in self.active_jobs else "inactive\n"
                return "123\n" if self.running else "0\n"
            if action == "is-active":
                return "active\n" if self.running else "inactive\n"
            if unit == release.SERVICE:
                if action == "stop":
                    self.running = None
                else:
                    if self.manager.flag.exists() and not self.manager.trial_path.exists():
                        raise subprocess.CalledProcessError(1, args)
                    self.running = self.manager.pointer("current")
            elif action == "start" and "migrate@" in unit:
                self.assertIsNone(self.running)
                self.assertTrue(self.manager.flag.is_file())
                release_id = unit.split("@", 1)[1].removesuffix(".service")
                self.migrations.append(release_id)
                if self.fail_migration:
                    raise subprocess.CalledProcessError(1, args)
            elif action == "start" and unit == "myteam-staging-load.service":
                self.assertIsNone(self.running)
                self.assertEqual(self.manager.maintenance()["operation"], "load-data")
                self.loaded.append((self.base / "uploads/.load-data").read_bytes())
                if self.fail_load:
                    raise subprocess.CalledProcessError(1, args)
            elif action == "start" and "seed" in unit:
                self.assertIsNone(self.running)
                self.assertTrue(self.manager.flag.is_file())
                if self.fail_seed:
                    raise subprocess.CalledProcessError(1, args)
                self.seeded = True
        if args[0].endswith("curl"):
            if not self.running or self.now < self.ready_at:
                raise subprocess.CalledProcessError(1, args)
            if args[-1].endswith("/api/health"):
                return json.dumps({"status": "unavailable" if self.running in self.bad else "ok"})
            self.assertIn(args[-1], ("http://127.0.0.1:3003/", "http://127.0.0.1:3003/admin/login"))
            self.assertIn("--max-filesize", args)
            self.assertIn("--output", args)
            self.assertIn("/dev/null", args)
            self.assertNotIn("--location", args)
            return self.bad_pages.get((self.running, args[-1]), "200")
        return None

    def process_cwd(self, _pid):
        return self.base / "releases" / self.running

    def service_calls(self):
        return [(args[1], args[-1]) for args in self.calls
                if args[0].endswith("systemctl") and args[1] in {"stop", "start", "restart"}]

    def make_archive(self, release_id, marker=False, extra=None, manifest=None):
        buffer = io.BytesIO()
        files = {
            "RELEASE.json": json.dumps(manifest or {"id": release_id, "build": release.BUILD_VALUES, "platform": "ubuntu-24.04", "node": 22, "commit": release_id[-12:] + "0" * 28}),
            "node_modules/next/dist/bin/next": "next", "node_modules/prisma/build/index.js": "prisma",
            ".next/BUILD_ID": "build", "prisma/schema.prisma": "schema",
            "scripts/seed-synthetic.mjs": "seed", "prisma/migrations/one/migration.sql": "SELECT 1;\n" + (release.MARKER if marker else ""),
        }
        with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
            for name, value in files.items():
                content = value.encode()
                member = tarfile.TarInfo(name)
                member.size = len(content)
                tar.addfile(member, io.BytesIO(content))
            if extra:
                tar.addfile(extra)
        return buffer.getvalue()

    def upload(self, release_id, **kwargs):
        data = self.make_archive(release_id, **kwargs)
        self.manager.upload(release_id, hashlib.sha256(data).hexdigest(), io.BytesIO(data))

    def test_config_fixed_values_can_match_production(self):
        fixed = ("APP_ENV", "APP_BASE_URL", "IRISPAY_ENABLED")
        self.hashes.write_text("".join(release.sha(self.values[name]) + "\n" for name in fixed))
        release.check_config(self.config, self.hashes)
        self.values["IRISPAY_ENABLED"] = "true"
        self.write_config()
        with self.assertRaisesRegex(release.Refusal, "Invalid IRISPAY_ENABLED"):
            release.check_config(self.config, self.hashes)

    def test_config_refuses_each_production_secret(self):
        secrets = {name: self.values[name] for name in
                   ("DATABASE_URL", "DIRECT_URL", "ADMIN_SESSION_SECRET", "CRON_SECRET")}
        for name, password in (("DATABASE_URL", "p" * 32), ("DIRECT_URL", "q" * 32)):
            self.values[name] = self.values[name].replace("x" * 32, password)
            secrets[name] = self.values[name]
            secrets[f"{name} password"] = password
        self.write_config()
        for name, value in secrets.items():
            with self.subTest(name=name):
                self.hashes.write_text(release.sha(value) + "\n")
                with self.assertRaisesRegex(release.Refusal, "Production value refused"):
                    release.check_config(self.config, self.hashes)

    def test_config(self):
        release.check_config(self.config, self.hashes)
        for extra in ('export APP_ENV=staging\n', 'APP_ENV=staging\n', 'VAPID_PRIVATE_KEY=synthetic\n', 'UNKNOWN=value\n', 'NEXT_PUBLIC_SITE_URL=https://myteam7.com\n', 'PUSH_DELIVERY=off\n'):
            with self.subTest(extra=extra):
                self.write_config(extra)
                with self.assertRaises(release.Refusal):
                    release.check_config(self.config, self.hashes)
        for name, value in [("APP_ENV", "production"), ("APP_BASE_URL", "https://myteam7.com"),
                            ("DATABASE_URL", self.values["DATABASE_URL"] + "?host=other"),
                            ("CRON_SECRET", '"quoted"'), ("CRON_SECRET", "short"),
                            ("DATABASE_URL", self.values["DATABASE_URL"].split("?", 1)[0]),
                            ("DIRECT_URL", self.values["DATABASE_URL"])]:
            old = self.values[name]
            self.values[name] = value
            self.write_config()
            with self.assertRaises(release.Refusal):
                release.check_config(self.config, self.hashes)
            self.values[name] = old
        self.write_config()
        for text in ("", release.sha("x" * 32) + "\n"):
            self.hashes.write_text(text)
            with self.assertRaises(release.Refusal):
                release.check_config(self.config, self.hashes)

    def test_archive_rejects_invalid_entries(self):
        cases = [tarfile.TarInfo("/invalid"), tarfile.TarInfo("folder/../invalid"), tarfile.TarInfo("nested/.env.sample")]
        for kind in (tarfile.CHRTYPE, tarfile.LNKTYPE, tarfile.SYMTYPE):
            item = tarfile.TarInfo("extra")
            item.type = kind
            item.linkname = "../outside"
            cases.append(item)
        special = tarfile.TarInfo("special")
        special.mode = 0o4755
        cases.append(special)
        for item in cases:
            with self.subTest(name=item.name, kind=item.type):
                destination = self.base / "extract"
                destination.mkdir(exist_ok=True)
                data = self.make_archive(A, extra=item)
                with self.assertRaises(release.Refusal):
                    (self.base / "archive").write_bytes(data)
                    with (self.base / "archive").open("rb") as archive:
                        release.extract_archive(archive, destination, A)
                self.assertEqual(list(destination.iterdir()), [])

    def test_safe_relative_link(self):
        link = tarfile.TarInfo("node_modules/.bin/next")
        link.type = tarfile.SYMTYPE
        link.linkname = "../next/dist/bin/next"
        self.upload(A, extra=link)
        self.manager.prepare(A)
        path = self.base / "releases" / A / link.name
        self.assertTrue(path.is_symlink())
        self.assertEqual(path.read_text(), "next")

    def test_size_and_snapshot_checksum(self):
        with patch.object(release, "MAX_ARCHIVE", 4):
            with self.assertRaisesRegex(release.Refusal, "too large"):
                self.manager.upload(A, "0" * 64, io.BytesIO(b"12345"))
        self.upload(A)
        (self.base / "uploads" / A / "archive").write_bytes(b"changed")
        with self.assertRaisesRegex(release.Refusal, "checksum"):
            self.manager.prepare(A)

    def test_health_requires_expected_directory(self):
        self.upload(A)
        self.manager.process_cwd = lambda _: self.base / "wrong-directory"
        with self.assertRaisesRegex(release.Refusal, "No previous release"):
            self.manager.deploy(A)

    def test_health_waits_for_slow_start(self):
        self.upload(A)
        self.ready_at = 118
        self.manager.deploy(A)
        self.assertEqual(self.running, A)
        self.upload(B)
        self.ready_at = self.now + 121
        with self.assertRaises(release.Refusal):
            self.manager.deploy(B)

    def test_manifest_and_checksum(self):
        with self.assertRaises(release.Refusal):
            self.manager.upload(A, "0" * 64, io.BytesIO(b"invalid"))
        self.upload(A, manifest={"id": B, "environment": "staging"})
        with self.assertRaises(release.Refusal):
            self.manager.prepare(A)
        self.assertFalse((self.base / "releases" / A).exists())

    def test_manifest_build_values(self):
        manifest = {"id": A, "commit": A[-12:] + "0" * 28, "node": 22,
                    "platform": "ubuntu-24.04", "build": dict(release.BUILD_VALUES)}
        manifest["build"]["NEXT_PUBLIC_SITE_URL"] = "https://staging.myteam7.com"
        self.upload(A, manifest=manifest)
        with self.assertRaisesRegex(release.Refusal, "build values"):
            self.manager.prepare(A)
        self.assertFalse((self.base / "releases" / A).exists())

    def test_first_deploy_failure(self):
        self.upload(A)
        self.bad.add(A)
        with self.assertRaisesRegex(release.Refusal, "No previous release"):
            self.manager.deploy(A)
        self.assertIsNone(self.manager.pointer("current"))
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        self.assertEqual(self.service_calls(), [("stop", release.SERVICE),
                         ("start", f"myteam-staging-migrate@{A}.service"),
                         ("restart", release.SERVICE), ("stop", release.SERVICE)])

    def test_deploy_switch_back_and_rollback(self):
        self.upload(A)
        self.manager.deploy(A)
        self.assertEqual(self.running, A)
        self.assertEqual(self.migrations, [A])
        self.assertEqual(self.service_calls(), [("stop", release.SERVICE),
                         ("start", f"myteam-staging-migrate@{A}.service"), ("restart", release.SERVICE)])
        self.assertFalse(self.manager.flag.exists())
        self.assertFalse(self.manager.trial_path.exists())
        self.upload(B)
        self.bad.add(B)
        self.calls.clear()
        with self.assertRaisesRegex(release.Refusal, "restored"):
            self.manager.deploy(B)
        self.assertEqual(self.running, A)
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertIsNone(self.manager.pointer("previous"))
        self.assertEqual(self.service_calls(), [("stop", release.SERVICE),
                         ("start", f"myteam-staging-migrate@{B}.service"), ("restart", release.SERVICE),
                         ("stop", release.SERVICE), ("start", release.SERVICE)])
        self.assertFalse((self.base / "releases" / B).exists())
        self.bad.clear()
        self.upload(B)
        self.manager.deploy(B)
        self.manager.rollback(A)
        self.assertEqual(self.running, A)
        self.assertEqual(self.manager.pointer("previous"), B)
        self.assertFalse(self.manager.trial_path.exists())

    def test_page_failure_restores_previous_release(self):
        self.upload(A)
        self.manager.deploy(A)
        for path, code in (("/", "500"), ("/admin/login", "302")):
            with self.subTest(path=path, code=code):
                self.upload(B)
                self.bad_pages = {(B, "http://127.0.0.1:3003" + path): code}
                with self.assertRaisesRegex(release.Refusal, "restored"):
                    self.manager.deploy(B)
                self.assertEqual(self.running, A)
                self.assertEqual(self.manager.pointer("current"), A)
                self.assertFalse(self.manager.flag.exists())
                self.assertFalse((self.base / "releases" / B).exists())

    def test_contract(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B, marker=True)
        self.bad.add(B)
        with self.assertRaisesRegex(release.Refusal, "Contract migration"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        with self.assertRaisesRegex(release.Refusal, "Maintenance"):
            self.manager.rollback(A)
        self.bad.clear()
        self.manager.deploy(B)
        self.assertEqual(self.running, B)
        with self.assertRaisesRegex(release.Refusal, "Contract migration"):
            self.manager.rollback(A)

    def test_failed_migration_and_maintenance(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B, marker=True)
        self.fail_migration = True
        with self.assertRaisesRegex(release.Refusal, "Migration failed"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.systemctl("start")
        self.fail_migration = False
        self.manager.deploy(B)
        self.assertEqual(self.migrations, [A, B, B])
        self.assertFalse(self.manager.flag.exists())
        self.assertEqual(self.running, B)

    def test_failed_switch_back(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B)
        self.bad.update((A, B))
        with self.assertRaisesRegex(release.Refusal, "Switch back failed"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertIsNone(self.manager.pointer("previous"))
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        self.bad.clear()
        self.manager.deploy(B)
        self.assertEqual(self.running, B)

    def test_five_failed_releases(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B)
        self.manager.deploy(B)
        for i in range(2, 7):
            candidate = f"20260101-000{i}-cccccccccccc"
            self.upload(candidate)
            self.bad.add(candidate)
            with self.assertRaisesRegex(release.Refusal, "restored"):
                self.manager.deploy(candidate)
            self.assertEqual(self.manager.pointer("current"), B)
            self.assertEqual(self.manager.pointer("previous"), A)
            self.assertFalse((self.base / "releases" / candidate).exists())
        self.manager.rollback(A)
        self.assertEqual(self.running, A)

    def test_retention(self):
        for i in range(8):
            name = f"20260101-000{i}-aaaaaaaaaaaa"
            (self.base / "releases" / name).mkdir()
            (self.base / "healthy" / name).touch()
        self.manager.switch("current", A)
        previous = "20260101-0001-aaaaaaaaaaaa"
        self.manager.switch("previous", previous)
        self.manager.retain()
        self.assertEqual(len(list((self.base / "releases").iterdir())), 5)
        self.assertTrue((self.base / "releases" / A).is_dir())
        self.assertTrue((self.base / "releases" / previous).is_dir())

    def test_interrupted_retention(self):
        for i in range(4):
            name = f"20260101-000{i}-aaaaaaaaaaaa"
            (self.base / "releases" / name).mkdir()
            (self.base / "healthy" / name).touch()

        def retain():
            with patch.object(release.shutil, "rmtree", side_effect=lambda *args: self.interrupt()):
                self.manager.retain()

        self.kill_at(retain)
        self.assertFalse((self.base / "healthy" / A).exists())
        self.assertTrue((self.base / "releases" / A).exists())
        self.manager.clean_leftovers()
        self.assertFalse((self.base / "releases" / A).exists())
        self.assertEqual(len(list((self.base / "releases").iterdir())), 3)

    def data_file(self):
        path = self.base / "data"
        payload = b"PGDMP synthetic"
        digest = hashlib.sha256(payload).hexdigest()
        path.write_bytes(f"MYTEAM-STAGING-DATA v1\n{digest}\n{len(payload)}\n".encode() + payload)
        path.chmod(0o600)
        return path

    def load(self, path):
        with patch.object(release, "DATA_UID", os.getuid()), patch.object(release, "DISK_RESERVE", 0):
            self.manager.load_data(path)

    def test_load_refusals(self):
        path = self.data_file()
        with self.assertRaises(release.Refusal):
            self.load(path)
        self.upload(A)
        self.manager.deploy(A)
        link = self.base / "link"
        link.symlink_to(path)
        parent = self.base / "parent"
        parent.symlink_to(self.base)
        fifo = self.base / "fifo"
        os.mkfifo(fifo)
        hard = self.base / "hard"
        hard.hardlink_to(path)
        for bad in (Path("relative"), link, parent / "data", self.base, path, fifo, self.base / "absent"):
            with self.assertRaises(release.Refusal):
                self.load(bad)
        hard.unlink()
        path.chmod(0o640)
        with self.assertRaises(release.Refusal):
            self.load(path)
        path.chmod(0o600)
        for key, value in (("DATA_UID", os.getuid()+1), ("DATA_LIMIT", 1), ("DISK_RESERVE", 10**20),
                           ("INODE_RESERVE", 10**20)):
            with patch.object(release, "DATA_UID", os.getuid()), patch.object(release, key, value), \
                    self.assertRaises(release.Refusal):
                self.manager.load_data(path)
        data = path.read_bytes()
        for bad in (b"PGDMP", data[:-1], data+b"x", data.replace(b"v1", b"v2"),
                    data.replace(b"15\nPG", b"14\nPG"), data.replace(b"synthetic", b"modified!"),
                    data.replace(b"15\nPG", b"015\nPG")):
            path.write_bytes(bad)
            with self.assertRaises(release.Refusal):
                self.load(path)
        self.assertFalse(self.loaded)
        self.assertEqual(self.running, A)
        self.assertIsNone(self.manager.maintenance())
        self.assertFalse((self.base / "uploads/.load-data").exists())

    def test_load_and_recover(self):
        self.upload(A, marker=True)
        self.manager.deploy(A)
        path = self.data_file()
        original = path.read_bytes()
        self.active_jobs.add("myteam-staging-load.service")
        with self.assertRaisesRegex(release.Refusal, "still running"):
            self.load(path)
        self.active_jobs.clear()
        with patch.object(self.manager, "stop_trial", side_effect=lambda: path.unlink() or setattr(self, "running", None)):
            self.load(path)
        self.assertEqual(self.loaded, [original])
        self.assertEqual(self.migrations, [A, A])
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.maintenance())
        self.assertFalse((self.base / "uploads/.load-data").exists())
        self.fail_load = True
        with self.assertRaisesRegex(release.Refusal, "Load failed.*archive"):
            self.load(self.data_file())
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.maintenance())
        self.assertFalse((self.base / "uploads/.load-data").exists())
        self.assertFalse(self.manager.barrier(A))

    def test_seed_after_rollback_uses_installed_cleanup(self):
        for version in (A, B):
            self.upload(version)
            self.manager.deploy(version)
        self.load(self.data_file())
        marker = self.base / "loaded-data"
        self.assertEqual(marker.read_text(), "loaded")
        self.assertEqual(marker.stat().st_mode & 0o777, 0o600)
        self.manager.rollback(A)
        self.assertEqual(self.manager.pointer("current"), A)
        with patch("builtins.print") as output:
            release.dispatch(self.manager, ["data-status"])
        output.assert_any_call("Loaded data: yes.")

        def fail_cleanup(*args, **kwargs):
            if args[-2:] == ("start", "myteam-staging-clean.service"):
                raise subprocess.CalledProcessError(1, args)
            return self.run_command(*args, **kwargs)

        with patch.object(self.manager, "run", fail_cleanup):
            with self.assertRaises(subprocess.CalledProcessError):
                self.manager.seed()
        self.assertEqual(marker.read_text(), "loaded")
        self.assertFalse(self.seeded)
        self.assertTrue(self.manager.maintenance())
        self.fail_seed = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.seed()
        self.assertEqual(marker.read_text(), "cleaned")
        with patch("builtins.print") as output:
            release.dispatch(self.manager, ["data-status"])
        output.assert_any_call("Loaded data: cleaned, seed needed.")
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.deploy(A)
        self.assertEqual(marker.read_text(), "cleaned")
        self.assertTrue(self.manager.maintenance())
        self.assertIsNone(self.running)
        self.fail_seed = False
        self.bad.add(A)
        with self.assertRaisesRegex(release.Refusal, "Health failed"):
            self.manager.deploy(A)
        self.assertEqual(marker.read_text(), "cleaned")
        self.assertTrue(self.manager.maintenance())
        self.assertIsNone(self.running)
        self.bad.clear()
        self.manager.deploy(A)
        self.assertEqual(self.calls.count(("/usr/bin/systemctl", "start", "myteam-staging-clean.service")), 1)
        self.assertFalse(marker.exists())
        self.assertFalse(self.manager.maintenance())
        self.assertTrue(self.seeded)
        self.assertLess(self.calls.index(("/usr/bin/systemctl", "start", "myteam-staging-clean.service")),
                        self.calls.index(("/usr/bin/systemctl", "start", "myteam-staging-seed.service")))

    def test_unconfirmed_cleanup_blocks_recovery(self):
        for failure in ("kill", "enospc"):
            with self.subTest(failure=failure):
                self.setUp()
                self.upload(A)
                self.manager.deploy(A)
                path = self.data_file()
                self.load(path)
                self.upload(B)
                self.calls.clear()
                cleanup = ("/usr/bin/systemctl", "start", release.CLEAN_UNIT)
                if failure == "kill":
                    def interrupt_marker(word):
                        self.assertEqual(word, "cleaned")
                        self.assertIn(cleanup, self.calls)
                        self.interrupt()

                    with patch.object(self.manager, "mark_data", interrupt_marker):
                        self.kill_at(lambda: release.dispatch(self.manager, ["seed"]), locked=False)
                    self.wait_for_path("watch-done")
                else:
                    replace = Path.replace

                    def fail_replace(source, target):
                        if target == self.manager.loaded:
                            raise OSError(errno.ENOSPC, "Disk full")
                        return replace(source, target)

                    with patch.object(Path, "replace", fail_replace), self.assertRaises(OSError) as error:
                        self.manager.seed()
                    self.assertEqual(error.exception.errno, errno.ENOSPC)
                    self.assertEqual((self.base / ".loaded-data.new").read_text(), "cleaned")
                    self.assertIn(cleanup, self.calls)

                self.assertEqual(self.manager.maintenance()["operation"], "seed")
                self.assertEqual(self.manager.loaded.read_text(), "loaded")
                flag = self.manager.flag.read_bytes()
                private = self.base / "uploads/.load-data"
                private.touch()
                self.fail_load = True
                self.calls.clear()
                message = "clean-up is not confirmed.*seed.*approved reset"
                for args in (["deploy", A], ["deploy", B], ["rollback", A], ["load-data", str(path)]):
                    with self.assertRaisesRegex(release.Refusal, message):
                        release.dispatch(self.manager, args)
                    self.assertEqual(self.manager.flag.read_bytes(), flag)
                    self.assertEqual(self.manager.loaded.read_text(), "loaded")
                    self.assertEqual(self.manager.pointer("current"), A)
                    self.assertIsNone(self.manager.pointer("previous"))
                    self.assertIsNone(self.running)
                    self.assertTrue(private.exists())
                    self.assertFalse(self.calls)
                for marker in ("", "unknown"):
                    self.manager.loaded.write_text(marker)
                    with self.assertRaisesRegex(release.Refusal, message):
                        self.manager.deploy(B)
                if failure == "kill":
                    release.dispatch(self.manager, ["seed"])
                    self.assertEqual(self.running, A)
                    self.assertIn(cleanup, self.calls)
                else:
                    release.dispatch(self.manager, ["reset"])
                    self.assertIsNone(self.running)
                self.assertEqual(self.watcher.wait(timeout=5), 0)
                self.assertTrue((self.base / "watch-done").exists())
                self.assertFalse(self.manager.loaded.exists())

    def prepare_seed_recovery(self, operation):
        self.upload(A)
        self.manager.deploy(A)
        self.load(self.data_file())
        if operation == "deploy":
            self.fail_seed = True
            with self.assertRaises(subprocess.CalledProcessError):
                self.manager.seed()
            self.fail_seed = False
            return ["deploy", A]
        return ["seed"]

    def test_seed_marker_is_durable_before_maintenance_clears(self):
        for operation in ("seed", "deploy"):
            for point in ("before unlink", "before clear", "after clear"):
                with self.subTest(operation=operation, point=point):
                    self.setUp()
                    args = self.prepare_seed_recovery(operation)
                    clear = self.manager.clear_maintenance
                    sync = release.sync_directory
                    synced = self.base / "marker-synced"

                    def record_sync(path):
                        sync(path)
                        if path == self.base and self.manager.flag.exists() and not self.manager.loaded.exists():
                            synced.touch()

                    def interrupt_clear():
                        if point == "after clear":
                            clear()
                        self.interrupt()

                    unlink = Path.unlink

                    def interrupt_unlink(path, *args, **kwargs):
                        if point == "before unlink" and path == self.manager.loaded:
                            self.assertEqual(self.running, A)
                            self.interrupt()
                        return unlink(path, *args, **kwargs)

                    with patch.object(release, "sync_directory", record_sync), \
                            patch.object(Path, "unlink", interrupt_unlink), \
                            patch.object(self.manager, "clear_maintenance", interrupt_clear):
                        self.kill_at(lambda: release.dispatch(self.manager, args), locked=False)
                    self.wait_for_path("watch-done")
                    self.assertEqual(synced.exists(), point != "before unlink")
                    self.assertEqual(self.manager.loaded.exists(), point == "before unlink")
                    self.assertEqual(self.manager.flag.exists(), point != "after clear")
                    self.assertEqual(self.running, A if point == "after clear" else None)

    def test_seed_marker_unlink_error_stops_web(self):
        for operation in ("seed", "deploy"):
            with self.subTest(operation=operation):
                self.setUp()
                self.prepare_seed_recovery(operation)
                unlink = Path.unlink

                def fail_unlink(path, *args, **kwargs):
                    if path == self.manager.loaded:
                        self.assertEqual(self.running, A)
                        raise OSError(errno.EIO, "Unlink failed")
                    return unlink(path, *args, **kwargs)

                with patch.object(Path, "unlink", fail_unlink), self.assertRaises(OSError):
                    if operation == "seed":
                        self.manager.seed()
                    else:
                        self.manager.deploy(A)
                self.assertIsNone(self.running)
                self.assertTrue(self.manager.flag.exists())
                self.assertEqual(self.manager.loaded.read_text(), "cleaned")

    def test_deploy_seeds_selected_release_after_cleanup(self):
        self.upload(A)
        self.manager.deploy(A)
        self.load(self.data_file())
        self.fail_seed = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.seed()
        self.upload(B)
        self.fail_seed = False
        self.calls.clear()

        def check_seed(*args, **kwargs):
            if args[-2:] == ("start", "myteam-staging-seed.service"):
                self.assertEqual(self.manager.pointer("current"), B)
                self.assertEqual(self.migrations[-1], B)
                self.assertEqual(self.manager.loaded.read_text(), "cleaned")
            return self.run_command(*args, **kwargs)

        with patch.object(self.manager, "run", check_seed):
            self.manager.deploy(B)
        self.assertTrue(self.seeded)
        self.assertEqual(self.running, B)
        self.assertFalse(self.manager.loaded.exists())
        self.assertFalse(self.manager.maintenance())

    def test_legacy_and_unknown_markers_need_cleanup(self):
        self.upload(A)
        self.manager.deploy(A)
        for value in ("", "unknown"):
            self.manager.loaded.write_text(value)
            with patch("builtins.print") as output:
                release.dispatch(self.manager, ["data-status"])
            output.assert_any_call("Loaded data: yes.")
            self.calls.clear()
            self.manager.seed()
            self.assertIn(("/usr/bin/systemctl", "start", "myteam-staging-clean.service"), self.calls)
            self.assertFalse(self.manager.loaded.exists())

    def test_load_contracts_and_failed_copy(self):
        self.upload(A, marker=True)
        self.manager.deploy(A)
        path = self.data_file()
        private = self.base / "uploads/.load-data"
        with patch.object(release.os, "fsync", side_effect=OSError("disk full")), self.assertRaises(OSError):
            self.load(path)
        self.assertFalse(private.exists())
        self.assertIsNone(self.manager.maintenance())
        self.assertEqual(self.running, A)
        contract = self.base / "releases" / A / "prisma/migrations/one/migration.sql"
        contract.chmod(0o600)
        contract.write_text("SELECT 2;\n" + release.MARKER)
        with self.assertRaisesRegex(release.Refusal, "Contract"):
            self.load(path)
        self.assertFalse(private.exists())
        self.assertFalse(self.loaded)
        self.assertEqual(self.running, A)

    def test_load_dispatch_and_orphan_cleanup(self):
        self.upload(A)
        self.manager.deploy(A)
        path = self.data_file()
        private = self.base / "uploads/.load-data"
        private.write_bytes(b"interrupted")
        release.dispatch(self.manager, ["status"])
        self.assertFalse(private.exists())
        with patch.object(release.os, "geteuid", return_value=2002), self.assertRaisesRegex(release.Refusal, "root"):
            release.main(["load-data", str(path)])
        with patch.object(release, "DATA_UID", os.getuid()), patch.object(release, "DISK_RESERVE", 0):
            release.dispatch(self.manager, ["load-data", str(path)])
        self.assertEqual(self.watcher.wait(timeout=5), 0)
        self.assertEqual(self.loaded, [path.read_bytes()])
        self.assertFalse(private.exists())

    def test_load_service_timeout(self):
        self.upload(A)
        self.manager.deploy(A)
        path = self.data_file()
        original = self.manager.systemctl

        def timeout(action, unit=release.SERVICE):
            if unit == release.LOAD_UNIT:
                self.active_jobs.add(unit)
                raise subprocess.TimeoutExpired(unit, 1)
            original(action, unit)

        with patch.object(self.manager, "systemctl", timeout), self.assertRaises(subprocess.TimeoutExpired):
            self.load(path)
        self.assertEqual(self.manager.maintenance()["operation"], "load-data")
        self.assertIsNone(self.running)
        self.assertFalse((self.base / "uploads/.load-data").exists())
        for command in (lambda: self.load(path), self.manager.seed, lambda: self.manager.deploy(A)):
            with self.assertRaisesRegex(release.Refusal, "still running"):
                command()
        self.active_jobs.clear()
        self.manager.deploy(A)
        self.assertEqual(self.running, A)

    def test_load_maintenance(self):
        self.upload(A)
        self.manager.deploy(A)
        path = self.data_file()
        for retry in ("load-data", "seed", "deploy"):
            with self.subTest(retry=retry):
                self.fail_migration = retry != "deploy"
                self.bad = {A} if retry == "deploy" else set()
                with self.assertRaises(release.Refusal):
                    self.load(path)
                self.assertIsNone(self.running)
                self.assertEqual(self.manager.maintenance()["operation"], "load-data")
                self.assertFalse((self.base / "uploads/.load-data").exists())
                self.fail_migration = False
                self.bad.clear()
                if retry == "load-data":
                    self.load(path)
                elif retry == "seed":
                    self.manager.seed()
                    self.assertTrue(self.seeded)
                else:
                    self.manager.deploy(A)
                self.assertIsNone(self.manager.maintenance())
                self.assertEqual(self.running, A)

    def test_killed_load(self):
        self.upload(A)
        self.manager.deploy(A)
        path = self.data_file()
        with patch.object(self.manager, "stop_trial", side_effect=self.interrupt):
            self.kill_at(lambda: self.load(path))
        self.assertEqual(self.manager.maintenance()["operation"], "load-data")
        self.manager.watch()
        self.assertFalse((self.base / "uploads/.load-data").exists())
        self.assertIsNone(self.running)
        self.manager.deploy(A)
        self.assertEqual(self.running, A)

    def test_killed_load_after_commit(self):
        self.upload(A)
        self.manager.deploy(A)
        path = self.data_file()
        for point in ("migrate", "clear_maintenance"):
            with patch.object(self.manager, point, side_effect=lambda *args: self.interrupt()):
                self.kill_at(lambda: self.load(path))
            self.manager.watch()
            self.assertEqual(self.manager.maintenance()["operation"], "load-data")
            self.assertIsNone(self.running)
            self.assertFalse(self.manager.trial_path.exists())
            self.manager.seed()
            self.assertEqual(self.running, A)

    def test_paused_stop_outlives_killed_manager(self):
        self.upload(A)
        self.manager.deploy(A)
        path = self.data_file()
        running = self.base / "running"
        running.touch()
        script = """
import sys, time
from pathlib import Path
base = Path(sys.argv[1])
(base / "paused").touch()
while not (base / "resume").exists():
    time.sleep(0.01)
(base / "running").unlink()
(base / "stopped").touch()
"""
        def paused(*args, **kwargs):
            if args[-2:] == ("stop", release.SERVICE):
                return release.command(sys.executable, "-c", script, str(self.base), **kwargs)
            return self.run_command(*args, **kwargs)

        pid = os.fork()
        if pid == 0:
            try:
                self.manager.run = paused
                with self.manager.locked():
                    self.load(path)
            finally:
                os._exit(1)
        watcher = None
        try:
            self.wait_for_path("paused")
            os.kill(pid, 9)
            os.waitpid(pid, 0)
            watcher = subprocess.Popen([sys.executable, "-c",
                "from test_release import run_watch; import sys; run_watch(sys.argv[1])", str(self.base)],
                cwd=HERE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self.wait_for_path("watch-ready")
            with self.assertRaises(subprocess.TimeoutExpired):
                watcher.wait(timeout=0.1)
            with self.assertRaises(release.Refusal):
                self.manager.locked()
            self.assertTrue(running.exists())
        finally:
            (self.base / "resume").touch()
            if watcher is not None:
                self.assertEqual(watcher.wait(timeout=5), 0)
        self.wait_for_path("stopped")
        self.assertTrue((self.base / "loaded-data").exists())
        self.assertTrue((self.base / "watch-done").exists())
        self.manager.deploy(A)
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.maintenance())

    def test_load_unit_restrictions(self):
        seed = (HERE / "myteam-staging-seed.service").read_text().splitlines()
        load = (HERE / "myteam-staging-load.service").read_text().splitlines()
        for line in seed:
            if not line.startswith(("Description=", "ExecStart=")):
                self.assertIn(line, load)
        self.assertIn("StandardInput=file:/srv/myteam/staging/uploads/.load-data", load)
        self.assertIn("StandardOutput=null", load)
        self.assertIn("StandardError=null", load)
        self.assertIn("ExecStart=/bin/bash /usr/local/sbin/myteam-staging-load", load)
        self.assertNotIn("load-data", (HERE / "myteam-staging.sudoers").read_text())

    def test_seed(self):
        self.upload(A)
        self.manager.deploy(A)
        self.fail_seed = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.seed()
        self.assertEqual(self.manager.maintenance()["operation"], "seed")
        self.assertIsNone(self.running)
        self.active_jobs.add("myteam-staging-seed.service")
        with self.assertRaisesRegex(release.Refusal, "still running"):
            self.manager.seed()
        self.active_jobs.clear()
        self.fail_seed = False
        self.manager.seed()
        self.assertTrue(self.seeded)
        self.assertFalse(self.manager.flag.exists())
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.trial_path.exists())

    def test_seed_deploy_recovery(self):
        for candidate in (A, B):
            with self.subTest(candidate=candidate):
                self.setUp()
                self.upload(A)
                self.manager.deploy(A)
                self.fail_seed = True
                with self.assertRaises(subprocess.CalledProcessError):
                    self.manager.seed()
                if candidate == B:
                    self.upload(B)
                output = io.StringIO()
                with redirect_stdout(output):
                    self.manager.deploy(candidate)
                self.assertIn("Seed did not complete.", output.getvalue())
                self.assertEqual(self.running, candidate)
                self.assertFalse(self.manager.flag.exists())

    def test_seed_refuses_deploy_maintenance(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B)
        self.fail_migration = True
        with self.assertRaisesRegex(release.Refusal, "Migration failed"):
            self.manager.deploy(B)
        with self.assertRaisesRegex(release.Refusal, "Maintenance"):
            self.manager.seed()

    def kill_at(self, operation, locked=True):
        pid = os.fork()
        if pid == 0:
            try:
                if locked:
                    with self.manager.locked():
                        operation()
                else:
                    operation()
            finally:
                os._exit(1)
        _, status = os.waitpid(pid, 0)
        self.assertTrue(os.WIFSIGNALED(status))
        self.assertEqual(os.WTERMSIG(status), 9)

    @staticmethod
    def interrupt():
        os.kill(os.getpid(), 9)

    def test_interrupted_upload(self):
        data = self.make_archive(A)
        stream = io.BytesIO(data)
        read = stream.read

        def interrupted_read(size):
            if stream.tell():
                self.interrupt()
            return read(size)

        stream.read = interrupted_read
        self.kill_at(lambda: self.manager.upload(A, hashlib.sha256(data).hexdigest(), stream))
        self.assertTrue(list((self.base / "uploads").glob(".incoming-*")))
        self.upload(A)
        self.manager.deploy(A)
        self.assertEqual(self.running, A)

    def test_interrupted_prepare(self):
        for point in ("cache", "rename"):
            with self.subTest(point=point):
                self.setUp()
                self.upload(A)

                def deploy():
                    if point == "cache":
                        with patch.object(Path, "symlink_to", side_effect=lambda *args: self.interrupt()):
                            self.manager.deploy(A)
                    else:
                        self.manager.sync_files = self.interrupt
                        self.manager.deploy(A)

                self.kill_at(deploy)
                self.assertFalse(self.manager.flag.exists())
                self.assertTrue((self.base / "uploads" / A).exists())
                self.manager.deploy(A)
                self.assertEqual(self.running, A)

    def test_interrupted_maintenance(self):
        for point in ("migration", "restart", "health", "restore"):
            with self.subTest(point=point):
                self.setUp()
                self.upload(A)
                self.manager.deploy(A)
                self.upload(B)

                def deploy():
                    systemctl = self.manager.systemctl
                    if point == "restore":
                        self.bad.add(B)

                    def interrupted_command(action, unit=release.SERVICE):
                        if ((point == "migration" and action == "start" and "migrate@" in unit)
                                or (point == "restart" and action == "restart")
                                or (point == "restore" and action == "start" and unit == release.SERVICE)):
                            self.interrupt()
                        systemctl(action, unit)

                    self.manager.systemctl = interrupted_command
                    if point == "health":
                        self.manager.healthy = lambda _: self.interrupt()
                    release.dispatch(self.manager, ["deploy", B])

                self.kill_at(deploy, locked=False)
                self.wait_for_path("watch-done")
                self.assertTrue(self.manager.flag.exists())
                self.assertTrue((self.base / "releases" / B).exists())
                self.assertEqual(self.manager.maintenance()["current"], A)
                self.assertEqual(self.manager.maintenance()["candidate"], B)
                self.assertIsNone(self.running)
                self.assertFalse(self.manager.trial_path.exists())
                self.manager.deploy(B)
                self.assertEqual(self.migrations, [A, B])
                self.assertEqual(self.running, B)
                self.assertEqual(self.manager.pointer("previous"), A)
                self.assertFalse(self.manager.flag.exists())

    def test_watcher_starts_before_flag_and_exits_after_success(self):
        self.upload(A)
        with patch.object(self.manager, "set_maintenance", wraps=self.manager.set_maintenance) as write_flag:
            self.fail_watcher = True
            with self.assertRaisesRegex(release.Refusal, "Could not start staging watcher"):
                release.dispatch(self.manager, ["deploy", A])
            write_flag.assert_not_called()
        self.assertFalse(self.manager.flag.exists())
        self.fail_watcher = False
        release.dispatch(self.manager, ["deploy", A])
        self.assertEqual(self.watcher.wait(timeout=5), 0)
        self.assertTrue((self.base / "watch-done").exists())
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.trial_path.exists())

    def test_interrupted_seed_retries(self):
        self.upload(A)
        self.manager.deploy(A)

        def seed():
            self.manager.healthy = lambda _: self.interrupt()
            release.dispatch(self.manager, ["seed"])

        self.kill_at(seed, locked=False)
        self.wait_for_path("watch-done")
        self.assertIsNone(self.running)
        self.assertEqual(self.manager.maintenance()["operation"], "seed")
        self.manager.seed()
        self.assertTrue(self.seeded)
        self.assertEqual(self.running, A)

    def test_pending_upload_cleanup(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B)

        def deploy():
            write = self.manager.set_maintenance

            def stop_after_write(state):
                write(state)
                self.interrupt()

            self.manager.set_maintenance = stop_after_write
            self.manager.deploy(B)

        self.kill_at(deploy)
        self.assertTrue((self.base / "uploads" / B).exists())
        self.upload(C)
        self.assertFalse((self.base / "uploads" / B).exists())
        self.assertTrue((self.base / "uploads" / C).exists())
        self.assertTrue((self.base / "releases" / B).exists())

    def test_contract_retry_keeps_web_stopped(self):
        for candidate in (B, C):
            with self.subTest(candidate=candidate):
                self.setUp()
                self.upload(A)
                self.manager.deploy(A)
                self.upload(B, marker=True)
                self.fail_migration = True
                with self.assertRaisesRegex(release.Refusal, "Migration failed"):
                    self.manager.deploy(B)
                self.fail_migration = False
                if candidate == C:
                    self.upload(C, marker=True)
                self.bad.add(candidate)
                with self.assertRaisesRegex(release.Refusal, "Contract migration prevents switch back"):
                    self.manager.deploy(candidate)
                self.assertIsNone(self.running)
                self.assertTrue(self.manager.flag.exists())
                self.assertEqual(self.manager.pointer("current"), A)

    def test_flag_write_sync_order(self):
        state = {"current": A, "previous": None, "candidate": A, "operation": "seed"}
        calls = []
        fsync = os.fsync
        replace = Path.replace
        sync = release.sync_directory

        def file_sync(fd):
            calls.append("file")
            fsync(fd)

        def rename(path, target):
            calls.append("rename")
            return replace(path, target)

        def directory_sync(path):
            self.assertEqual(path, self.base)
            self.assertEqual(self.manager.maintenance(), state)
            calls.append("directory")
            sync(path)

        with patch.object(release.os, "fsync", side_effect=file_sync), \
                patch.object(Path, "replace", rename), \
                patch.object(release, "sync_directory", side_effect=directory_sync):
            self.manager.set_maintenance(state)
        self.assertEqual(calls, ["file", "rename", "directory", "file"])

    def test_retry_waits_for_active_job(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B)
        self.fail_migration = True
        with self.assertRaisesRegex(release.Refusal, "Migration failed"):
            self.manager.deploy(B)
        self.active_jobs.add(f"myteam-staging-migrate@{B}.service")
        with self.assertRaisesRegex(release.Refusal, "still running"):
            self.manager.deploy(B)
        self.active_jobs.clear()
        self.fail_migration = False
        self.manager.deploy(B)
        self.assertEqual(self.running, B)

    def test_newer_release_after_interruption(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B)
        self.fail_migration = True
        with self.assertRaisesRegex(release.Refusal, "Migration failed"):
            self.manager.deploy(B)
        candidate = "20260101-0002-cccccccccccc"
        self.upload(candidate)
        self.fail_migration = False
        self.manager.deploy(candidate)
        self.assertEqual(self.running, candidate)
        self.assertEqual(self.manager.pointer("previous"), A)
        self.assertFalse((self.base / "releases" / B).exists())

    def test_hanging_stop_releases_lock_after_manager_dies(self):
        def hang(*args, **kwargs):
            self.assertEqual(args[:4], ("/usr/bin/timeout", "--kill-after=10s", "640s", "/usr/bin/systemctl"))
            script = "import signal,sys,pathlib; signal.signal(signal.SIGTERM,signal.SIG_IGN); pathlib.Path(sys.argv[1]).touch(); signal.pause()"
            release.command(args[0], "--kill-after=0.2s", "0.5s", sys.executable, "-c", script,
                            str(self.base / "paused"), **kwargs)

        pid = os.fork()
        if pid == 0:
            try:
                self.manager.run = hang
                with self.manager.locked():
                    self.manager.stop_trial()
            finally:
                os._exit(1)
        try:
            self.wait_for_path("paused")
        finally:
            os.kill(pid, 9)
            os.waitpid(pid, 0)
        with self.assertRaises(release.Refusal):
            self.manager.locked()
        with self.manager.locked(wait=3):
            pass

    def test_reset(self):
        self.upload(A)
        self.manager.deploy(A)
        with self.assertRaisesRegex(release.Refusal, "Reset requires maintenance"):
            self.manager.reset()
        self.fail_seed = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.seed()
        self.manager.loaded.touch()
        self.manager.reset()
        self.assertFalse(self.manager.loaded.exists())
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        self.assertFalse(list((self.base / "releases").iterdir()))
        self.assertFalse(list((self.base / "healthy").iterdir()))
        self.upload(A)
        self.manager.deploy(A)
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.flag.exists())

    def test_interrupted_reset(self):
        points = ("record", "stop", "current", "previous", "contract", "health", "health-sync",
                  "cleanup", "upload", "sync", "ready")
        for point in points:
            with self.subTest(point=point):
                self.setUp()
                self.upload(A)
                self.manager.deploy(A)
                self.upload(B, marker=True)
                self.manager.deploy(B)
                self.fail_seed = True
                with self.assertRaises(subprocess.CalledProcessError):
                    self.manager.seed()
                self.upload(C)

                def reset():
                    targets = {
                        "record": (self.manager, "set_maintenance", lambda state: state["operation"] == "reset"),
                        "stop": (self.manager, "stop_trial", lambda: True),
                        "current": (self.manager, "switch", lambda name, _: name == "current"),
                        "previous": (self.manager, "switch", lambda name, _: name == "previous"),
                        "contract": (Path, "unlink", lambda path, **_: path == self.base / "contracts.json"),
                        "health": (Path, "unlink", lambda path, **_: path.parent == self.manager.success),
                        "health-sync": (release, "sync_directory", lambda path: path == self.manager.success),
                        "cleanup": (self.manager, "clean_leftovers", lambda: True),
                        "upload": (release.shutil, "rmtree", lambda path: path == self.manager.uploads / C),
                        "sync": (self.manager, "sync_files", lambda: True),
                        "ready": (self.manager, "set_maintenance", lambda state: state["operation"] == "deploy"),
                    }
                    owner, name, at_point = targets[point]
                    original = getattr(owner, name)

                    def interrupt_after(*args, **kwargs):
                        result = original(*args, **kwargs)
                        if at_point(*args, **kwargs):
                            self.interrupt()
                        return result

                    with patch.object(owner, name, interrupt_after):
                        self.manager.reset()

                self.kill_at(reset)
                if point != "ready":
                    self.assertEqual(self.manager.maintenance()["operation"], "reset")
                    output = io.StringIO()
                    with redirect_stdout(output):
                        release.dispatch(self.manager, ["status"])
                    self.assertIn("Maintenance operation: reset.", output.getvalue())
                    for args in (["upload", C, "0" * 64], ["deploy", C], ["rollback", B], ["seed"], ["check"]):
                        with self.assertRaisesRegex(release.Refusal, "Reset in progress"):
                            release.dispatch(self.manager, args)
                    release.dispatch(self.manager, ["watch"])
                    release.dispatch(self.manager, ["reset"])
                    self.assertEqual(self.watcher.wait(timeout=5), 0)
                self.assertEqual(self.manager.maintenance()["operation"], "deploy")
                self.assertFalse(list(self.manager.success.iterdir()))
                self.assertFalse(list(self.manager.releases.iterdir()))
                self.assertFalse(list(self.manager.uploads.iterdir()))
                self.assertFalse((self.base / "contracts.json").exists())
                self.assertIsNone(self.manager.pointer("current"))
                self.assertIsNone(self.manager.pointer("previous"))
                self.upload(C)
                self.manager.deploy(C)
                with self.assertRaisesRegex(release.Refusal, "Healthy release is missing"):
                    self.manager.rollback(B)

    def test_space_reserve(self):
        data = self.make_archive(A)
        destination = self.base / "extract"
        destination.mkdir()
        space = list(os.statvfs(destination))
        space[5] = 10**8
        for reserve in ("DISK_RESERVE", "INODE_RESERVE"):
            with self.subTest(reserve=reserve), patch.object(release, reserve, 10**20), \
                    patch.object(release.os, "statvfs", return_value=os.statvfs_result(space)):
                with self.assertRaisesRegex(release.Refusal, "Insufficient"):
                    release.extract_archive(io.BytesIO(data), destination, A)
                self.assertEqual(list(destination.iterdir()), [])

    def test_zero_total_inodes(self):
        data = self.make_archive(A)
        destination = self.base / "extract"
        destination.mkdir()
        space = os.statvfs(destination)
        fields = list(space)
        fields[5:8] = [0, 0, 0]
        with patch.object(release.os, "statvfs", return_value=os.statvfs_result(fields)):
            with patch.object(release, "DISK_RESERVE", 10**20):
                with self.assertRaisesRegex(release.Refusal, "Insufficient disk space"):
                    release.extract_archive(io.BytesIO(data), destination, A)
            release.extract_archive(io.BytesIO(data), destination, A)
        self.assertTrue((destination / "RELEASE.json").is_file())

    def test_lock(self):
        with self.manager.locked():
            with self.assertRaisesRegex(release.Refusal, "in progress"):
                self.manager.locked()
        with self.manager.locked():
            pass

    def test_status_through_both_senders(self):
        current = (HERE / "staging-ssh.sh").read_text()
        # Reconstruct the exact 69c0b2a3 function even in a shallow CI checkout.
        old = current.replace("deploy|seed|reset|load-data", "deploy|seed|reset")
        legacy = old[old.index("read_status() {"):]
        self.assertEqual(hashlib.sha256(legacy.encode()).hexdigest(),
                         "81e517ee52d9a442ed7ecfea4515167636e7089965af2b5eb2b3c3a8429596c8")
        self.upload(A)
        self.manager.deploy(A)
        for operation in ("none", "pending", "loaded", "deploy", "seed", "reset", "load-data"):
            with self.subTest(operation=operation):
                if operation == "pending":
                    self.upload(B)
                if operation == "loaded":
                    self.manager.loaded.touch()
                if operation in ("deploy", "seed", "reset", "load-data"):
                    candidate = None if operation == "reset" else A
                    self.manager.set_maintenance(dict(current=A, previous=None, candidate=candidate, operation=operation))
                with redirect_stdout(io.StringIO()) as output:
                    release.dispatch(self.manager, ["status"])
                status = output.getvalue()
                self.assertNotIn("Loaded data:", status)
                for parser in ([current] if operation == "load-data" else [current, old]):
                    script = parser + '\nremote() { printf "%s" "$response"; }\nread_status\nprintf "%s %s" "$operation" "$pending"'
                    result = subprocess.run(["bash", "-ec", script], env={"response": status},
                                            text=True, capture_output=True, check=True)
                    expected = operation if operation not in ("loaded", "pending") else "none"
                    self.assertEqual(result.stdout, status + expected + " " + (B if operation == "pending" else "none"))
                if operation == "pending":
                    self.manager.uploads.joinpath(B).rename(self.base / "pending-test")

    def test_status_waits_for_lock(self):
        with ThreadPoolExecutor(max_workers=1) as pool, redirect_stdout(io.StringIO()) as output:
            with self.manager.locked():
                future = pool.submit(release.dispatch, self.manager, ["status"])
                with self.assertRaises(FutureTimeout):
                    future.result(timeout=0.15)
            future.result(timeout=2)
        self.assertIn("Maintenance active: no.", output.getvalue())

    def test_gate(self):
        # Replace the fixed sudo executable only in a local test copy. Production
        # does not have any test path or environment override.
        stub = self.base / "sudo"
        stub.write_text('#!/bin/bash\nprintf "%s\\n" "$@"\n')
        stub.chmod(0o700)
        gate = self.base / "gate"
        gate.write_text((HERE / "myteam-gate").read_text().replace("/usr/bin/sudo", str(stub)))
        gate.chmod(0o700)
        for original, suffix in [("status", ["status"]), (f"deploy {A}", ["deploy", A]),
                                 (f"rollback {A}", ["rollback", A]), (f"upload {A} {'0' * 64}", ["upload", A, "0" * 64])]:
            proc = subprocess.run([gate], env={"SSH_ORIGINAL_COMMAND": original}, capture_output=True, text=True)
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout.splitlines(), ["-n", "--", "/usr/local/sbin/myteam-release", *suffix])
        for original in ("", "deploy", f"deploy  {A}", f"deploy {A} extra", "status\n", f"upload {A} bad", "production", "seed", "reset", "watch", "check", "data-status", "load-data /tmp/test"):
            proc = subprocess.run([gate], env={"SSH_ORIGINAL_COMMAND": original}, capture_output=True, text=True)
            self.assertNotEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout, "")


if __name__ == "__main__":
    unittest.main()
