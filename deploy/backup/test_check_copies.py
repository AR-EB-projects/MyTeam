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

    def test_ignore_unrelated_and_partial(self):
        for bucket, items in ITEMS.items():
            key = self.config["buckets"][bucket]
            self.server.files[key] = [record(item, self.now) for item in items]
            self.server.files[key].extend([{"fileName": "start", "action": "upload"}, {"fileName": "myteam/unknown", "action": "upload"}])
        self.assertEqual(self.check(0).count("OK"), 5)
        self.server.files["two"][2]["fileName"] = "settings-partial/2026-01-01T00-00-00Z.tar.age"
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

    def test_recovery_order_and_key_directory(self):
        docs = (Path(__file__).resolve().parents[2] / "docs/backups.md").read_text()
        keys = docs.split("## Set up the keys")[1].split("## Start the service")[0]
        self.assertLess(keys.index("cd ~/.config/myteam-backup"), keys.index("age-keygen"))
        self.assertIn("umask 077", keys)
        for name in ("/root/backup_postgres.sh", "/root/deploy-checkin.sh", "/etc/nginx",
                     "/var/spool/cron/crontabs/root", "/srv/myteam/production/shared/.env",
                     "CheckIn settings", "Never include a private SSH key"):
            self.assertIn(name, keys)
        steps = docs.split("## The server is lost")[1].split("## Change a key holder")[0]
        order = ["pg_restore --exit-on-error", "/root/backup_postgres.sh", "/var/www/MyTeam/.env",
                 "pm2 start npm", "./install-staging", "/usr/local/sbin/myteam-secret-hashes",
                 "deploy/vps/build-release", "step 11", "step 12 to seed staging", "./install-production",
                 "myteam-production prepare ID",
                 "myteam-production cutover ID", "myteam-production status"]
        self.assertIn("steps 1 to 10", steps)
        self.assertIn("Exclude the old link `/etc/nginx/sites-enabled/myteam-staging`", steps)
        self.assertNotIn("with synthetic data", steps.split("step 11")[0])
        self.assertIn("The procedure passed a check against the code.", docs)
        self.assertNotIn("I checked", docs)
        positions = [steps.index(command) for command in order]
        self.assertEqual(positions, sorted(positions))
        for text in ("60 days", "Enable workflow", "failure email", "--without-alarm", "empty server"):
            self.assertIn(text, docs)

    def test_workflow(self):
        workflow = (Path(__file__).parents[2] / ".github/workflows/backup-check.yml").read_text()
        self.assertNotIn("pull_request", workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' || vars.BACKUP_CHECK_ENABLED == 'true'", workflow)
        self.assertIn("contents: read", workflow)
        self.assertRegex(workflow, r"actions/checkout@[a-f0-9]{40}")
        self.assertEqual(workflow.count("secrets."), 1)
