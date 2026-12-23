"""Check the comment edit and result with fake GitHub data."""
import copy
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[2] / "scripts/ci"))
from approve_release import approval, authorized, check_live, finish, main, marker, BOX, TICK, production_state
from release_data import ReadError, Refusal

ROOT = "repos/owner/repo"
COMMIT = "a" * 40
RELEASE = "20261223-1234-" + COMMIT[:12]
URL = "https://github.com/owner/repo/actions/runs/1/attempts/1"


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.old = f"{marker(RELEASE)}\nRelease ID: `{RELEASE}`\n{BOX}"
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
        for side in ("new", "both", "event only"):
            event = copy.deepcopy(self.event)
            event["comment"]["body"] = event["comment"]["body"].replace("\n", "\r\n")
            if side == "both":
                event["changes"]["body"]["from"] = self.old.replace("\n", "\r\n")
            self.live = copy.deepcopy(event["comment"])
            if side == "event only":
                self.live["body"] = self.live["body"].replace("\r\n", "\n")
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
        for result, state, expected in (("success", "failed", "Released to production by AtanasRaev"),
                                        ("failure", "refused", "refused before any change"),
                                        ("failure", "released", "Already released to production"),
                                        ("failure", "failed", "failed during release: check production before you try again")):
            with self.subTest(result=result, state=state):
                self.assertTrue(finish(ROOT, self.event, "AtanasRaev", result, URL, self.get, self.write, state))
                path, method, body = self.writes[-1]
                self.assertEqual((path, method), (f"{ROOT}/issues/comments/123", "PATCH"))
                self.assertIn(expected, body)
                self.assertIn(URL, body)
                self.assertNotIn(TICK, body)
                self.assertEqual(BOX in body, result != "success" and state != "released")

    def data(self, *runs, checks=()):
        """Give each run as (run ID, deploy job conclusion or "missing", VPS step or None)."""
        data = {f"{ROOT}/actions/workflows/release.yml/runs?event=workflow_dispatch&branch=master&per_page=100&head_sha={COMMIT}":
                {"total_count": 0, "workflow_runs": []},
                f"{ROOT}/actions/workflows/approve-release.yml/runs?event=issue_comment&branch=master&per_page=100&head_sha={COMMIT}":
                {"total_count": len(runs), "workflow_runs": [
                    {"id": number, "event": "issue_comment", "head_branch": "master", "head_sha": COMMIT,
                     "conclusion": None, "run_attempt": 1} for number, _, _ in runs]}}
        for number, conclusion, step in runs:
            jobs = list(checks) if number == 1 else []
            if conclusion != "missing":
                jobs.append({"name": "release / deploy", "conclusion": conclusion,
                             "steps": [dict(step, name="Deploy on VPS")] if step else []})
            data[f"{ROOT}/actions/runs/{number}/jobs?filter=all&per_page=100"] = {"total_count": len(jobs), "jobs": jobs}
        return data

    def test_production_state(self):
        ran = {"conclusion": "failure", "started_at": "now"}
        skipped = {"conclusion": "skipped", "started_at": "now"}
        released = (2, "success", dict(ran, conclusion="success"))
        for runs, expected in (
                ([(1, "skipped", None)], ("refused", 1)),
                ([(1, "failure", skipped)], ("refused", 1)),
                ([(1, "failure", ran)], ("failed", 1)),
                ([(1, "failure", None)], ("failed", 1)),
                ([(1, "failure", {"conclusion": None, "started_at": None})], ("failed", 1)),
                ([(1, "cancelled", dict(ran, conclusion="cancelled"))], ("failed", 1)),
                # A second tick during a release: the first run released the commit.
                ([(1, "failure", skipped), released], ("released", 2)),
                ([(1, "failure", ran), released], ("failed", 1)),
                ([(1, "skipped", None), (2, "failure", ran)], ("failed", 2))):
            with self.subTest(runs=runs):
                self.assertEqual(production_state(ROOT, COMMIT, 1, False, self.data(*runs).__getitem__), expected)

    def test_missing_deploy_job_is_not_proof(self):
        def check(conclusion):
            return [{"name": "release / verify", "conclusion": conclusion}]
        for checks, call_skipped, expected in (([], False, "failed"), (check("success"), False, "failed"),
                                               (check("failure"), False, "refused"), ([], True, "refused")):
            with self.subTest(checks=checks, call_skipped=call_skipped):
                data = self.data((1, "missing", None), checks=checks)
                self.assertEqual(production_state(ROOT, COMMIT, 1, call_skipped, data.__getitem__), (expected, 1))

    def test_production_state_without_data(self):
        def unreadable(_path):
            raise ReadError("GitHub unavailable")
        self.assertEqual(production_state(ROOT, COMMIT, 1, False, unreadable), ("failed", 1))

    def test_finish_reports_the_state_of_the_correct_commit(self):
        data = self.data((1, "skipped", None), (2, "success", {"conclusion": "success", "started_at": "now"}))
        data[f"{ROOT}/issues/comments/123"] = self.live
        env = {"REPOSITORY": "owner/repo", "ACTOR": "AtanasRaev", "RELEASE_RESULT": "failure", "GITHUB_RUN_ID": "1"}
        for commit, expected, number in ((COMMIT, "Already released to production", 2),
                                         ("b" * 40, "This offer is outdated", 1)):
            with self.subTest(commit=commit), patch.dict(os.environ, dict(env, GITHUB_SHA=commit)), patch(
                    "sys.argv", ["approve_release.py", "--finish"]), patch(
                    "approve_release.read_event", return_value=self.event), patch(
                    "approve_release.api", data.__getitem__), patch("approve_release.write_comment", self.write):
                self.assertEqual(main(), 1)
                self.assertIn(expected, self.writes[-1][2])
                self.assertNotIn("refused before any change", self.writes[-1][2])
                self.assertNotIn(BOX, self.writes[-1][2])
                self.assertIn(f"/actions/runs/{number})", self.writes[-1][2])

    def test_visible_release_id_must_match(self):
        self.event["changes"]["body"]["from"] = self.old.replace(f"ID: `{RELEASE}`", "ID: `20261222-1234-bbbbbbbbbbbb`")
        self.event["comment"]["body"] = self.event["changes"]["body"]["from"].replace(BOX, TICK)
        with self.assertRaisesRegex(Refusal, "visible release ID"):
            approval(self.event)

    def test_retry_replaces_previous_result(self):
        self.event["changes"]["body"]["from"] += "\nRelease result: old"
        self.event["comment"]["body"] += "\nRelease result: old"
        self.live = copy.deepcopy(self.event["comment"])
        self.assertTrue(finish(ROOT, self.event, "other", "skipped", URL, self.get, self.write))
        self.assertEqual(self.writes[-1][2].count("Release result:"), 1)
        self.assertNotIn("Release result: old", self.writes[-1][2])


if __name__ == "__main__":
    unittest.main()
