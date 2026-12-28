from contextlib import redirect_stdout, redirect_stderr
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from test_b2 import FakeB2, SECRET, TOKEN


def load(file):
    loader = SourceFileLoader(file, str(Path(__file__).with_name(file)))
    module = module_from_spec(spec_from_loader(file, loader))
    loader.exec_module(module)
    return module


setup = load("setup-storage")
offsite = load("myteam-offsite")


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
        bucket = self.server.buckets[0]
        for field, value in (("bucketType", "allPublic"), ("lifecycleRules", []),
                             ("fileLockConfiguration", {"value": {"isFileLockEnabled": False}})):
            with patch.dict(bucket, {field: value}):
                self.run_setup(1, ["--check"])
        retention = bucket["fileLockConfiguration"]["value"]["defaultRetention"]
        with patch.dict(retention, {"mode": "governance"}):
            self.run_setup(1, ["--check"])
        with patch.dict(retention["period"], {"duration": 8}):
            self.run_setup(1, ["--check"])
        for key in self.server.keys.values():
            with patch.dict(key, {"capabilities": ["writeFiles", "deleteFiles"]}):
                self.run_setup(1, ["--check"])

    def test_partial_creation(self):
        with patch.object(setup.B2, "create_key", side_effect=ValueError(SECRET)):
            log = self.run_setup(1)
        self.assertIn("hourly created", log)
        self.assertIn("daily created", log)
        self.assertIn("hourly-writer creation started", log)
        self.assertNotIn("hourly-writer created", log)
