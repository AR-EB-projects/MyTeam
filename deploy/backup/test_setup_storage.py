from contextlib import redirect_stdout, redirect_stderr
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
import io
import os
import shutil
import select
import json
from pathlib import Path
import unittest
import subprocess
import tempfile
from unittest.mock import patch

from test_b2 import FakeB2, SECRET, TOKEN


def load(file):
    loader = SourceFileLoader(file, str(Path(__file__).with_name(file)))
    module = module_from_spec(spec_from_loader(file, loader))
    loader.exec_module(module)
    return module


setup = load("setup-storage")
offsite = load("myteam-offsite")


class Programs(unittest.TestCase):
    def test_real_entry_points(self):
        with tempfile.TemporaryDirectory() as home:
            for name, args, expected in (
                ("setup-storage", [], b"Bucket prefix:"),
                ("setup-storage", ["--check"], b"Storage setup failed"),
                ("setup-storage", ["bad"], b"Use setup-storage"),
                ("check-copies", ["bad"], b"Use check-copies"),
                ("myteam-offsite", ["bad"], b"Use run, status"),
                ("restore-test", ["--help"], b"--without-alarm"),
            ):
                with self.subTest(program=name, args=args):
                    result = subprocess.run([Path(__file__).with_name(name), *args], env={"HOME": home},
                                            stdin=subprocess.DEVNULL, capture_output=True,
                                            start_new_session=True, timeout=5)
                    self.assertEqual(result.returncode, int(name != "restore-test"))
                    self.assertIn(expected, result.stdout + result.stderr)
                    if name == "setup-storage" and not args:
                        (Path(home) / ".config/myteam-backup/setup-progress.json").unlink()

    def test_exclusive_before_prompt(self):
        with tempfile.TemporaryDirectory() as home:
            args = [Path(__file__).with_name("setup-storage")]
            env = {"HOME": home}
            with subprocess.Popen(args, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, start_new_session=True) as first:
                try:
                    self.assertTrue(select.select([first.stdout], [], [], 5)[0])
                    self.assertEqual(os.read(first.stdout.fileno(), 100), b"Bucket prefix: ")
                    path = Path(home) / ".config/myteam-backup/setup-progress.json"
                    before = path.read_bytes()
                    self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                    second = subprocess.run(args, env=env, stdin=subprocess.DEVNULL,
                                            capture_output=True, timeout=5)
                    self.assertEqual(second.returncode, 1)
                    self.assertNotIn(b"Bucket prefix", second.stdout)
                    self.assertEqual(path.read_bytes(), before)
                finally:
                    first.communicate(timeout=5)

    def test_installed_files(self):
        source = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory(dir=source) as temp:
            root = Path(temp)
            (root / "usr/local/sbin").mkdir(parents=True)
            (root / "etc/systemd/system").mkdir(parents=True)
            (root / "var/lib").mkdir(parents=True)
            for name in ("b2.py", "settings_archive.py", "myteam-offsite",
                         "myteam-offsite.service", "myteam-offsite.timer"):
                shutil.copy(source / name, root / name)
            installer = (source / "install-offsite").read_text()
            for directory in ("/usr/local", "/etc", "/var/lib"):
                installer = installer.replace(directory, str(root) + directory)
            installer = installer.replace("/usr/bin/age", "/usr/bin/bash")
            installer = installer.replace("$EUID == 0", "$EUID == " + str(os.getuid()))
            installer = installer.replace("-o root -g root", f"-o {os.getuid()} -g {os.getgid()}")
            installer = installer.replace("0:0:", f"{os.getuid()}:{os.getgid()}:")
            script = root / "install-offsite"
            script.write_text(installer)
            args = ["bash", script]
            subprocess.run(args, capture_output=True, check=True)
            subprocess.run(args + ["--check"], capture_output=True, check=True)
            for name in ("settings_archive.py", "b2.py"):
                module = root / "usr/local/lib/myteam-offsite" / name
                module.unlink()
                result = subprocess.run(args + ["--check"], capture_output=True)
                self.assertEqual(result.returncode, 1)
                self.assertIn(name.encode(), result.stderr)
                subprocess.run(args, capture_output=True, check=True)


