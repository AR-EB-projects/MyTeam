from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone, timedelta
import fcntl
import shutil
import resource
import runpy
import signal
import sys
import subprocess
import time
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
        test "$FAIL" != cleanup || exit 1
        if test -f "$ACTIVE"; then
            if test "$FAIL" = signals; then kill -HUP "$PPID"; fi
            grep -q "${5#label=}" "$ACTIVE" || exit 0
            rm "$ACTIVE"
        fi
        ;;
    exec)
        case "$*" in
            *pg_isready*) test "$FAIL" != start ;;
            *"SHOW server_encoding"*)
                if test "$FAIL" != encoding && grep -q 'initdb .* -E UTF8' "$ACTIVE"; then
                    echo UTF8
                else
                    echo SQL_ASCII
                fi ;;
            *pg_restore*)
                if test "$FAIL" = signals; then
                    touch "$READY"
                    exec sleep 10
                fi
                if test "$FAIL" = interrupt; then kill -INT "$PPID"; fi
                test "$FAIL" != restore ;;
            *quote_ident*)
                test "$FAIL" != check || exit 1
                echo '{"_prisma_migrations":"_prisma_migrations","clubs":"clubs","User":"\"User\"","Player":"\"Player\"","TrainingSession":"\"TrainingSession\"","Card":"\"Card\"","PaymentLog":"\"PaymentLog\"","select":"\"select\""}' ;;
            *migration_name*) echo '["first"]' ;;
            *"finished_at IS NULL"*) test "$FAIL" = migration && echo 1 || echo 0 ;;
            *count*) test "$FAIL" = empty && echo 0 || echo 1 ;;
            *cat*) test "$FAIL" != copy && cat > /dev/null ;;
        esac ;;
esac
"""

GIT = """#!/bin/sh
case "$3" in
    log) echo abc ;;
    show) cat <<EOF
