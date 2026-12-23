"""Use only fake staging status and GitHub data."""
import copy
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[2] / "scripts/ci"))
from offer_release import check_ready, offer, changes, main
from verify_release import REQUIRED_JOBS
from check_rollback import check
from release_data import ReadError, Refusal, MissingData, guard_deploy, last_production, workflow_runs

ROOT = "repos/owner/repo"
COMMIT = "a" * 40
PREVIOUS = "b" * 40
BETWEEN = "c" * 40
RELEASE = "20261223-1234-" + COMMIT[:12]


def page(key, items):
    return {key: items, "total_count": len(items)}


def pr(number, sha):
    return {"number": number, "merge_commit_sha": sha, "merged_at": "2026-12-23",
            "base": {"ref": "master"}, "title": "untrusted @text"}


def deploy(name, conclusion="success"):
    return {"name": name, "status": "completed", "conclusion": conclusion,
            "completed_at": "2026-12-23T12:00:00Z",
            "steps": [{"name": "Deploy on VPS", "conclusion": conclusion,
                       "started_at": "2026-12-23T11:59:00Z"}]}


def run(number, sha, event, conclusion="success", attempt=1):
    return {"id": number, "head_sha": sha, "event": event, "head_branch": "master",
            "conclusion": conclusion, "run_attempt": attempt}