class SetupTests(FakeB2):
    def run_setup(self, expected=0, args=()):
        output = io.StringIO()
        with patch("builtins.input", side_effect=["example", "/etc/test", ""]), \
                redirect_stdout(output), redirect_stderr(output):
            result = setup.run(list(args), self.root, self.client, self.client)
        self.assertEqual(result, expected, output.getvalue())
        for secret in (SECRET, TOKEN, self.server.base):
            self.assertNotIn(secret, output.getvalue())
        return output.getvalue()

    def test_atomic_initial_journal(self):
        def partial_write(data, file):
            file.write("{")
            raise OSError("Write failed")

        with patch("b2.json.dump", side_effect=partial_write):
            self.run_setup(1)
        self.assertFalse(any(self.root.iterdir()))
        self.assertFalse(self.server.requests)
        self.run_setup()

    def test_initial_journal_does_not_replace_another_writer(self):
        path = self.root / "setup-progress.json"
        link = os.link

        def publish_first(source, target):
            self.assertEqual(target, path)
            path.write_text("first")
            link(source, target)

        with patch("b2.os.link", side_effect=publish_first):
            self.run_setup(1)
        self.assertEqual(path.read_text(), "first")
        self.assertFalse(self.server.requests)

    def test_create_and_check(self):
        self.run_setup()
        self.assertEqual(len(self.server.buckets), 2)
        for bucket, name in zip(self.server.buckets, ("hourly", "daily")):
            self.assertRegex(bucket["bucketName"], f"^example-{name}-[0-9a-f]{{8}}$")
        self.assertEqual(len(self.server.keys), 4)
        self.assertEqual({file.name for file in self.root.iterdir()},
                         {"server-config.json", "reader.json", "checker.json"})
        for file in self.root.iterdir():
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.server.calls.clear()
        self.run_setup(1)
        self.assertFalse(self.server.calls)
        self.run_setup(args=["--check"])
        self.assertEqual([path.split("_")[-1] for path, _ in self.server.calls], ["buckets", "keys"])

    def test_configure(self):
        self.run_setup()
        job = offsite.Offsite(self.root, self.root, self.root, owner=self.root.stat().st_uid,
                              client=self.client)
        data = (self.root / "server-config.json").read_text()
        with patch.object(job, "check_recipients"), patch("sys.stdin", io.StringIO(data)):
            self.assertEqual(job.run("configure"), 0)
        self.assertEqual(json.loads(job.config.read_text()), json.loads(data))

    def test_changed_settings(self):
        self.run_setup()

        def reject():
            self.run_setup(1, ["--check"])
            self.assertFalse((self.root / "setup-progress.json").exists())

        bucket = self.server.buckets[0]
        for field, value in (("bucketType", "allPublic"), ("lifecycleRules", []),
                             ("fileLockConfiguration", {"value": {"isFileLockEnabled": False}})):
            with patch.dict(bucket, {field: value}):
                reject()
        retention = bucket["fileLockConfiguration"]["value"]["defaultRetention"]
        with patch.dict(retention, {"mode": "governance"}):
            reject()
        with patch.dict(retention["period"], {"duration": 8}):
            reject()
        for key in self.server.keys.values():
            with patch.dict(key, {"capabilities": ["writeFiles", "deleteFiles"]}):
                reject()

    def test_partial_creation(self):
        with patch.object(setup.B2, "create_key", side_effect=ValueError(SECRET)):
            log = self.run_setup(1)
        self.assertIn("hourly created", log)
        self.assertIn("daily created", log)
        self.assertIn("hourly-writer creation started", log)
        self.assertNotIn("hourly-writer created", log)

    def test_journal_before_and_after_requests(self):
        path = self.root / "setup-progress.json"
        original = setup.B2._call

        def request(api, operation, **params):
            data = json.loads(path.read_text())
            self.assertEqual(data["request"][::2], [operation, "pending"])
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            if operation == "create_key" and len(self.server.keys) == 3:
                raise ValueError(SECRET)
            return original(api, operation, **params)

        with patch.object(setup.B2, "_call", request):
            self.run_setup(1)
        data = json.loads(path.read_text())
        self.assertEqual(data["request"], ["create_key", "reader", "pending"])
        for key_id, key in self.server.keys.items():
            self.assertEqual(data["created"][key["keyName"]], {"id": key_id, "key": SECRET})
        self.assertEqual(len(data["created"]), 5)
        self.server.requests.clear()
        for args in ([], ["--check"]):
            log = self.run_setup(1, args)
            for name, entry in data["created"].items():
                self.assertIn(name + " " + entry["id"], log)
            self.assertIn("revoke", log)
        self.assertFalse(self.server.requests)

    def test_journal_bucket_before_retention(self):
        original = setup.B2._call

        def request(api, operation, **params):
            if operation == "update_bucket":
                raise ValueError(SECRET)
            return original(api, operation, **params)

        with patch.object(setup.B2, "_call", request):
            self.run_setup(1)
        data = json.loads((self.root / "setup-progress.json").read_text())
        self.assertEqual(data["created"][self.server.created["bucketName"]]["id"], "one")
        self.assertEqual(data["request"], ["update_bucket", "one", "pending"])

    def test_journal_final_check_failure(self):
        with patch.object(setup, "check", side_effect=ValueError(SECRET)):
            self.run_setup(1)
        data = json.loads((self.root / "setup-progress.json").read_text())
        self.assertEqual(len(data["created"]), 6)

    def test_check_journal_recovery(self):
        path = self.root / "setup-progress.json"
        with patch.object(setup, "check", side_effect=ValueError(SECRET)):
            self.run_setup(1)
        before = path.read_bytes()
        self.assertIn("Run setup-storage --check first", self.run_setup(1))
        self.server.auth_status = 503
        self.assertNotIn("revoke", self.run_setup(1, ["--check"]))
        self.assertEqual(path.read_bytes(), before)
        self.server.auth_status = 200
        self.run_setup(args=["--check"])
        self.assertFalse(path.exists())
        self.server.auth_status = 503
        self.run_setup(1, ["--check"])
        self.assertFalse(path.exists())
        self.server.auth_status = 200
        self.run_setup(args=["--check"])
