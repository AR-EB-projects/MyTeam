"""Check production release verification with fake GitHub and staging data."""
import copy
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parents[2] / "scripts/ci"))
import verify_release as verifier
REPO = "owner/repo"
COMMIT = "a" * 40
RELEASE = "20261223-1234-" + COMMIT[:12]
OTHER = "20261223-1234-" + "b" * 12


class VerifyTests(unittest.TestCase):
    def setUp(self):
        self.master = [COMMIT, COMMIT]
        self.run = {"id": 71, "run_number": 3, "run_attempt": 2, "head_sha": COMMIT,
                    "head_branch": "master", "event": "push", "status": "completed", "conclusion": "success"}
        self.runs = [self.run]
        self.jobs = [{"name": name, "status": "completed", "conclusion": "success"}
                     for name in verifier.REQUIRED_JOBS]
        self.status = [RELEASE, "no", "yes"]
        self.calls = []

    def api(self, path):
        self.calls.append(path)
        root = f"repos/{REPO}"
        if path == f"{root}/git/ref/heads/master":
            return {"object": {"sha": self.master.pop(0)}}
        if path == f"{root}/actions/workflows/ci.yml/runs?event=push&branch=master&head_sha={COMMIT}&per_page=100":
            return {"workflow_runs": copy.deepcopy(self.runs)}
        if path == f"{root}/actions/runs/71/attempts/2/jobs?per_page=100":
            return {"jobs": copy.deepcopy(self.jobs)}
        self.fail(f"Unexpected API path: {path}")

    def staging(self):
        self.calls.append("staging status")
        return self.status

    def verify(self, **changes):
        args = dict(repository=REPO, ref="refs/heads/master", actor="AtanasRaev",
                    triggering_actor="EMILBANKOV", release=RELEASE, workflow_commit=COMMIT, get=self.api, status=self.staging)
        return verifier.verify(**dict(args, **changes))

    def test_success_and_case_insensitive_owners(self):
        self.assertEqual(self.verify(), COMMIT)
        self.assertEqual(len(self.calls), 5)
        self.assertEqual(self.calls[1], "staging status")
        self.assertEqual(self.calls[-1], self.calls[0])

    def test_wrong_ref_person_or_format(self):
        for changes, message in (({"ref": "refs/heads/feature"}, "from master"),
                                 ({"actor": "other"}, "owners"),
                                 ({"triggering_actor": "other"}, "owners"),
                                 ({"release": "bad"}, "format"),
                                 ({"release": RELEASE + " extra"}, "format")):
            with self.subTest(changes=changes), self.assertRaisesRegex(verifier.Refusal, message):
                self.verify(**changes)
        self.assertEqual(self.calls, [])

    def test_release_spaces(self):
        self.assertEqual(self.verify(release=" " + RELEASE + " "), COMMIT)

    def test_old_workflow_commit(self):
        with self.assertRaisesRegex(verifier.Refusal, "Workflow commit"):
            self.verify(workflow_commit="b" * 40)
        self.assertEqual(len(self.calls), 1)

    def test_id_must_match_master(self):
        with self.assertRaisesRegex(verifier.Refusal, "does not match current master"):
            self.verify(release=OTHER)
        self.assertEqual(len(self.calls), 1)

    def test_staging_pr_maintenance_and_inactive(self):
        for status, message in (([OTHER, "no", "yes"], "different release"),
                                ([RELEASE, "yes", "yes"], "maintenance"),
                                ([RELEASE, "no", "no"], "inactive")):
            with self.subTest(status=status), self.assertRaisesRegex(verifier.Refusal, message):
                self.master = [COMMIT]
                self.status = status
                self.verify()

    def test_master_moved(self):
        self.master[1] = "b" * 40
        with self.assertRaisesRegex(verifier.Refusal, "Master changed"):
            self.verify()

    def test_no_exact_push_run(self):
        for changes in ([], [dict(self.run, head_sha="b" * 40)],
                        [dict(self.run, event="pull_request")], [dict(self.run, head_branch="feature")]):
            with self.subTest(runs=changes), self.assertRaisesRegex(verifier.Refusal, "No CI push run"):
                self.master = [COMMIT]
                self.runs = changes
                self.verify()

    def test_latest_run_must_finish_successfully(self):
        for state, conclusion in (("queued", None), ("in_progress", None), ("completed", "failure"),
                                  ("completed", "cancelled")):
            with self.subTest(state=state, conclusion=conclusion):
                self.master = [COMMIT]
                self.runs = [self.run, dict(self.run, run_number=4, status=state, conclusion=conclusion)]
                with self.assertRaisesRegex(verifier.Refusal, state if conclusion is None else conclusion):
                    self.verify()

    def test_all_required_jobs_must_pass_on_current_attempt(self):
        original = copy.deepcopy(self.jobs)
        for name in verifier.REQUIRED_JOBS:
            for state, conclusion in (("in_progress", None), ("completed", "failure"),
                                      ("completed", "cancelled"), ("completed", "skipped")):
                with self.subTest(name=name, state=state, conclusion=conclusion):
                    self.master = [COMMIT]
                    self.jobs = [dict(job, status=state, conclusion=conclusion) if job["name"] == name else job
                                 for job in original]
                    with self.assertRaisesRegex(verifier.Refusal, f"CI job {name}"):
                        self.verify()
            self.master = [COMMIT]
            self.jobs = [job for job in original if job["name"] != name]
            with self.assertRaisesRegex(verifier.Refusal, f"CI job {name} is missing"):
                self.verify()


if __name__ == "__main__":
    unittest.main()
