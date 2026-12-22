"""Resolve rules with a fake GitHub API. No network requests."""
import copy
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest

resolver = SimpleNamespace(**runpy.run_path(str(Path(__file__).parents[2] / "scripts/ci/resolve_staging.py")))
MASTER, HEAD, MERGE, OLD = (letter * 40 for letter in "abcd")
REPO = "owner/repo"
REF = "refs/heads/master"


class ResolveTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.sleeps = []
        self.master = MASTER
        self.item = {"state": "open", "base": {"ref": "master"},
                     "head": {"sha": HEAD, "repo": {"full_name": REPO}},
                     "mergeable": True, "merge_commit_sha": MERGE, "changed_files": 1}
        self.parents = [MASTER, HEAD]
        self.files = [{"filename": "docs/ci.md", "status": "modified"}]

    def api(self, path):
        self.calls.append(path)
        if path.endswith("/git/ref/heads/master"):
            return {"object": {"sha": self.master}}
        if path.endswith("/pulls/7"):
            return copy.deepcopy(self.item)
        if path.endswith("/git/commits/" + MERGE):
            return {"parents": [{"sha": parent} for parent in self.parents]}
        if "/files?per_page=100&page=" in path:
            page = int(path.rsplit("=", 1)[1])
            return self.files[(page - 1) * 100:page * 100]
        self.fail(f"Unexpected API path: {path}")

    def resolve(self, pr="7", allow=False, ref=REF, sleep=None):
        return resolver.resolve(REPO, ref, pr, allow, self.api, sleep or self.sleeps.append)

    def test_master_and_pr(self):
        self.assertEqual(self.resolve(pr=""), (MASTER, "master"))
        self.assertEqual(self.calls, [f"repos/{REPO}/git/ref/heads/master"])
        self.assertEqual(self.resolve(), (MERGE, "PR #7 with master"))

    def test_ref_and_number(self):
        with self.assertRaisesRegex(resolver.Refusal, "from master"):
            self.resolve(ref="refs/heads/feature")
        for value in ("0", "-1", "7x", " 7", "7\n", "7/8"):
            with self.subTest(value=value), self.assertRaisesRegex(resolver.Refusal, "digits only"):
                self.resolve(pr=value)
        self.assertEqual(self.calls, [])

    def test_pr_state_base_and_fork(self):
        original = copy.deepcopy(self.item)
        for field, value, message in (("state", "closed", "must be open"),
                                      ("base", {"ref": "other"}, "target master"),
                                      ("head", {"repo": {"full_name": "other/repo"}}, "Fork"),
                                      ("head", {"repo": None}, "Fork"),
                                      ("mergeable", False, "merge conflicts")):
            with self.subTest(field=field, value=value):
                self.item = copy.deepcopy(original)
                self.item[field] = value
                with self.assertRaisesRegex(resolver.Refusal, message):
                    self.resolve()

    def test_current_merge_parents(self):
        for parents in ([OLD, HEAD], [MASTER, OLD], [HEAD, MASTER], [MASTER, HEAD, OLD], [MASTER]):
            with self.subTest(parents=parents):
                self.parents = parents
                self.sleeps.clear()
                with self.assertRaisesRegex(resolver.Refusal, "no current test merge"):
                    self.resolve()
                self.assertEqual(len(self.sleeps), 9)
        self.parents = [OLD, HEAD]
        self.assertEqual(self.resolve(sleep=lambda _: setattr(self, "parents", [MASTER, HEAD])),
                         (MERGE, "PR #7 with master"))

    def test_wait_for_merge(self):
        self.item["mergeable"] = None
        self.assertEqual(self.resolve(sleep=lambda _: self.item.update(mergeable=True)),
                         (MERGE, "PR #7 with master"))

    def test_file_list_pages_and_database_opt_in(self):
        self.files = [{"filename": f"docs/file-{index}.md", "status": "modified"} for index in range(100)]
        self.files.append({"filename": "prisma/migrations/new/migration.sql", "status": "added"})
        self.item["changed_files"] = len(self.files)
        with self.assertRaisesRegex(resolver.Refusal, "step 13"):
            self.resolve()
        self.assertTrue(any("page=2" in call for call in self.calls))
        self.assertEqual(self.resolve(allow=True)[0], MERGE)

    def test_existing_migrations_refused_even_with_opt_in(self):
        for status in ("modified", "removed", "renamed", "copied"):
            with self.subTest(status=status):
                self.files = [{"filename": "prisma/migrations/old/migration.sql", "status": status}]
                with self.assertRaisesRegex(resolver.Refusal, "existing migration"):
                    self.resolve(allow=True)
        self.files = [{"filename": "elsewhere", "previous_filename": "prisma/migrations/old/migration.sql", "status": "renamed"}]
        with self.assertRaisesRegex(resolver.Refusal, "existing migration"):
            self.resolve(allow=True)

    def test_limit_and_incomplete_list(self):
        self.item["changed_files"] = 3000
        with self.assertRaisesRegex(resolver.Refusal, "too many files"):
            self.resolve()
        self.item["changed_files"] = 2
        with self.assertRaisesRegex(resolver.Refusal, "no current test merge"):
            self.resolve()

    def test_pr_head_changes_during_file_list(self):
        original = self.api

        def changed(path):
            result = original(path)
            if "/files?" in path:
                self.item["head"]["sha"] = OLD
            return result

        self.api = changed
        with self.assertRaisesRegex(resolver.Refusal, "no current test merge"):
            self.resolve()


if __name__ == "__main__":
    unittest.main()
