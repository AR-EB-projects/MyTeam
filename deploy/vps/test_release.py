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
        for name in ("releases", "uploads", "shared/cache", "migrated"):
            (self.base / name).mkdir(parents=True)
        self.config = self.base / "shared/.env"
        self.hashes = self.base / "hashes"
        self.values = {
            "APP_ENV": "staging", "APP_BASE_URL": "https://staging.myteam7.com",
            "DATABASE_URL": "postgresql://myteam_staging:" + "x" * 32 + "@127.0.0.1:5432/myteam_staging",
            "DIRECT_URL": "postgresql://myteam_staging:" + "x" * 32 + "@127.0.0.1:5432/myteam_staging",
            "IRISPAY_ENABLED": "false", "ADMIN_SESSION_SECRET": "a" * 32, "CRON_SECRET": "b" * 32,
        }
        self.write_config()
        self.hashes.write_text(release.sha("synthetic-unrelated") + "\n")
        self.hashes.chmod(0o600)
        self.calls = []
        self.bad = set()
        self.manager = release.Releases(self.base, self.hashes, run=self.run_command,
                                        sleep=lambda _: None, process_cwd=self.process_cwd)

    def write_config(self, extra=""):
        self.config.write_text("".join(f"{name}={value}\n" for name, value in self.values.items()) + extra)
        self.config.chmod(0o600)

    def run_command(self, *args, **kwargs):
        self.calls.append(args)
        if args[0].endswith("systemctl") and args[1] == "show":
            return "123\n"
        if args[0].endswith("curl"):
            return json.dumps({"status": "unavailable" if self.manager.pointer("current") in self.bad else "ok"})
        return None

    def process_cwd(self, _pid):
        return self.base / "releases" / self.manager.pointer("current")

    def make_archive(self, release_id, marker=False, extra=None, manifest=None):
        buffer = io.BytesIO()
        files = {
            "RELEASE.json": json.dumps(manifest or {"id": release_id, "environment": "staging", "platform": "ubuntu-24.04", "node": 22, "commit": release_id[-12:] + "0" * 28}),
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
        for extra in ('export APP_ENV=staging\n', 'APP_ENV=staging\n', 'VAPID_PRIVATE_KEY=synthetic\n', 'UNKNOWN=value\n'):
            with self.subTest(extra=extra):
                self.write_config(extra)
                with self.assertRaises(release.Refusal):
                    release.check_config(self.config, self.hashes)
        for name, value in [("APP_ENV", "production"), ("DATABASE_URL", self.values["DATABASE_URL"] + "?host=other"),
                            ("CRON_SECRET", '"quoted"'), ("CRON_SECRET", "short")]:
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
                    release.extract_archive(self.base / "archive", destination, A)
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

    def test_first_deploy_failure(self):
        self.upload(A)
        self.bad.add(A)
        with self.assertRaisesRegex(release.Refusal, "No previous release"):
            self.manager.deploy(A)
        self.assertIsNone(self.manager.pointer("current"))
        self.assertIn(("/usr/bin/systemctl", "stop", release.SERVICE), self.calls)

    def test_deploy_switch_back_and_rollback(self):
        self.upload(A)
        self.manager.deploy(A)
        self.assertEqual(self.manager.pointer("current"), A)
        self.upload(B)
        self.bad.add(B)
        with self.assertRaisesRegex(release.Refusal, "restored"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertEqual(self.manager.pointer("previous"), B)
        self.bad.clear()
        self.manager.rollback(B)
        self.assertEqual(self.manager.pointer("current"), B)
        self.manager.rollback(A)
        self.assertEqual(self.manager.pointer("current"), A)

    def test_contract(self):
        self.upload(A)
        self.manager.deploy(A)
        self.upload(B, marker=True)
        self.bad.add(B)
        with self.assertRaisesRegex(release.Refusal, "Contract migration"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), B)
        with self.assertRaisesRegex(release.Refusal, "Contract migration"):
            self.manager.rollback(A)

    def test_retention(self):
        for i in range(8):
            name = f"20260101-000{i}-aaaaaaaaaaaa"
            (self.base / "releases" / name).mkdir()
        self.manager.switch("current", A)
        previous = "20260101-0001-aaaaaaaaaaaa"
        self.manager.switch("previous", previous)
        self.manager.retain()
        self.assertEqual(len(list((self.base / "releases").iterdir())), 7)
        self.assertTrue((self.base / "releases" / A).is_dir())
        self.assertTrue((self.base / "releases" / previous).is_dir())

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
        for original in ("", "deploy", f"deploy  {A}", f"deploy {A} extra", "status\n", f"upload {A} bad", "production"):
            proc = subprocess.run([gate], env={"SSH_ORIGINAL_COMMAND": original}, capture_output=True, text=True)
            self.assertNotEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout, "")


if __name__ == "__main__":
    unittest.main()
