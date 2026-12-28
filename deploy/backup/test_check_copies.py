from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
import io
from pathlib import Path
import unittest
from unittest.mock import patch

from backup import ITEMS, STAMP
from test_b2 import FakeB2, SECRET, TOKEN
from test_setup_storage import load

checks = load("check-copies")


def record(item, stamp, size=100):
    extension = "tar" if item == "settings" else "dump"
    return {"fileName": f"{item}/{stamp.strftime(STAMP)}.{extension}.age",
            "contentLength": size, "action": "upload", "fileId": item}


class CopyTests(FakeB2):
    def setUp(self):
        super().setUp()
        self.now = datetime(2026, 1, 2, 1, 30, tzinfo=timezone.utc)
        self.config = {"key_id": "id", "key": SECRET, "buckets": {"hourly": "one", "daily": "two"}}
        self.server.allowed = {"capabilities": ["listFiles"], "namePrefix": None,
                               "buckets": [{"id": "one"}, {"id": "two"}]}
        for bucket, key in self.config["buckets"].items():
            self.server.files[key] = [record(item, self.now) for item in ITEMS[bucket]]

    def check(self, expected):
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(checks.check(self.config, self.now, self.client), expected)
        for value in (TOKEN, SECRET, self.server.base, ".age", "100", "one", "two"):
            self.assertNotIn(value, out.getvalue())
        return out.getvalue()

    def test_age_and_size_boundaries(self):
        for key, hours in (("one", 3), ("two", 26)):
            files = self.server.files[key]
            stamp = self.now - timedelta(hours=hours)
            files[0] = record("myteam", stamp, 50)
            files.append(record("myteam", stamp - timedelta(hours=1)))
            self.assertEqual(self.check(0).count("OK"), 5)
            files[0] = record("myteam", stamp, 49)
            self.assertIn("Small copy", self.check(1))
            files[0] = record("myteam", stamp - timedelta(seconds=1))
            self.assertIn("Old copy", self.check(1))
            files[0] = record("myteam", self.now)

    def test_future_and_missing(self):
        files = self.server.files["two"]
        stamp = self.now + timedelta(minutes=10)
        files[-1] = record("settings", stamp)
        self.check(0)
        files[-1] = record("settings", stamp + timedelta(seconds=1))
        self.assertIn("Future copy", self.check(1))
        files.pop()
        self.assertIn("Missing copy", self.check(1))

    def test_error(self):
        self.server.files["one"] = None
        self.assertIn("List failed", self.check(1))
        self.server.allowed["capabilities"] = ["readFiles"]
        authorize = checks.authorize
        with patch.object(checks, "read", return_value=self.config), \
                patch.object(checks, "authorize", side_effect=lambda config, role:
                             authorize(config, role, self.client)), \
                redirect_stdout(io.StringIO()) as log:
            self.assertEqual(checks.main(), 1)
        self.assertIn("Checker key or connection failed", log.getvalue())
        self.assertNotIn(SECRET, log.getvalue())

    def test_workflow(self):
        workflow = (Path(__file__).parents[2] / ".github/workflows/backup-check.yml").read_text()
        self.assertNotIn("pull_request", workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' || vars.BACKUP_CHECK_ENABLED == 'true'", workflow)
        self.assertIn("contents: read", workflow)
        self.assertRegex(workflow, r"actions/checkout@[a-f0-9]{40}")
        self.assertEqual(workflow.count("secrets."), 1)
