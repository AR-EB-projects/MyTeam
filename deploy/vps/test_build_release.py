"""Check the source archive against real local Git trees without running a build."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("build-release").read_text()
CHECK = SCRIPT[SCRIPT.index('git ls-tree -r'):SCRIPT.index('tar -xf "$work/source.tar"')]


class ArchiveTests(unittest.TestCase):
    def test_archive_attributes(self):
        for attribute, expected in (("", None), ("file export-ignore\n", "file list differs"),
                                    ("file export-subst\n", "export-subst is not permitted")):
            with self.subTest(attribute=attribute), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                repo = root / "repo"
                repo.mkdir()
                work = root / "work"
                work.mkdir()
                env = {"PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
                       "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.invalid",
                       "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.invalid"}
                def git(*args):
                    return subprocess.check_output(["git", *args], cwd=repo, env=env, text=True, stderr=subprocess.PIPE).strip()
                git("init", "-q")
                (repo / "file").write_text("$Format:%H$\n")
                (repo / ".gitattributes").write_text(attribute)
                git("add", ".")
                git("commit", "-qm", "Synthetic test")
                result = subprocess.run(["bash", "-ec", CHECK], cwd=repo,
                                        env=dict(env, commit=git("rev-parse", "HEAD"), work=str(work)),
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, expected is None, result.stderr)
                if expected:
                    self.assertIn(expected, result.stderr)


if __name__ == "__main__":
    unittest.main()
