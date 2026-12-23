"""Check the comment edit and result with fake GitHub data."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parents[2] / "scripts/ci"))
from approve_release import approval, authorized, check_live, finish, marker, BOX, TICK, production_started
from verify_release import Refusal

ROOT = "repos/owner/repo"
RELEASE = "20261223-1234-" + "a" * 12
URL = "https://github.com/owner/repo/actions/runs/1/attempts/1"


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.old = f"{marker(RELEASE)}\nRelease ID: {RELEASE}\n{BOX}"
        self.event = {"action": "edited", "issue": {"pull_request": {}},
                      "changes": {"body": {"from": self.old}},
                      "comment": {"id": 123, "user": {"login": "github-actions[bot]"},
                                  "body": self.old.replace(BOX, TICK), "updated_at": "now"}}
        self.live = copy.deepcopy(self.event["comment"])
        self.writes = []

    def get(self, path):
        self.assertEqual(path, f"{ROOT}/issues/comments/123")
        return self.live

    def write(self, *args):
        self.writes.append(args)

    def test_exact_tick_and_editors(self):
        self.assertEqual(check_live(ROOT, self.event, self.get), RELEASE)
        self.assertTrue(authorized("AtanasRaev", "emilbankov"))
        self.assertFalse(authorized("other", "emilbankov"))
        self.assertFalse(authorized("AtanasRaev", "other"))

    def test_browser_line_endings(self):
        for side in ("new", "both"):
            event = copy.deepcopy(self.event)
            event["comment"]["body"] = event["comment"]["body"].replace("\n", "\r\n")
            if side == "both":
                event["changes"]["body"]["from"] = self.old.replace("\n", "\r\n")
            self.live = copy.deepcopy(event["comment"])
            with self.subTest(side=side):
                self.assertEqual(check_live(ROOT, event, self.get), RELEASE)
                self.assertTrue(finish(ROOT, event, "AtanasRaev", "success", URL, self.get, self.write))
                self.assertIn("Released to production by AtanasRaev", self.writes[-1][2])
                self.assertNotIn(TICK, self.writes[-1][2])

    def test_changed_text(self):
        self.event["comment"]["body"] += "\nextra text"
        with self.assertRaisesRegex(Refusal, "Only the release box"):
            approval(self.event)

    def test_two_boxes(self):
        self.event["changes"]["body"]["from"] += "\n- [ ] Other"
        self.event["comment"]["body"] += "\n- [ ] Other"
        with self.assertRaisesRegex(Refusal, "one unticked"):
            approval(self.event)

    def test_bad_marker(self):
        self.event["changes"]["body"]["from"] = self.old.replace(RELEASE, "bad")
        self.event["comment"]["body"] = self.event["changes"]["body"]["from"].replace(BOX, TICK)
        with self.assertRaisesRegex(Refusal, "marker"):
            approval(self.event)

    def test_comment_changed_during_release(self):
        self.live["body"] += "\nchanged"
        self.assertFalse(finish(ROOT, self.event, "AtanasRaev", "success", URL, self.get, self.write))
        self.assertEqual(self.writes, [])
        self.live = copy.deepcopy(self.event["comment"])
        self.live["updated_at"] = "later"
        self.assertFalse(finish(ROOT, self.event, "AtanasRaev", "success", URL, self.get, self.write))

    def test_success_and_failure_classes(self):
        for result, started, expected in (("success", True, "Released to production by AtanasRaev"),
                                          ("failure", False, "refused before any change"),
                                          ("failure", True, "failed during release: check production before you try again")):
            with self.subTest(result=result, started=started):
                self.assertTrue(finish(ROOT, self.event, "AtanasRaev", result, URL, self.get, self.write, started))
                path, method, body = self.writes[-1]
                self.assertEqual((path, method), (f"{ROOT}/issues/comments/123", "PATCH"))
                self.assertIn(expected, body)
                self.assertIn(URL, body)
                self.assertNotIn(TICK, body)
                self.assertEqual(BOX in body, result != "success")

    def test_failure_class_from_job_steps(self):
        def jobs(items):
            return lambda _path: {"total_count": len(items), "jobs": items}
        self.assertFalse(production_started(ROOT, "1", "1", jobs([
            {"name": "release / verify", "conclusion": "failure"}])))
        for conclusion in ("success", "failure", "cancelled"):
            self.assertTrue(production_started(ROOT, "1", "1", jobs([
                {"name": "release / deploy", "conclusion": "failure",
                 "steps": [{"name": "Deploy on VPS", "conclusion": conclusion, "started_at": "now"}]}])))
        self.assertFalse(production_started(ROOT, "1", "1", jobs([
            {"name": "release / deploy", "conclusion": "skipped", "steps": []}])))
        self.assertTrue(production_started(ROOT, "1", "1", jobs([])))

    def test_retry_replaces_previous_result(self):
        self.event["changes"]["body"]["from"] += "\nRelease result: old"
        self.event["comment"]["body"] += "\nRelease result: old"
        self.live = copy.deepcopy(self.event["comment"])
        self.assertTrue(finish(ROOT, self.event, "other", "skipped", URL, self.get, self.write))
        self.assertEqual(self.writes[-1][2].count("Release result:"), 1)
        self.assertNotIn("Release result: old", self.writes[-1][2])


if __name__ == "__main__":
    unittest.main()
