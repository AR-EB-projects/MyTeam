from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone
import io
import json
import os
from pathlib import Path
import tarfile
from unittest.mock import patch

from test_b2 import FakeB2, SECRET, TOKEN
from test_check_copies import record
from test_setup_storage import load

restore = load("restore-test")

PODMAN = r"""#!/bin/sh
echo "$@" >> "$TRACE"
case "$1" in
    image) test "$FAIL" != image ;;
    run)
        test "$FAIL" != collision || exit 125
        echo "$*" > "$ACTIVE"
        ;;
    rm)
        if test -f "$ACTIVE"; then
            grep -q "${5#label=}" "$ACTIVE" || exit 1
            rm "$ACTIVE"
        fi
        ;;
    exec)
        case "$*" in
            *pg_restore*)
                if test "$FAIL" = interrupt; then kill -INT "$PPID"; fi
                test "$FAIL" != restore ;;
            *quote_ident*) echo visits ;;
            *pg_tables*) echo 1 ;;
            *"finished_at IS NULL"*) test "$FAIL" = migration && echo 1 || echo 0 ;;
            *count*) test "$FAIL" = empty && echo 0 || echo 1 ;;
            *cat*) cat > /dev/null ;;
        esac ;;
esac
"""

AGE = """#!/bin/sh
if test "$2" = -i; then
    grep -q '^AGE-SECRET-KEY-1' "$3" || exit 1
    cat "$4"
else
    echo prompt >> "$TRACE"
    echo '# comment'
    echo 'AGE-SECRET-KEY-1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
fi
"""


class RestoreTests(FakeB2):
    def setUp(self):
        super().setUp()
        self.trace = self.root / "trace"
        self.active = self.root / "active"
        self.temp = self.root / "tmp"
        self.temp.mkdir(mode=0o700)
        for name, body in (("podman", PODMAN), ("age", AGE)):
            path = self.root / name
            path.write_text(body)
            path.chmod(0o700)
        self.env = {"PATH": str(self.root) + ":" + os.environ["PATH"], "TRACE": str(self.trace),
                    "ACTIVE": str(self.active), "FAIL": "", "XDG_RUNTIME_DIR": str(self.temp)}
        config = {"key_id": "id", "key": SECRET, "buckets": {"hourly": "one", "daily": "two"},
                  "settings_paths": ["/settings"]}
        for name, data in (("reader.json", json.dumps(config)), ("identity.age", "encrypted")):
            path = self.root / name
            path.write_text(data)
            path.chmod(0o600)
        self.server.allowed = {"capabilities": ["readFiles", "listFiles"], "namePrefix": None,
                               "buckets": [{"id": "one"}, {"id": "two"}]}
        now = datetime.now(timezone.utc)
        self.server.files = {"one": [record("myteam", now), record("checkin", now)],
                             "two": [record("settings", now)]}
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w") as tar:
            tar.addfile(tarfile.TarInfo("settings"))
        self.server.contents = {"settings": archive.getvalue()}

    def run_test(self, expected, args=(), fail=""):
        self.trace.unlink(missing_ok=True)
        log = io.StringIO()
        with patch.dict(os.environ, {**self.env, "FAIL": fail}), \
                patch.object(restore, "runtime", return_value=self.temp), \
                redirect_stdout(log), redirect_stderr(log):
            result = restore.run(list(args), self.root, self.client)
        self.assertEqual(result, expected, log.getvalue())
        self.assertFalse(self.active.exists())
        self.assertFalse(any(self.temp.iterdir()))
        for secret in (SECRET, TOKEN, self.server.base, "AGE-SECRET"):
            self.assertNotIn(secret, log.getvalue())
        if not args:
            text = (self.root / "restore-tests.log").read_text().splitlines()[-1]
            self.assertTrue(text.endswith("FAILED" if expected else "PASSED"))
            self.assertEqual("PASSED" in log.getvalue(), not expected)
        return log.getvalue()

    def test_success_and_failure_cleanup(self):
        self.run_test(0)
        trace = self.trace.read_text()
        self.assertEqual(trace.count("prompt"), 1)
        self.assertEqual(trace.count("--network none"), 2)
        self.assertEqual(trace.count("pg_restore --exit-on-error --no-owner --no-privileges"), 2)
        for failure in ("restore", "interrupt", "collision", "migration", "empty"):
            with self.subTest(failure=failure):
                self.run_test(1, fail=failure)
                self.assertIn("rm --force --volumes --filter label=myteam.restore=", self.trace.read_text())

    def test_missing_image(self):
        log = self.run_test(1, fail="image")
        self.assertIn("podman pull docker.io/library/postgres:18", log)
        self.assertNotIn("prompt", self.trace.read_text())

    def test_missing_checkin_and_settings(self):
        self.server.files["one"].pop()
        self.assertIn("Missing copy", self.run_test(1))
        self.server.files["one"].append(record("checkin", datetime.now(timezone.utc)))
        self.server.contents["settings"] = b"bad"
        self.run_test(1)
        self.server.files["two"] = self.server.files["one"]
        self.run_test(1, ["--daily"])

    def test_versions_and_fetch(self):
        current = self.server.files["one"][0]
        self.server.files["one"] = [{**current, "action": "hide", "fileId": "hide"},
                                    {**current, "fileId": "old", "old": True}]
        self.server.page_versions = True
        self.assertNotIn("old", self.run_test(0, ["list"]))
        self.assertIn("hide hide", self.run_test(0, ["list", "--all-versions"]))
        self.assertFalse(self.trace.exists())
        self.run_test(0, ["fetch", "old", str(self.root)])
        self.assertIn("fileId=old", self.server.requests[-1][0])
        target = self.root / Path(current["fileName"]).name.removesuffix(".age")
        self.assertEqual(target.read_bytes(), self.server.data)
        self.run_test(1, ["fetch", "old", str(self.root)])
        target.unlink()
        self.run_test(1, ["fetch", current["fileName"], str(self.root)])
        self.server.files["one"] = [current]
        self.run_test(0, ["fetch", current["fileName"], str(self.root)])
        self.run_test(1, ["fetch", "hide", str(self.root)])

    def test_tmpfs_required(self):
        with patch.dict(os.environ, self.env), patch.object(restore, "command", return_value=b"ext4\n"):
            with self.assertRaisesRegex(restore.Error, "tmpfs"):
                restore.runtime()
