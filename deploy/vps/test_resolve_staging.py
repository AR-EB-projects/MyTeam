"""Resolve staging versions in temporary Git repositories. No network requests."""
import base64
import copy
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

resolver = SimpleNamespace(**runpy.run_path(str(Path(__file__).parents[2] / "scripts/ci/resolve_staging.py")))
REPO = "owner/repo"
REF = "refs/heads/master"
MIGRATION = "prisma/migrations/old/migration.sql"


class ResolveTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.origin = self.root / "origin"
        self.origin.mkdir()
        self.git("init", "--initial-branch=master", "--template=")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.invalid")
        self.write(MIGRATION, "old SQL\n")
        self.write("shared.txt", "first\nsecond\nthird\nfourth\nfifth\n")
        self.base = self.commit()
        self.git("checkout", "-b", "pr")
        self.write("feature.txt", "feature\n")
        self.head = self.commit()
        self.master = self.base
        self.item = {"state": "open", "base": {"ref": "master"},
                     "head": {"sha": self.head, "repo": {"full_name": REPO}}}
        self.calls = []
        self.target = self.root / "resolve"

    def git(self, *args, directory=None):
        return subprocess.check_output(["git", *args], cwd=directory or self.origin,
                                       stderr=subprocess.PIPE).decode().strip()

    def write(self, name, content):
        path = self.origin / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-m", "Test change")
        return self.git("rev-parse", "HEAD")

    def update_head(self):
        self.head = self.commit()
        self.item["head"]["sha"] = self.head

    def api(self, path):
        self.calls.append(path)
        if path.endswith("/git/ref/heads/master"):
            return {"object": {"sha": self.master}}
        if path.endswith("/pulls/7"):
            return copy.deepcopy(self.item)
        self.fail(f"Unexpected API path: {path}")

    def resolve(self, pr="7", allow=False, ref=REF, target=None):
        return resolver.resolve(target or self.target, self.origin.as_uri(), "", REPO,
                                ref, pr, allow, self.api)

    def advance_master(self, name, content):
        self.git("checkout", "master")
        self.write(name, content)
        self.master = self.commit()
        self.git("checkout", "pr")

    def test_empty_pr_selects_master(self):
        self.assertEqual(self.resolve(pr=""), (self.master, self.master, "", "master"))
        self.assertEqual(self.calls, [f"repos/{REPO}/git/ref/heads/master"])
        self.assertFalse(self.target.exists())
        build = self.root / "build"
        resolver.rebuild(build, self.origin.as_uri(), "", self.master, "", self.master)
        self.assertEqual(self.git("rev-parse", "HEAD", directory=build), self.master)
        self.assertEqual(self.git("status", "--porcelain", directory=build), "")

    def test_clean_merge_of_new_master_and_pr_in_two_repositories(self):
        self.advance_master("prisma/migrations/on-master/migration.sql", "new master SQL\n")
        merge, base, head, title = self.resolve()
        self.assertEqual((base, head, title), (self.master, self.head, "PR #7 with master"))
        self.assertEqual(self.git("show", "-s", "--format=%P", merge, directory=self.target),
                         f"{base} {head}")
        self.assertEqual(self.git("show", f"{merge}:prisma/migrations/on-master/migration.sql",
                                  directory=self.target), "new master SQL")
        self.assertEqual(self.git("show", f"{merge}:feature.txt", directory=self.target), "feature")
        self.assertEqual(list(self.target.iterdir()), [self.target / ".git"])
        # Both remote branches can move after resolve. Build must use the recorded SHAs.
        self.write("another-feature.txt", "later\n")
        self.update_head()
        self.advance_master("another-master.txt", "later\n")
        build = self.root / "build"
        resolver.rebuild(build, self.origin.as_uri(), "", base, head, merge)
        self.assertEqual(self.git("rev-parse", "HEAD", directory=build), merge)
        self.assertEqual(self.git("status", "--porcelain", directory=build), "")
        self.assertFalse((build / "another-master.txt").exists())
        self.assertFalse((build / "another-feature.txt").exists())
        self.assertEqual(len(self.calls), 2)

    def test_branches_move_during_selection(self):
        master, head = self.master, self.head
        original = self.api

        def changed(path):
            result = original(path)
            if path.endswith("/git/ref/heads/master"):
                self.advance_master("later-master.txt", "later\n")
            if path.endswith("/pulls/7"):
                self.write("later-head.txt", "later\n")
                self.update_head()
            return result

        self.api = changed
        merge, base, selected_head, _ = self.resolve()
        self.assertEqual((base, selected_head), (master, head))
        self.assertEqual(self.git("show", "-s", "--format=%P", merge, directory=self.target),
                         f"{master} {head}")
        self.assertEqual(len(self.calls), 2)

    def test_fetch_does_not_store_credentials(self):
        original = subprocess.check_output
        headers = {}

        def record(command, **options):
            name = next(item for item in command if item in ("init", "fetch", "merge-tree", "commit-tree"))
            headers[name] = options["env"].get("GIT_CONFIG_VALUE_0")
            self.assertNotIn("test-token", " ".join(map(str, command)))
            return original(command, **options)

        with patch("subprocess.check_output", record):
            resolver.prepare(self.target, self.origin.as_uri(), "test-token", self.master, self.head)
        expected = base64.b64encode(b"x-access-token:test-token").decode()
        self.assertEqual(headers, {"init": None, "fetch": f"AUTHORIZATION: basic {expected}",
                                   "merge-tree": None, "commit-tree": None})
        config = (self.target / ".git/config").read_text()
        self.assertNotIn("extraheader", config)
        self.assertNotIn("credential", config)
        self.assertNotIn("test-token", config)

    def test_mismatch_refused_before_checkout(self):
        with self.assertRaisesRegex(resolver.Refusal, "does not match"):
            resolver.rebuild(self.target, self.origin.as_uri(), "", self.master, self.head, self.base)
        self.assertEqual(list(self.target.iterdir()), [self.target / ".git"])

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
                                      ("head", {"repo": None}, "Fork")):
            with self.subTest(field=field, value=value):
                self.item = copy.deepcopy(original)
                self.item[field] = value
                with self.assertRaisesRegex(resolver.Refusal, message):
                    self.resolve()
        self.assertFalse(self.target.exists())

    def test_unknown_pr_has_clear_message(self):
        with patch("subprocess.check_output", side_effect=subprocess.CalledProcessError(1, "gh")):
            with self.assertRaisesRegex(resolver.Refusal, "Check the pull request number"):
                resolver.api("repos/owner/repo/pulls/999")

    def test_conflict(self):
        self.write("shared.txt", "PR\n")
        self.update_head()
        self.advance_master("shared.txt", "master\n")
        with self.assertRaisesRegex(resolver.Refusal, "merge conflicts"):
            self.resolve()
        self.assertEqual(list(self.target.iterdir()), [self.target / ".git"])

    def test_existing_migrations_refused_even_with_opt_in(self):
        original_head = self.head
        for change in ("modify", "delete", "rename", "move-out"):
            with self.subTest(change=change):
                self.git("reset", "--hard", original_head)
                path = self.origin / MIGRATION
                if change == "modify":
                    self.write(MIGRATION, "changed SQL\n")
                elif change == "delete":
                    path.unlink()
                elif change == "rename":
                    path.rename(path.with_name("new name\n.sql"))
                else:
                    path.rename(self.origin / "elsewhere.sql")
                self.update_head()
                with self.assertRaisesRegex(resolver.Refusal, "existing migration"):
                    self.resolve(allow=True, target=self.root / change)

    def test_new_migration_opt_in_and_special_file_names(self):
        self.write("docs with spaces\nand newline.md", "text\n")
        self.update_head()
        self.resolve(target=self.root / "ordinary")
        ordinary = self.head
        for name in ("new\nline", "new space"):
            with self.subTest(name=name):
                self.write(f"prisma/migrations/{name}/migration.sql", "new SQL\n")
                self.update_head()
                with self.assertRaisesRegex(resolver.Refusal, "unsupported character"):
                    self.resolve(allow=True, target=self.root / name.replace("\n", "-"))
                self.git("reset", "--hard", ordinary)
        self.write("prisma/migrations/new/migration.sql", "new SQL\n")
        self.update_head()
        with self.assertRaisesRegex(resolver.Refusal, "step 13"):
            self.resolve()
        self.resolve(allow=True, target=self.root / "allowed")

    def test_file_moved_into_migrations_needs_opt_in(self):
        self.advance_master("draft.sql", "draft SQL\n" * 20)
        self.git("merge", "--no-edit", "master")
        target = self.origin / "prisma/migrations/moved/migration.sql"
        target.parent.mkdir(parents=True)
        (self.origin / "draft.sql").rename(target)
        self.update_head()
        with self.assertRaisesRegex(resolver.Refusal, "step 13"):
            self.resolve()
        self.resolve(allow=True, target=self.root / "allowed")

    def test_migration_added_to_master_after_pr_started_is_protected(self):
        name = "prisma/migrations/new/migration.sql"
        self.advance_master(name, "new master SQL\n")
        self.write(name, "PR SQL\n")
        self.update_head()
        with self.assertRaisesRegex(resolver.Refusal, "merge conflicts"):
            self.resolve(allow=True)

    def test_merge_and_checkout_ignore_custom_git_drivers(self):
        self.write(".gitattributes", "shared.txt merge=evil filter=evil diff=evil\n")
        self.write("shared.txt", "PR\nsecond\nthird\nfourth\nfifth\n")
        self.update_head()
        self.advance_master("shared.txt", "first\nsecond\nthird\nfourth\nmaster\n")
        marker = self.root / "driver-ran"
        config = self.root / "gitconfig"
        config.write_text(f"[merge \"evil\"]\n driver = touch {marker}\n"
                          f"[filter \"evil\"]\n smudge = touch {marker}\n clean = touch {marker}\n")
        with patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": str(config)}):
            merge, base, head, _ = self.resolve()
            build = self.root / "build"
            resolver.rebuild(build, self.origin.as_uri(), "", base, head, merge)
        self.assertFalse(marker.exists())
        self.assertEqual((build / "shared.txt").read_text(), "PR\nsecond\nthird\nfourth\nmaster\n")


if __name__ == "__main__":
    unittest.main()