model Club {
  @@map("clubs")
}
model User {
}
model Player {
}
model TrainingSession {
}
model Card {
}
model PaymentLog {
}
EOF
esac
"""

GH = """#!/bin/sh
echo "$PWD" >> "$TRACE"
echo "$@" >> "$TRACE"
test "$FAIL" != gh || exit 1
echo '[{"createdAt":"'"$(date -u -d '1 minute ago' +%FT%TZ)"'"}]'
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
        (self.root / "prisma/migrations/first").mkdir(parents=True)
        (self.root / "prisma/migrations/second").mkdir()
        for name, body in (("podman", PODMAN), ("age", AGE), ("gh", GH), ("git", GIT)):
            path = self.root / name
            path.write_text(body)
            path.chmod(0o700)
        self.env = {"PATH": str(self.root) + ":" + os.environ["PATH"], "TRACE": str(self.trace),
                    "ACTIVE": str(self.active), "READY": str(self.root / "ready"), "FAIL": "", "XDG_RUNTIME_DIR": str(self.temp)}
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
            member = tarfile.TarInfo("settings")
            member.size = 1
            tar.addfile(member, io.BytesIO(b"x"))
        self.server.contents = {"settings": archive.getvalue()}

    def run_test(self, expected, args=(), fail=""):
        self.trace.unlink(missing_ok=True)
        log = io.StringIO()
        with patch.dict(os.environ, {**self.env, "FAIL": fail}), \
                patch.object(restore, "HOME", self.root), patch.object(restore, "ROOT", self.root), \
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

    def test_cli_disables_core_dumps(self):
        with patch.object(resource, "setrlimit") as limit, patch.object(sys, "argv", ["restore-test", "--help"]), \
                redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
            runpy.run_path(restore.__file__, run_name="__main__")
        limit.assert_called_once_with(resource.RLIMIT_CORE, (0, 0))

    def test_success_and_failure_cleanup(self):
        self.run_test(0)
        trace = self.trace.read_text()
        self.assertEqual(trace.count("prompt"), 1)
        self.assertEqual(trace.count("--network none"), 2)
        self.assertEqual(trace.count("--ulimit core=0:0"), 2)
        self.assertEqual(trace.count("--log-driver=none"), 2)
        self.assertEqual(trace.count("timeout --kill-after=15s 30m postgres"), 2)
        self.assertEqual(trace.count(">/dev/null 2>&1"), 2)
        self.assertEqual(trace.count("SHOW server_encoding"), 2)
        self.assertEqual(trace.count("pg_restore --exit-on-error --no-owner --no-privileges"), 2)
        for failure in ("restore", "interrupt", "collision", "migration", "empty"):
            with self.subTest(failure=failure):
                self.run_test(1, fail=failure)
                self.assertIn("rm --force --volumes --filter label=myteam.restore.run=", self.trace.read_text())

    def test_wrong_encoding_stops_before_copy(self):
        log = self.run_test(1, fail="encoding")
        self.assertIn("PostgreSQL start failed: myteam. Expected UTF8.", log)
        trace = self.trace.read_text()
        self.assertIn("SHOW server_encoding", trace)
        self.assertNotIn("cat > /tmp/backup.dump", trace)
        self.assertNotIn("pg_restore", trace)

    def test_database_errors_name_the_database(self):
        path = self.root / "dump"
        path.write_bytes(b"private data")
        failures = {"collision": "Container start failed", "start": "PostgreSQL start failed",
                    "copy": "Copy failed", "restore": "Restore failed", "check": "Database check failed"}
        with patch.dict(os.environ, self.env):
            for kind in ("myteam", "checkin"):
                for failure, message in failures.items():
                    with self.subTest(kind=kind, failure=failure):
                        os.environ["FAIL"] = failure
                        with self.assertRaises(restore.Error) as error:
                            restore.restore(path, kind, restore.IMAGE, "myteam.restore.run=" + "a" * 48)
                        self.assertEqual(str(error.exception), f"{message}: {kind}")
                        self.assertFalse(self.active.exists())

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
        target = self.root / current["fileName"].replace("/", "_").removesuffix(".age")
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

    def test_alarm_and_first_run(self):
        self.assertIn("Cannot check the alarm", self.run_test(1, fail="gh"))
        self.run_test(0, ["--without-alarm"], fail="gh")
        self.assertNotIn("backup-check.yml", self.trace.read_text())
        self.run_test(0)
        self.assertIn(str(self.root) + "\nrun list --workflow backup-check.yml --event schedule --status success --limit 1",
                      self.trace.read_text())
        now = datetime.now(timezone.utc)
        with patch.object(restore, "command") as command:
            for seconds in (26 * 3600, 26 * 3600 + 1, -1):
                command.return_value = json.dumps([{"createdAt": (now - timedelta(seconds=seconds)).isoformat()}])
                if seconds == 26 * 3600:
                    restore.alarm(now)
                else:
                    with self.assertRaisesRegex(restore.Error, "26 hours"):
                        restore.alarm(now)
            command.return_value = b"[]"
            with self.assertRaisesRegex(restore.Error, "Cannot check"):
                restore.alarm(now)

    def test_settings_types(self):
        path = self.root / "settings.tar"
        with tarfile.open(path, "w") as tar:
            for name, kind in (("folder", tarfile.DIRTYPE), ("empty", tarfile.DIRTYPE),
                               ("link", tarfile.SYMTYPE), ("zero", tarfile.REGTYPE),
                               ("folder/nested/data", tarfile.REGTYPE)):
                member = tarfile.TarInfo(name)
                member.type = kind
                tar.addfile(member)
        restore.settings(path, ["/folder"])
        for name in ("empty", "link", "zero", "missing"):
            with self.assertRaisesRegex(restore.Error, name):
                restore.settings(path, ["/" + name])

    def test_migrations_and_names(self):
        with patch.object(restore, "ROOT", self.root), patch.dict(os.environ, self.env):
            self.assertEqual(restore.tables(["first"])["Club"], "clubs")
            with self.assertRaisesRegex(restore.Error, "Missing .*first"):
                restore.tables(["second"])
            with self.assertRaisesRegex(restore.Error, "newest master"):
                restore.tables(["third"])
            schema = GIT.replace("model User", "model Extra {\n}\nmodel User")
            (self.root / "git").write_text(schema)
            try:
                with self.assertRaisesRegex(restore.Error, "Missing tables .*Extra"):
                    restore.inspect_database("test", "myteam")
            finally:
                (self.root / "git").write_text(GIT)
        self.run_test(0)
        self.assertIn('FROM public."select"', self.trace.read_text())
        self.assertIn('FROM public."User"', self.trace.read_text())

    def test_historical_schema(self):
        folders = sorted(p.name for p in (restore.ROOT / "prisma/migrations").iterdir() if p.is_dir())
        models = restore.tables(folders)
        self.assertEqual(models["Club"], "clubs")
        self.assertGreater(len(models), 6)

    def test_list_unknown_and_fetch_collision(self):
        current, other = self.server.files["one"]
        self.server.files["two"].append({**current, "fileId": "daily"})
        for items in self.server.files.values():
            items.extend([{**other, "fileName": "start", "fileId": "pending", "action": "start"},
                          {**other, "fileName": "myteam/unknown", "fileId": "unknown"}])
        log = self.run_test(0, ["list", "--all-versions"])
        self.assertEqual(log.count("Warning:"), 1)
        self.assertIn("daily settings/", log)
        self.assertIn("hourly checkin/", log)
        self.assertNotIn("myteam/unknown", log)
        self.run_test(0)
        self.assertIn("Use the file ID", self.run_test(1, ["fetch", current["fileName"], str(self.root)]))
        for item in (current, other, self.server.files["two"][0]):
            self.run_test(0, ["fetch", item["fileId"], str(self.root)])
            self.assertTrue((self.root / item["fileName"].replace("/", "_").removesuffix(".age")).is_file())

    def test_space_and_lifetime(self):
        with patch("b2.shutil.disk_usage") as disk:
            disk.return_value.free = 1024**3 + 299
            self.assertIn("Insufficient temporary space", self.run_test(1))
            self.run_test(1, ["fetch", "myteam", str(self.root)])
        original = restore.download
        paths = []

        def download(*args):
            self.assertFalse(any(path.exists() for path in paths))
            paths.append(original(*args))
            return paths[-1]

        with patch.object(restore, "download", download):
            self.run_test(0)
        self.assertEqual(len(paths), 3)
        self.assertFalse(any(path.exists() for path in paths))

    def test_partial_list_and_fetch(self):
        item = self.server.files["two"][0]
        partial = {**item, "fileId": "partial", "fileName": item["fileName"].replace("settings/", "settings-partial/")}
        self.server.files["two"].append(partial)
        self.assertIn("partial INCOMPLETE", self.run_test(0, ["list"]))
        self.run_test(0)
        output = self.root / partial["fileName"].replace("/", "_").removesuffix(".age")
        for value in (partial["fileName"], partial["fileId"]):
            self.assertIn("Warning: INCOMPLETE", self.run_test(0, ["fetch", value, str(self.root)]))
            self.assertEqual(output.read_bytes(), self.server.data)
            output.unlink()
        self.server.files["two"].remove(item)
        self.assertIn("Missing copy", self.run_test(1))

    def test_lock_and_crash(self):
        notes = self.temp / "myteam-restore-notes"
        notes.mkdir()
        foreign = self.temp / "other"
        foreign.mkdir()
        self.active.write_text("foreign")
        with (self.root / "restore.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with patch.dict(os.environ, self.env), patch.object(restore, "HOME", self.root):
                self.assertEqual(restore.run([], self.root, self.client), 1)
            self.assertTrue(notes.exists())
            self.assertTrue(self.active.exists())
        token = "a" * 48
        old = self.temp / ("myteam-restore-" + token)
        old.mkdir()
        (old / "copy").touch()
        label = "myteam.restore.run=" + token
        record_path = self.root / "restore-run.json"
        restore.save(record_path, {"folder": str(old), "label": label})
        with patch.dict(os.environ, self.env), patch.object(restore, "HOME", self.root), \
                patch.object(restore, "runtime", return_value=self.temp), patch.object(restore, "ROOT", self.root):
            restore.reconcile(record_path, self.temp)
            self.assertTrue(self.active.exists())
            self.active.write_text(label)
            restore.save(record_path, {"folder": str(old), "label": label})
            self.assertEqual(restore.run([], self.root, self.client), 0)
        self.assertFalse(old.exists())
        self.assertFalse(self.active.exists())
        self.assertTrue(notes.exists())
        self.assertTrue(foreign.exists())

    def test_invalid_record(self):
        token = "a" * 48
        label = "myteam.restore.run=" + token
        path = self.root / "restore-run.json"
        notes = self.temp / "myteam-restore-notes"
        notes.mkdir()
        other = self.root / ("myteam-restore-" + token)
        other.mkdir()
        missing = self.temp / ("myteam-restore-" + token)
        for folder, tag in ((notes, label), (other, label), (missing, "myteam.restore=monthly"),
                            (self.temp / token, label),
                            (missing, "myteam.restore.run=" + "b" * 48),
                            (self.temp / ("myteam-restore-" + token[:-1]), label[:-1])):
            restore.save(path, {"folder": str(folder), "label": tag})
            with self.assertRaisesRegex(restore.Error, "Invalid restore record"):
                restore.reconcile(path, self.temp)
            self.assertTrue(path.exists())
        self.assertTrue(notes.exists())
        self.assertTrue(other.exists())
        self.assertFalse(self.trace.exists())

    def check_recovery(self, message, fail=""):
        path = self.root / "restore-run.json"
        before = path.read_bytes()
        self.assertIn(message, self.run_test(1, fail=fail))
        self.assertFalse(self.server.requests)
        listing = self.run_test(0, ["list"], fail=fail)
        self.assertIn("Warning: " + message, listing)
        self.assertIn("myteam", listing)
        output = self.run_test(0, ["fetch", "myteam", str(self.root)], fail=fail)
        self.assertIn("Warning: " + message, output)
        name = self.server.files["one"][0]["fileName"].replace("/", "_").removesuffix(".age")
        self.assertEqual((self.root / name).read_bytes(), self.server.data)
        self.assertEqual(path.read_bytes(), before)

    def test_damaged_record(self):
        path = self.root / "restore-run.json"
        path.write_text("{")
        path.chmod(0o600)
        self.check_recovery(f"Cannot read restore record {path}")
        self.assertEqual(self.trace.read_text().splitlines(), ["prompt"])

    def test_failed_cleanup(self):
        token = "a" * 48
        folder = self.temp / ("myteam-restore-" + token)
        label = "myteam.restore.run=" + token
        restore.save(self.root / "restore-run.json", {"folder": str(folder), "label": label})
        self.check_recovery("Container cleanup failed", fail="cleanup")
        self.assertIn("rm --force --volumes --filter label=" + label, self.trace.read_text())

    def test_changed_runtime_recovery(self):
        token = "a" * 48
        folder = self.root / ("myteam-restore-" + token)
        folder.mkdir()
        label = "myteam.restore.run=" + token
        restore.save(self.root / "restore-run.json", {"folder": str(folder), "label": label})
        self.check_recovery(f"Invalid restore record. {folder} can contain personal data. "
                            "Delete this folder, then start again.")
        self.assertTrue(folder.exists())
        self.assertEqual(self.trace.read_text().splitlines(), ["prompt"])

    def process(self, home, fetch=False, runtime=None, fail="signals"):
        script = """
import os, signal, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from test_setup_storage import load
r = load("restore-test")
r.runtime = lambda: Path(sys.argv[2])
r.HOME = Path(sys.argv[3])
r.ROOT = r.HOME
args = ["--without-alarm"]
if sys.argv[6] == "fetch":
    def pause(*args):
        Path(os.environ["READY"]).touch()
        time.sleep(10)
    r.os.link = pause
    original = r.shutil.rmtree
    def remove(path):
        os.kill(os.getpid(), signal.SIGHUP)
        original(path)
    r.shutil.rmtree = remove
    args = ["fetch", "myteam", sys.argv[2]]
sys.exit(r.run(args, Path(sys.argv[4]), lambda key_id, key: r.B2(key_id, key, test_base=sys.argv[5])))
"""
        runtime = runtime or self.temp
        args = [sys.executable, "-B", "-c", script, Path(__file__).parent, runtime, self.root,
                home, self.server.base, "fetch" if fetch else "monthly"]
        env = {**self.env, "FAIL": fail, "XDG_RUNTIME_DIR": str(runtime)}
        return subprocess.Popen(args, env=env, start_new_session=True,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def wait_ready(self, process):
        ready = Path(self.env["READY"])
        deadline = time.monotonic() + 5
        while not ready.exists() and process.poll() is None and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertTrue(ready.exists())
        ready.unlink()

    def test_real_signals(self):
        for sig in (signal.SIGTERM, signal.SIGHUP):
            with self.process(self.root) as process:
                try:
                    self.wait_ready(process)
                    process.send_signal(sig)
                    process.communicate(timeout=5)
                    self.assertEqual(process.returncode, 1)
                    self.assertFalse(self.active.exists())
                    self.assertFalse(any(self.temp.iterdir()))
                finally:
                    if process.poll() is None:
                        os.killpg(process.pid, signal.SIGKILL)

    def test_real_fetch_signals(self):
        for sig in (signal.SIGTERM, signal.SIGHUP):
            with self.process(self.root, fetch=True) as process:
                try:
                    self.wait_ready(process)
                    self.assertEqual(next(self.temp.glob("*/copy")).read_bytes(), self.server.data)
                    process.send_signal(sig)
                    process.communicate(timeout=5)
                    self.assertEqual(process.returncode, 1)
                    self.assertFalse(any(self.temp.iterdir()))
                finally:
                    if process.poll() is None:
                        os.killpg(process.pid, signal.SIGKILL)

    def test_real_changed_runtime(self):
        old = self.root / "old"
        old.mkdir(mode=0o700)
        path = self.root / "restore-run.json"
        with self.process(self.root, runtime=old) as first:
            try:
                self.wait_ready(first)
            finally:
                if first.poll() is None:
                    os.killpg(first.pid, signal.SIGKILL)
                first.communicate(timeout=5)
        data = json.loads(path.read_text())
        folder = Path(data["folder"])
        self.assertEqual(folder.parent, old)
        requests = len(self.server.requests)
        with self.process(self.root, fail="") as retry:
            _, error = retry.communicate(timeout=5)
            self.assertEqual(retry.returncode, 1)
            self.assertIn(f"{folder} can contain personal data. Delete this folder, then start again.",
                          error.decode())
        self.assertEqual(len(self.server.requests), requests)
        self.assertTrue((folder / "copy").exists())
        self.assertTrue(path.exists())
        self.assertIn(data["label"], self.active.read_text())
        shutil.rmtree(folder)
        with self.process(self.root, fail="") as retry:
            output, error = retry.communicate(timeout=5)
            self.assertEqual(retry.returncode, 0, error)
            self.assertIn(b"PASSED", output)
        self.assertFalse(path.exists())
        self.assertFalse(self.active.exists())
        self.assertFalse(any(self.temp.iterdir()))
        self.assertIn("rm --force --volumes --filter label=" + data["label"], self.trace.read_text())

    def test_concurrent_crash_before_authorization(self):
        notes = self.temp / "myteam-restore-notes"
        notes.mkdir()
        other = self.root / "other"
        other.mkdir(mode=0o700)
        for name in ("reader.json", "identity.age"):
            shutil.copy(self.root / name, other / name)
        record_path = self.root / "restore-run.json"
        with self.process(self.root) as first:
            try:
                self.wait_ready(first)
                data = json.loads(record_path.read_text())
                self.assertEqual(record_path.stat().st_mode & 0o777, 0o600)
                folder = Path(data["folder"])
                self.assertTrue((folder / "copy").exists())
                self.assertIn(data["label"], self.active.read_text())
                requests = len(self.server.requests)
                with self.process(other) as second:
                    _, err = second.communicate(timeout=5)
                    self.assertEqual(second.returncode, 1)
                    self.assertIn(b"already running", err)
                self.assertEqual(len(self.server.requests), requests)
                self.assertTrue((folder / "copy").exists())
                self.assertTrue(self.active.exists())
                self.assertTrue(notes.exists())
            finally:
                if first.poll() is None:
                    os.killpg(first.pid, signal.SIGKILL)
                first.communicate(timeout=5)
        self.server.auth_status = 401
        with self.process(other) as retry:
            retry.communicate(timeout=5)
            self.assertEqual(retry.returncode, 1)
        self.assertFalse(record_path.exists())
        self.assertFalse(folder.exists())
        self.assertFalse(self.active.exists())
        self.assertTrue(notes.exists())
        self.assertEqual(len(self.server.requests), requests + 1)
        self.assertNotIn("myteam.restore=monthly", self.trace.read_text())
