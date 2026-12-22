"""Local tests. The manager uses temporary paths and stub service commands."""
import hashlib
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).parent
loader = importlib.machinery.SourceFileLoader("release", str(HERE / "myteam-release"))
spec = importlib.util.spec_from_loader(loader.name, loader)
release = importlib.util.module_from_spec(spec)
loader.exec_module(release)
A = "20260101-0000-aaaaaaaaaaaa"
B = "20260101-0001-bbbbbbbbbbbb"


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
        self.running = None
        self.migrations = []
        self.fail_migration = False
        self.fail_seed = False
        self.seeded = False
        self.active_jobs = set()
        self.manager = release.Releases(self.base, self.hashes, run=self.run_command,
                                        sleep=lambda _: None, process_cwd=self.process_cwd,
                                        cache_owner=(os.getuid(), os.getgid()), trial_path=self.base / "trial",
                                        config=self.config, sync_files=lambda: None)

    def write_config(self, extra=""):
        self.config.write_text("".join(f"{name}={value}\n" for name, value in self.values.items()) + extra)
        self.config.chmod(0o600)

    def run_command(self, *args, **kwargs):
        self.calls.append(args)
        if args[0].endswith("systemctl"):
            action, unit = args[1], args[-1]
            if action == "show":
                if "--property=ActiveState" in args:
                    return "activating\n" if unit in self.active_jobs else "inactive\n"
                return "123\n" if self.running else "0\n"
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
            elif action == "start" and "seed" in unit:
                self.assertIsNone(self.running)
                self.assertTrue(self.manager.flag.is_file())
                if self.fail_seed:
                    raise subprocess.CalledProcessError(1, args)
                self.seeded = True
        if args[0].endswith("curl"):
            if not self.running:
                raise subprocess.CalledProcessError(1, args)
            return json.dumps({"status": "unavailable" if self.running in self.bad else "ok"})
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

    def test_config(self):
        release.check_config(self.config, self.hashes)
        for extra in ('export APP_ENV=staging\n', 'APP_ENV=staging\n', 'VAPID_PRIVATE_KEY=synthetic\n', 'UNKNOWN=value\n', 'NEXT_PUBLIC_SITE_URL=https://myteam7.com\n', 'PUSH_DELIVERY=off\n'):
            with self.subTest(extra=extra):
                self.write_config(extra)
                with self.assertRaises(release.Refusal):
                    release.check_config(self.config, self.hashes)
        for name, value in [("APP_ENV", "production"), ("DATABASE_URL", self.values["DATABASE_URL"] + "?host=other"),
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

    def test_seed(self):
        self.upload(A)
        self.manager.deploy(A)
        self.fail_seed = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.seed()
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        self.manager.deploy(A)
        self.fail_seed = False
        self.manager.seed()
        self.assertTrue(self.seeded)
        self.assertFalse(self.manager.flag.exists())
        self.assertEqual(self.running, A)

    def kill_at(self, operation):
        pid = os.fork()
        if pid == 0:
            try:
                with self.manager.locked():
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
                    self.manager.deploy(B)

                self.kill_at(deploy)
                self.assertTrue(self.manager.flag.exists())
                self.assertTrue((self.base / "releases" / B).exists())
                self.assertEqual(self.manager.maintenance()["current"], A)
                self.assertEqual(self.manager.maintenance()["candidate"], B)
                self.manager.watch()
                self.assertIsNone(self.running)
                self.assertFalse(self.manager.trial_path.exists())
                self.manager.deploy(B)
                self.assertEqual(self.migrations, [A, B])
                self.assertEqual(self.running, B)
                self.assertEqual(self.manager.pointer("previous"), A)
                self.assertFalse(self.manager.flag.exists())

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

    def test_reset(self):
        self.upload(A)
        self.manager.deploy(A)
        with self.assertRaisesRegex(release.Refusal, "Reset requires maintenance"):
            self.manager.reset()
        self.fail_seed = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.manager.seed()
        self.manager.reset()
        self.assertTrue(self.manager.flag.exists())
        self.assertIsNone(self.running)
        self.assertFalse(list((self.base / "releases").iterdir()))
        self.assertFalse(list((self.base / "healthy").iterdir()))
        self.upload(A)
        self.manager.deploy(A)
        self.assertEqual(self.running, A)
        self.assertFalse(self.manager.flag.exists())

    def test_space_reserve(self):
        data = self.make_archive(A)
        destination = self.base / "extract"
        destination.mkdir()
        for reserve in ("DISK_RESERVE", "INODE_RESERVE"):
            with self.subTest(reserve=reserve), patch.object(release, reserve, 10**20):
                with self.assertRaisesRegex(release.Refusal, "Insufficient"):
                    release.extract_archive(io.BytesIO(data), destination, A)
                self.assertEqual(list(destination.iterdir()), [])

    def test_lock(self):
        with self.manager.locked():
            with self.assertRaisesRegex(release.Refusal, "in progress"):
                self.manager.locked()
        with self.manager.locked():
            pass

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
        for original in ("", "deploy", f"deploy  {A}", f"deploy {A} extra", "status\n", f"upload {A} bad", "production", "seed", "reset", "watch", "check"):
            proc = subprocess.run([gate], env={"SSH_ORIGINAL_COMMAND": original}, capture_output=True, text=True)
            self.assertNotEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout, "")


if __name__ == "__main__":
    unittest.main()