class OfferTests(unittest.TestCase):
    def setUp(self):
        self.data = {
            f"{ROOT}/git/ref/heads/master": {"object": {"sha": COMMIT}},
            f"{ROOT}/actions/workflows/ci.yml/runs?event=push&branch=master&head_sha={COMMIT}&per_page=100":
                page("workflow_runs", [dict(run(71, COMMIT, "push"), run_number=3, status="completed")]),
            f"{ROOT}/actions/runs/71/attempts/1/jobs?per_page=100": page("jobs", [
                {"name": name, "status": "completed", "conclusion": "success"} for name in REQUIRED_JOBS]),
            f"{ROOT}/commits/{COMMIT}/pulls?per_page=100": [pr(123, COMMIT)],
            f"{ROOT}/commits/{BETWEEN}/pulls?per_page=100": [pr(122, BETWEEN)],
            f"{ROOT}/issues/123/comments?per_page=100&page=1": [],
            f"{ROOT}/compare/{PREVIOUS}...{COMMIT}?per_page=100": {
                "status": "ahead", "total_commits": 2, "commits": [{"sha": BETWEEN}, {"sha": COMMIT}],
                "files": [{"filename": "prisma/migrations/20261223/migration.sql", "status": "added"}]},
        }
        for workflow, event in (("release.yml", "workflow_dispatch"), ("approve-release.yml", "issue_comment"), ("rollback-production.yml", "workflow_dispatch")):
            path = f"{ROOT}/actions/workflows/{workflow}/runs?event={event}&branch=master&per_page=100"
            self.data[path] = page("workflow_runs", [])
            self.data[path + f"&head_sha={COMMIT}"] = page("workflow_runs", [])
        self.data[f"{ROOT}/actions/workflows/release.yml/runs?event=workflow_dispatch&branch=master&per_page=100"] = page(
            "workflow_runs", [run(72, PREVIOUS, "workflow_dispatch")])
        self.data[f"{ROOT}/actions/runs/72/jobs?filter=all&per_page=100"] = page("jobs", [deploy("deploy")])
        self.status = [RELEASE, "no", "yes"]
        self.writes = []

    def get(self, path):
        return copy.deepcopy(self.data[path.replace("&created=%3E%3D2026-12-22", "")])

    def write(self, path, method, body):
        self.writes.append((path, method, body))
        self.data[f"{ROOT}/issues/123/comments?per_page=100&page=1"].append(
            {"user": {"login": "github-actions[bot]"}, "body": body})

    def ready(self):
        return check_ready(ROOT, self.get, lambda: self.status)

    def offer(self):
        return offer(ROOT, COMMIT, RELEASE, self.get, self.write)

    def test_ready_and_duplicate_event(self):
        self.assertEqual(self.ready(), (COMMIT, RELEASE))
        self.assertIn("added", self.offer())
        self.assertEqual(self.writes[0][:2], (f"{ROOT}/issues/123/comments", "POST"))
        body = self.writes[0][2]
        self.assertIn("- [ ] Release to production", body)
        self.assertIn("#122, #123", body)
        self.assertIn("prisma/migrations: yes", body)
        self.assertNotIn("@", body)
        self.assertIn("already exists", self.offer())
        self.assertEqual(len(self.writes), 1)

    def test_not_ready(self):
        for status in ([RELEASE, "yes", "yes"], [RELEASE, "no", "no"], ["20261223-1234-" + "b" * 12, "no", "yes"]):
            self.status = status
            with self.assertRaises(Refusal):
                self.ready()
        self.status = [RELEASE, "no", "yes"]
        self.data[next(path for path in self.data if "ci.yml/runs" in path)]["workflow_runs"][0]["status"] = "in_progress"
        with self.assertRaisesRegex(Refusal, "in_progress"):
            self.ready()
        self.assertFalse(self.writes)

    def test_read_failure(self):
        def unreadable():
            raise ReadError("staging unavailable")
        with self.assertRaises(ReadError):
            check_ready(ROOT, self.get, unreadable)

    def test_not_ready_and_read_error_have_different_exit_results(self):
        with tempfile.TemporaryDirectory() as directory:
            summary = Path(directory) / "summary"
            output = Path(directory) / "output"
            env = {"REPOSITORY": "owner/repo", "GITHUB_STEP_SUMMARY": str(summary),
                   "GITHUB_OUTPUT": str(output)}
            with patch.dict(os.environ, env), patch("sys.argv", ["offer_release.py"]), patch(
                    "offer_release.api", self.get), patch("offer_release.staging_status",
                                                        return_value=[RELEASE, "yes", "yes"]):
                self.assertEqual(main(), 0)
                self.assertIn("Release is not ready", summary.read_text())
                self.assertFalse(output.exists())
            with patch.dict(os.environ, env), patch("sys.argv", ["offer_release.py"]), patch(
                    "offer_release.api", side_effect=ReadError("GitHub unavailable")):
                self.assertEqual(main(), 1)
                self.assertFalse(output.exists())

    def test_no_pr(self):
        self.data[f"{ROOT}/commits/{COMMIT}/pulls?per_page=100"] = []
        self.assertIn("button", self.offer())
        self.assertFalse(self.writes)

    def test_already_released_by_checkbox_and_skipped_run(self):
        path = f"{ROOT}/actions/workflows/approve-release.yml/runs?event=issue_comment&branch=master&per_page=100"
        self.data[path] = self.data[path + f"&head_sha={COMMIT}"] = page("workflow_runs", [run(73, COMMIT, "issue_comment")])
        jobs = f"{ROOT}/actions/runs/73/jobs?filter=all&per_page=100"
        self.data[jobs] = page("jobs", [deploy("release / deploy", "skipped")])
        self.assertIn("added", self.offer())
        self.writes.clear()
        self.data[f"{ROOT}/issues/123/comments?per_page=100&page=1"] = []
        self.data[jobs] = page("jobs", [dict(deploy("release / deploy"), completed_at="2026-12-23T13:00:00Z")])
        self.assertIn("manual Release to production button", self.offer())
        self.assertFalse(self.writes)

    def test_truncated_or_missing_comparison(self):
        entry = self.data[f"{ROOT}/compare/{PREVIOUS}...{COMMIT}?per_page=100"]
        entry["total_commits"] = 101
        self.assertEqual(changes(ROOT, PREVIOUS, COMMIT, self.get), ("unknown", "unknown"))
        entry["total_commits"] = 2
        entry["files"] *= 300
        self.assertEqual(changes(ROOT, PREVIOUS, COMMIT, self.get), ("unknown", "unknown"))
        def missing(_path):
            raise MissingData("missing")
        self.assertEqual(changes(ROOT, PREVIOUS, COMMIT, missing), ("unknown", "unknown"))

    def test_truncated_history_unknown(self):
        path = f"{ROOT}/actions/workflows/release.yml/runs?event=workflow_dispatch&branch=master&per_page=100"
        self.data[path]["total_count"] = 1000
        self.offer()
        self.assertIn("Pull requests since the last production release: unknown", self.writes[0][2])

    def test_paginated_history(self):
        path = f"{ROOT}/actions/workflows/release.yml/runs?event=workflow_dispatch&branch=master&per_page=100"
        items = [run(number, PREVIOUS, "workflow_dispatch") for number in range(101)]
        self.data[path] = {"total_count": 101, "workflow_runs": items[:100]}
        self.data[path + "&page=2"] = {"total_count": 101, "workflow_runs": items[100:]}
        self.assertEqual(workflow_runs(path, self.get), items)
        self.data[path + "&page=2"]["total_count"] = 102
        with self.assertRaises(MissingData):
            workflow_runs(path, self.get)

    def test_history_reads_only_the_necessary_jobs(self):
        path = f"{ROOT}/actions/workflows/approve-release.yml/runs?event=issue_comment&branch=master&per_page=100"
        # Runs 80 and 70 have no job data. A read of their jobs fails the test.
        self.data[path] = page("workflow_runs", [run(80, COMMIT, "issue_comment", "skipped"),
                                                 run(79, BETWEEN, "issue_comment", "skipped", attempt=2),
                                                 run(70, PREVIOUS, "issue_comment")])
        self.data[f"{ROOT}/actions/runs/79/jobs?filter=all&per_page=100"] = page(
            "jobs", [dict(deploy("release / deploy"), completed_at="2026-12-23T13:00:00Z")])
        self.assertEqual(last_production(ROOT, self.get), BETWEEN)

    def test_rollback_makes_last_production_unknown_until_release(self):
        path = f"{ROOT}/actions/workflows/rollback-production.yml/runs?event=workflow_dispatch&branch=master&per_page=100"
        self.data[path] = page("workflow_runs", [run(75, COMMIT, "workflow_dispatch")])
        self.data[f"{ROOT}/actions/runs/75/jobs?filter=all&per_page=100"] = page(
            "jobs", [dict(deploy("rollback"), completed_at="2026-12-23T12:30:00Z")])
        self.assertIsNone(last_production(ROOT, self.get))
        self.data[f"{ROOT}/actions/runs/72/jobs?filter=all&per_page=100"]["jobs"][0]["completed_at"] = "2026-12-23T13:00:00Z"
        self.assertEqual(last_production(ROOT, self.get), PREVIOUS)

    def rollback_job(self, conclusion, started=True):
        path = f"{ROOT}/actions/workflows/rollback-production.yml/runs?event=workflow_dispatch&branch=master&per_page=100"
        self.data[path] = page("workflow_runs", [run(75, COMMIT, "workflow_dispatch")])
        job = dict(deploy("rollback", conclusion), completed_at="2026-12-23T12:30:00Z")
        job["steps"] = [dict(job["steps"][0], name="Roll back on VPS", conclusion=conclusion if started else "skipped")]
        self.data[f"{ROOT}/actions/runs/75/jobs?filter=all&per_page=100"] = page("jobs", [job])

    def test_unconfirmed_rollback_makes_last_production_unknown(self):
        self.rollback_job("failure", started=False)
        self.assertEqual(last_production(ROOT, self.get), PREVIOUS)
        self.rollback_job("failure")
        self.assertIsNone(last_production(ROOT, self.get))
        self.data[f"{ROOT}/actions/runs/75/jobs?filter=all&per_page=100"]["jobs"][0].update(
            status="in_progress", conclusion=None, completed_at=None)
        self.assertIsNone(last_production(ROOT, self.get))

    def test_release_requested_before_a_rollback_is_refused(self):
        self.rollback_job("success")
        for repeat in (False, True):
            self.data[f"{ROOT}/actions/runs/74"] = {"created_at": "2026-12-23T12:29:00Z"}
            with self.assertRaisesRegex(Refusal, "A rollback started after"):
                guard_deploy(ROOT, COMMIT, 74, self.get, repeat=repeat)
            self.data[f"{ROOT}/actions/runs/74"] = {"created_at": "2026-12-23T12:31:00Z"}
            guard_deploy(ROOT, COMMIT, 74, self.get, repeat=repeat)

    def test_rollback_request(self):
        owner = {"WORKFLOW_REF": "refs/heads/master", "GITHUB_RUN_ATTEMPT": "1", "GITHUB_RUN_ID": "76",
                 "ACTOR": "AtanasRaev", "TRIGGERING_ACTOR": "emilbankov"}
        for change in ({"WORKFLOW_REF": "refs/heads/feature"}, {"GITHUB_RUN_ATTEMPT": "2"},
                       {"ACTOR": "other"}, {"TRIGGERING_ACTOR": "other"}):
            with self.subTest(change=change), self.assertRaisesRegex(Refusal, "Only release owners"):
                check(ROOT, {**owner, **change}, self.get)
        jobs = self.data[f"{ROOT}/actions/runs/72/jobs?filter=all&per_page=100"]["jobs"]
        # The release ended at 12:00. It is a problem only if it failed after the request.
        for conclusion, requested, refused in (("success", "11:59", False), ("failure", "11:59", True),
                                               ("cancelled", "11:59", True), ("failure", "12:01", False),
                                               ("skipped", "11:59", False)):
            with self.subTest(conclusion=conclusion, requested=requested):
                jobs[0] = deploy("deploy", conclusion)
                self.data[f"{ROOT}/actions/runs/76"] = {"created_at": f"2026-12-23T{requested}:00Z"}
                if refused:
                    with self.assertRaisesRegex(Refusal, "A release failed after"):
                        check(ROOT, owner, self.get)
                else:
                    check(ROOT, owner, self.get)

    def test_no_migrations(self):
        self.data[f"{ROOT}/compare/{PREVIOUS}...{COMMIT}?per_page=100"]["files"] = []
        self.offer()
        self.assertIn("prisma/migrations: no", self.writes[0][2])

    def test_deploy_lock_refuses_duplicate_or_overlapping_failed_deploy(self):
        path = f"{ROOT}/actions/workflows/approve-release.yml/runs?event=issue_comment&branch=master&per_page=100&head_sha={COMMIT}"
        self.data[path] = page("workflow_runs", [run(73, COMMIT, "issue_comment")])
        jobs = f"{ROOT}/actions/runs/73/jobs?filter=all&per_page=100"
        self.data[jobs] = page("jobs", [deploy("release / deploy")])
        self.data[f"{ROOT}/actions/runs/74"] = {"created_at": "2026-12-23T11:58:00Z"}
        with self.assertRaisesRegex(Refusal, "manual Release to production button"):
            guard_deploy(ROOT, COMMIT, 74, self.get)
        with self.assertRaisesRegex(Refusal, "while this release was pending"):
            guard_deploy(ROOT, COMMIT, 74, self.get, repeat=True)
        self.data[jobs] = page("jobs", [deploy("release / deploy", "failure")])
        with self.assertRaisesRegex(Refusal, "while this release was pending"):
            guard_deploy(ROOT, COMMIT, 74, self.get)
        self.data[f"{ROOT}/actions/runs/74"]["created_at"] = "2026-12-23T12:01:00Z"
        guard_deploy(ROOT, COMMIT, 74, self.get)
        # The manual button can repeat a finished release. The checkbox cannot.
        self.data[jobs] = page("jobs", [deploy("release / deploy")])
        guard_deploy(ROOT, COMMIT, 74, self.get, repeat=True)
        with self.assertRaisesRegex(Refusal, "manual Release to production button"):
            guard_deploy(ROOT, COMMIT, 74, self.get)


if __name__ == "__main__":
    unittest.main()
