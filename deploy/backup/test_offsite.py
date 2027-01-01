from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta, timezone
import fcntl
import io
import json
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import unittest
from unittest.mock import patch

from test_b2 import FakeB2, SECRET, TOKEN

loader = SourceFileLoader("offsite", str(Path(__file__).with_name("myteam-offsite")))
offsite = module_from_spec(spec_from_loader("offsite", loader))
loader.exec_module(offsite)
AGE = shutil.which("age")
KEYGEN = shutil.which("age-keygen")


class Jobs(FakeB2):
    def setUp(self):
        super().setUp()
        self.now = datetime(2026, 1, 1, 23, 20, tzinfo=timezone.utc)
        self.settings = self.root / "settings"
        self.settings.write_text("private settings")
        self.config = {"settings_paths": [str(self.settings)]}
        for bucket in offsite.BUCKETS:
            self.config[bucket] = {"bucket_id": bucket, "key_id": bucket, "key": SECRET}
        self.job = offsite.Offsite(self.root, self.root, self.root, AGE, os.getuid(),
                                   self.writer, lambda: self.now)
        self.private(self.job.config, json.dumps(self.config))
        self.private(self.job.recipients, "age1" + "a" * 58 + "\nage1" + "b" * 58)
        self.dump("myteam")
        self.dump("checkin")
        self.job.encrypt = self.encrypt

    def writer(self, key_id, key):
        self.server.allowed["buckets"] = [{"id": key_id}]
        return self.client(key_id, key)

    def private(self, path, text):
        path.write_text(text)
        path.chmod(0o600)
        return path

    def dump(self, db, minutes=20):
        stamp = (self.now - timedelta(minutes=minutes)).strftime("%Y-%m-%d_%H-%M-%S")
        return self.private(self.root / f"{db}_{stamp}.dump", db)

    def encrypt(self, source=None, target=None):
        if source:
            target.write_bytes(b"encrypted " + source.read_bytes())

    def run_job(self, expected=0, command="run"):
        self.job.now = self.now
        self.job.failed = False
        self.server.uploads.clear()
        log = io.StringIO()
        with redirect_stdout(log), redirect_stderr(log):
            result = self.job.run(command)
        self.log = log.getvalue()
        for value in (TOKEN, SECRET, "private settings", self.server.base):
            self.assertNotIn(value, self.log)
        self.assertEqual(result, expected, self.log)
        return [headers["X-Bz-File-Name"] for _, headers, _ in self.server.uploads]

    def test_repeat_new_dump_and_new_day(self):
        names = self.run_job()
        self.assertEqual(len(names), 5)
        self.assertEqual(self.server.uploads[0][2], self.server.uploads[1][2])
        self.assertEqual(self.run_job(), [])
        self.dump("myteam", 1)
        self.assertEqual(self.run_job(), ["myteam/2026-01-01T23-19-00Z.dump.age"])
        self.now += timedelta(hours=1)
        self.dump("checkin")
        self.dump("myteam")
        self.assertEqual(len(self.run_job()), 5)
        state = json.loads(self.job.state.read_text())
        self.assertEqual(set(state), set(offsite.ITEMS))
        self.assertEqual(state["daily/myteam"]["time"], "2026-01-02T00-20-00Z")
        self.assertEqual(self.job.state.stat().st_mode & 0o777, 0o600)

    def test_daily_uses_run_day_at_midnight(self):
        self.run_job()
        self.now += timedelta(minutes=41)
        self.dump("myteam", 2)
        self.dump("checkin", 2)
        self.assertEqual(len(self.run_job()), 5)
        self.dump("myteam", 0)
        self.assertEqual(len(self.run_job()), 1)

    def test_invalid_newest_dump(self):
        for fault in ("empty", "link", "directory", "mode", "owner", "future", "stale", "missing"):
            with self.subTest(fault=fault):
                for path in self.root.glob("myteam_*"):
                    path.unlink()
                path = self.dump("myteam", {"future": -1, "stale": 91}.get(fault, 1))
                if fault == "empty":
                    path.write_bytes(b"")
                if fault in ("link", "directory", "missing"):
                    path.unlink()
                if fault == "link":
                    path.symlink_to(self.settings)
                if fault == "directory":
                    path.mkdir()
                if fault == "mode":
                    path.chmod(0o644)
                if fault == "owner":
                    with patch.object(self.job, "owner", self.job.owner + 1):
                        with self.assertRaises(offsite.Error):
                            self.job.latest("myteam")
                    continue
                self.job.state.unlink(missing_ok=True)
                self.assertEqual(len(self.run_job(1)), 3)
                if fault == "directory":
                    path.rmdir()

    def test_missing_settings(self):
        self.config["settings_paths"].append(str(self.root / "missing"))
        self.private(self.job.config, json.dumps(self.config))
        self.assertEqual(len(self.run_job(1)), 5)
        self.assertIn(str(self.root / "missing"), self.log)
        self.assertIn("No such file or directory", self.log)
        self.assertIn("settings-partial/", self.log)
        data = self.server.uploads[-1][2].removeprefix(b"encrypted ")
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            self.assertEqual(archive.getnames(), [str(self.settings).lstrip("/")])
        self.assertEqual(self.run_job(1), [])
        (self.root / "missing").write_text("restored")
        self.assertEqual(len(self.run_job()), 1)
        self.assertEqual(self.run_job(), [])

    def test_path_error_redacts_key(self):
        self.config["settings_paths"].append(str(self.root / SECRET))
        self.private(self.job.config, json.dumps(self.config))
        self.run_job(1)
        self.assertIn("[hidden]", self.log)

    def test_settings_change_during_archive(self):
        original = tarfile.TarFile.add

        def truncate(archive, source, *args, **kwargs):
            self.settings.write_bytes(b"")
            return original(archive, source, *args, **kwargs)

        with patch.object(tarfile.TarFile, "add", truncate):
            self.assertTrue(self.run_job(1)[-1].startswith("settings-partial/"))
            self.assertIn("Missing or empty settings", self.log)
            self.settings.write_text("repaired")
            self.assertEqual(self.run_job(1), [])
        self.settings.write_text("repaired")
        self.assertTrue(self.run_job()[0].startswith("settings/"))

    def test_partial_empty_and_folder(self):
        file = self.root / "empty"
        folder = self.root / "folder"
        folder.mkdir()
        file.touch()
        self.config["settings_paths"].extend([str(file), str(folder)])
        self.private(self.job.config, json.dumps(self.config))
        self.assertTrue(self.run_job(1)[-1].startswith("settings-partial/"))
        self.assertIn("Empty file", self.log)
        self.assertIn("Empty folder", self.log)
        self.assertEqual(self.run_job(1), [])
        file.write_text("ok")
        (folder / "nested").mkdir()
        (folder / "nested" / "data").write_text("ok")
        self.assertTrue(self.run_job()[0].startswith("settings/"))

    def test_future_and_valid(self):
        future = self.dump("myteam", -1)
        self.assertEqual(len(self.run_job(1)), 5)
        self.assertIn("Future dump " + future.name, self.log)
        self.assertIn("myteam/2026-01-01T23-00-00Z.dump.age", self.log)

    def test_space_size_and_lifetime(self):
        paths = []

        def encrypt(source=None, target=None):
            if source:
                self.assertFalse(any(path.exists() for path in paths))
                paths.append(target)
            self.encrypt(source, target)

        self.job.encrypt = encrypt
        self.run_job()
        self.assertFalse(any(path.exists() for path in paths))
        self.job.state.unlink()
        with patch.object(offsite, "MAX_SETTINGS", 1):
            self.assertEqual(len(self.run_job(1)), 4)
            self.assertIn("50 MB", self.log)
        self.job.state.unlink()
        with patch("b2.shutil.disk_usage") as disk:
            disk.return_value.free = 1024**3 + 3 * len("myteam") - 1
            self.assertEqual(self.run_job(1), [])
            self.assertIn("Insufficient temporary space", self.log)

    def test_overdue(self):
        self.run_job()
        self.now += timedelta(hours=4)
        self.run_job(command="status")
        self.assertEqual(self.log.count("Overdue"), 2)
        self.now += timedelta(hours=23)
        self.run_job(command="status")
        self.assertEqual(self.log.count("Overdue"), 5)

    def test_wrong_right_and_upload_failure(self):
        self.server.allowed["capabilities"] = ["readFiles"]
        self.assertEqual(self.run_job(1), [])
        self.server.allowed["capabilities"] = ["writeFiles"]
        self.server.errors = [403]
        self.assertEqual(len(self.run_job(1)), 5)
        self.assertEqual(self.run_job(), ["myteam/2026-01-01T23-00-00Z.dump.age"])

    def test_one_wrong_bucket(self):
        self.config["hourly"]["key_id"] = "other"
        self.private(self.job.config, json.dumps(self.config))
        self.assertEqual(len(self.run_job(1)), 3)
        self.assertIn("Invalid writer rights", self.log)

    def test_encryption_failure(self):
        def encrypt(source=None, target=None):
            if source and source.name.startswith("myteam"):
                raise OSError(SECRET)
            self.encrypt(source, target)

        self.job.encrypt = encrypt
        self.assertEqual(len(self.run_job(1)), 3)
        self.assertEqual(len(self.log.splitlines()), 4)

    def test_failed_state_write(self):
        with patch.object(Path, "replace", autospec=True, side_effect=OSError(SECRET)):
            self.assertEqual(len(self.run_job(1)), 5)
        self.assertFalse(self.job.state.exists())
        self.assertIn("State write failed", self.log)
        self.assertEqual(len(self.run_job()), 5)
        self.dump("myteam", 1)
        previous = self.job.state.read_bytes()
        with patch.object(Path, "replace", autospec=True, side_effect=OSError(SECRET)):
            self.assertEqual(len(self.run_job(1)), 1)
        self.assertEqual(self.job.state.read_bytes(), previous)
        self.assertEqual(len(self.run_job()), 1)

    def test_partial_state_write(self):
        real_save = offsite.save

        def fail_first(path, data):
            if "hourly/myteam" in data:
                raise OSError(SECRET)
            real_save(path, data)

        with patch.object(offsite, "save", fail_first):
            self.assertEqual(len(self.run_job(1)), 5)
        self.assertNotIn("hourly/myteam", json.loads(self.job.state.read_text()))
        self.assertEqual(len(self.run_job()), 1)

    def test_broken_state_and_clock(self):
        for bad in ("{", "[]", '{"daily/settings":{}}', '{"unknown":1}'):
            self.private(self.job.state, bad)
            self.run_job(1, "status")
            self.assertEqual(self.job.state.read_text(), bad)
            self.assertEqual(len(self.run_job(1)), 5)
            self.assertEqual(self.run_job(), [])
        self.now -= timedelta(minutes=1)
        self.run_job(1, "status")
        self.assertEqual(len(self.run_job(1)), 5)
        self.assertEqual(self.run_job(), [])

    def test_configure_with_broken_state(self):
        self.private(self.job.state, "{")
        with patch("sys.stdin", io.StringIO(json.dumps(self.config))):
            self.run_job(command="configure")
        self.assertEqual(self.job.state.read_text(), "{")

    def test_settings_link(self):
        link = self.root / "link"
        link.symlink_to(self.settings)
        self.config["settings_paths"].append(str(link))
        self.private(self.job.config, json.dumps(self.config))
        self.assertEqual(len(self.run_job(1)), 5)
        self.assertIn("Symbolic link", self.log)
        data = self.server.uploads[-1][2].removeprefix(b"encrypted ")
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            self.assertEqual(archive.getnames(), [str(self.settings).lstrip("/")])

    def test_status_and_lock(self):
        self.run_job()
        self.server.requests.clear()
        self.now += timedelta(seconds=42)
        self.run_job(command="status")
        self.assertEqual(self.log.count("42s"), 5)
        self.assertFalse(self.server.requests)
        with (self.root / "lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.run_job(1)

    def test_check_and_configure(self):
        self.job.config.unlink()
        with patch("sys.stdin", io.StringIO(json.dumps(self.config))):
            self.run_job(command="configure")
        self.assertEqual(self.job.config.stat().st_mode & 0o777, 0o600)
        self.run_job(command="check")
        self.assertFalse(self.server.uploads)
        for path in (self.job.config, self.job.recipients):
            path.chmod(0o644)
            self.run_job(1, "check")
            path.chmod(0o600)
        self.private(self.job.recipients, ("age1" + "a" * 58 + "\n") * 2)
        self.run_job(1, "check")
        with patch("sys.stdin", io.StringIO(SECRET)):
            self.run_job(1, "configure")
        self.assertEqual(json.loads(self.job.config.read_text()), self.config)

    def test_invalid_config(self):
        for change in ({"settings_paths": []}, {"settings_paths": ["relative"]},
                       {"settings_paths": ["/a/../b"]}, {"daily": self.config["hourly"]},
                       {"hourly": {"key": SECRET}}, {"extra": SECRET},
                       {"hourly": {**self.config["hourly"], "key_id": "id/+"}},
                       {"hourly": {**self.config["hourly"], "bucket_id": "id/+"}},
                       {"hourly": {**self.config["hourly"], "key": SECRET + "\n"}},
                       {"hourly": {**self.config["hourly"], "key": ""}}):
            self.private(self.job.config, json.dumps({**self.config, **change}))
            self.run_job(1, "check")
            self.assertFalse(self.server.requests)

    @unittest.skipUnless(AGE and KEYGEN, "Install age and age-keygen for the encryption test")
    def test_age(self):
        del self.job.encrypt
        help_text = subprocess.run([KEYGEN, "--help"], capture_output=True)
        options = ["-pq=false"] if b"-pq=" in help_text.stdout + help_text.stderr else []
        keys = []
        for index in range(2):
            path = self.root / str(index)
            subprocess.run([KEYGEN, *options, "-o", str(path)], check=True, capture_output=True)
            keys.append(subprocess.check_output([KEYGEN, "-y", str(path)]).decode())
        self.private(self.job.recipients, "".join(keys))
        self.run_job()
        for index in range(2):
            data = subprocess.run([AGE, "-d", "-i", str(self.root / str(index))],
                                  input=self.server.uploads[0][2], capture_output=True, check=True)
            self.assertEqual(data.stdout, b"myteam")
        self.private(self.job.recipients, keys[0] + "age1" + "a" * 58)
        self.run_job(1, "check")
