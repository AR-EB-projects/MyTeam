"""Exercise the production manager with only temporary paths and fake commands."""
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).parent


def load(name, file):
    loader = importlib.machinery.SourceFileLoader(name, str(HERE / file))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    loader.exec_module(module)
    return module


release = load("myteam_release", "myteam-release")
production = load("production", "myteam-production")
A = "20260101-0000-aaaaaaaaaaaa"
B = "20260101-0001-bbbbbbbbbbbb"
C = "20260101-0002-cccccccccccc"
SECRET = "synthetic-never-print"


class ProductionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.base = self.root / "production"
        self.stage = self.root / "staging"
        self.live = self.root / "MyTeam"
        self.legacy = self.root / "MyTeam.before-5b"
        self.backups = self.root / "backups"
        self.backups.mkdir()
        for base in (self.base, self.stage):
            for name in ("releases", "healthy", "shared"):
                (base / name).mkdir(parents=True)
        self.config = self.base / "shared/settings"
        self.settings(self.config)
        self.calls = []
        self.fail = set()
        self.current_process = None
        self.trial_process = None
        self.now = 0
        self.backup_number = 0
        self.hourly = 0
        self.head = A[-12:] + "a" * 28
        self.manager = production.Production(self.base, self.stage, self.live, self.legacy, self.backups,
                                            run=self.run_command, config=self.config, clock=lambda: self.now,
                                            sleep=self.advance, process_cwd=self.process_cwd, sync_files=lambda: None)
        self.make_release(self.base, A)
        self.make_release(self.stage, B)
        self.manager.staging.switch("current", B)
        self.manager.switch("current", A)
        self.live.symlink_to(self.base / "current")
        self.current_process = self.base / "releases" / A
        self.output = io.StringIO()
        # say() has a default stdout bound at module load, so patch it for these tests.
        patcher = patch.object(production, "say", lambda message, **_: print(message, file=self.output))
        patcher.start()
        self.addCleanup(patcher.stop)

    def settings(self, path):
        path.write_text(f'APP_ENV="production"\nDATABASE_URL=postgresql://{SECRET}\n')
        path.chmod(0o600)

    def make_release(self, base, id, contract=False):
        folder = base / "releases" / id
        (folder / ".next").mkdir(parents=True)
        (folder / "prisma/migrations/initial").mkdir(parents=True)
        (folder / "prisma/migrations/initial/migration.sql").write_text("SELECT 1;")
        if contract:
            (folder / "prisma/migrations/contract").mkdir()
            (folder / "prisma/migrations/contract/migration.sql").write_text(release.MARKER + "\nSELECT 2;")
        (folder / "RELEASE.json").write_text(json.dumps({"id": id, "commit": id[-12:] + id[-1] * 28}))
        (folder / ".next/BUILD_ID").write_text("build")
        (folder / ".next/BUILD_ID").chmod(0o444)
        if base == self.stage:
            (folder / ".next/cache").symlink_to(base / "shared/cache")
        else:
            (folder / ".next/cache").mkdir()
        (base / "healthy" / id).touch()
        return folder

    def advance(self, seconds):
        self.now += seconds

    def process_cwd(self, pid):
        return self.current_process if str(pid) == "10" else self.trial_process

    def error(self, args):
        return subprocess.CalledProcessError(1, args, output=SECRET, stderr=SECRET)

    def run_command(self, *args, **kwargs):
        self.calls.append(args)
        name = Path(args[0]).name
        if name == "ss":
            port = args[-1].split()[-1].lstrip(":")
            pid = "10" if port == "3000" and self.current_process else "11" if port == "3004" and self.trial_process else None
            return f'LISTEN 0 511 127.0.0.1:{port} users:(("node",pid={pid},fd=1))\n' if pid else ""
        if name == "systemd-run":
            self.trial_process = Path(next(arg.split("=", 1)[1] for arg in args if arg.startswith("--working-directory=")))
            return
        if name == "systemctl":
            self.assertEqual(args[1:], ("stop", production.TRIAL))
            if "foreign" not in self.fail:
                self.trial_process = None
            return
        if name == "curl":
            if ("3004" in args[-1] and "trial" in self.fail) or ("3000" in args[-1] and self.current_process.name in self.fail):
                raise self.error(args)
            if args[-1].endswith("/api/health"):
                return '{"status":"ok"}'
            return "200"
        if name == "backup_postgres.sh":
            if "backup" in self.fail:
                raise self.error(args)
            if "no-dump" not in self.fail:
                self.backup_number += 1
                (self.backups / f"myteam_{self.backup_number}.dump").write_bytes(b"mock dump")
            if 0 < self.backup_number <= self.hourly:
                (self.backups / f"myteam_hourly_{self.backup_number}.dump").write_bytes(b"mock dump")
            return
        if name == "pg_restore":
            if "bad-dump" in self.fail:
                raise self.error(args)
            return
        if name == "node":
            if "migration" in self.fail:
                raise self.error(args)
            return
        if name == "pm2":
            if "pm2" in self.fail:
                raise self.error(args)
            self.assertEqual(args[1:], ("restart", "my-team"))
            self.current_process = self.live.resolve(strict=True)
            return
        if name == "git":
            return self.head if args[1] == "rev-parse" else (" M tracked" if "dirty" in self.fail else "")
        raise AssertionError(args)

    def assert_old(self):
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertTrue(self.manager.live_at(self.base / "releases" / A))
        self.assertIsNone(self.manager.pending())

    def test_deploy_and_duplicate(self):
        self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), B)
        self.assertEqual(self.manager.pointer("previous"), A)
        source = self.stage / "releases" / B / ".next/BUILD_ID"
        target = self.base / "releases" / B / ".next/BUILD_ID"
        self.assertNotEqual(source.stat().st_ino, target.stat().st_ino)
        self.assertTrue(target.parent.joinpath("cache").is_dir())
        self.assertFalse(target.parent.joinpath("cache").is_symlink())
        self.assertEqual((target.parent.parent / ".env").resolve(), self.config)
        self.assertTrue(self.manager.live_at(self.base / "releases" / B))
        calls = len(self.calls)
        self.manager.deploy(B)
        self.assertFalse(any(Path(args[0]).name in {"pm2", "node", "systemd-run", "backup_postgres.sh"} for args in self.calls[calls:]))
        self.manager.rollback()
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertIsNone(self.manager.pointer("previous"))
        with self.assertRaisesRegex(release.Refusal, "No healthy previous"):
            self.manager.rollback()

    def test_wrong_staging(self):
        with self.assertRaisesRegex(release.Refusal, "Staging must show"):
            self.manager.deploy(C)
        self.assert_old()

    def test_trial_failure(self):
        self.fail.add("trial")
        with self.assertRaisesRegex(release.Refusal, "Trial health failed"):
            self.manager.deploy(B)
        self.assertIsNone(self.trial_process)
        self.assert_old()

    def test_port_in_use(self):
        self.fail.add("foreign")
        self.trial_process = self.root
        with self.assertRaisesRegex(release.Refusal, "port 3004 is in use"):
            self.manager.deploy(B)
        self.assertEqual(self.trial_process, self.root)
        self.assert_old()

    def test_backup_failure(self):
        for flag, message in (("backup", "Backup failed"), ("no-dump", "new dump"), ("bad-dump", "Backup failed")):
            with self.subTest(flag=flag):
                self.fail = {flag}
                with self.assertRaisesRegex(release.Refusal, message):
                    self.manager.deploy(B)
                self.assert_old()

    def test_migration_failure(self):
        self.fail.add("migration")
        with self.assertRaisesRegex(release.Refusal, "database can have changed") as error:
            self.manager.deploy(B)
        self.assertNotIn(SECRET, str(error.exception))
        self.assert_old()

    def test_health_failure_restores_old(self):
        self.fail.add(B)
        with self.assertRaisesRegex(release.Refusal, "Production restored"):
            self.manager.deploy(B)
        self.assert_old()

    def test_switch_back_failure_keeps_pending(self):
        self.fail = {A, B}
        with self.assertRaisesRegex(release.Refusal, "Switch back failed"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), A)
        self.assertIsNotNone(self.manager.pending())
        self.fail.clear()
        self.manager.recover()
        self.assert_old()

    def test_contract_failure_keeps_new(self):
        contract = self.stage / "releases" / B / "prisma/migrations/contract"
        contract.mkdir()
        (contract / "migration.sql").write_text(release.MARKER + "\nSELECT 2;")
        self.fail.add(B)
        with self.assertRaisesRegex(release.Refusal, "Contract migration prevents switch back"):
            self.manager.deploy(B)
        self.assertEqual(self.manager.pointer("current"), B)
        self.assertEqual(self.current_process.name, B)
        self.assertTrue(self.manager.leave_blocked.exists())
        self.assertIsNone(self.manager.pointer("previous"))

    def test_interruption_after_record_and_switch(self):
        for switched in (False, True):
            with self.subTest(switched=switched):
                self.manager.copy_release(B)
                self.manager.record("deploy", B)
                if switched:
                    self.manager.switch("current", B)
                    self.current_process = self.base / "releases" / B
                self.manager.recover()
                self.assert_old()

    def before_cutover(self):
        self.live.unlink()
        self.live.mkdir()
        self.settings(self.live / ".env")
        self.manager.switch("current", None)
        self.current_process = self.live
        self.head = B[-12:] + "b" * 28

    def test_cutover_and_leave(self):
        self.before_cutover()
        self.manager.cutover(B)
        self.assertTrue(self.manager.cut_over())
        self.assertTrue(self.legacy.is_dir())
        self.manager.leave()
        self.assertTrue(self.live.is_dir())
        self.assertFalse(self.live.is_symlink())
        self.assertFalse(self.legacy.exists())
        self.assertIsNone(self.manager.pointer("current"))

    def test_cutover_health_failure_restores_old_folder(self):
        self.before_cutover()
        self.fail.add(B)
        with self.assertRaisesRegex(release.Refusal, "Old production folder restored"):
            self.manager.cutover(B)
        self.assertTrue(self.live.is_dir())
        self.assertFalse(self.live.is_symlink())
        self.assertFalse(self.legacy.exists())
        self.assertIsNone(self.manager.pending())

    def test_interrupted_contract_operation_keeps_candidate(self):
        self.manager.copy_release(B)
        self.manager.record("deploy", B, contract=True)
        self.manager.recover()
        self.assertEqual(self.manager.pointer("current"), B)
        self.assertIsNone(self.manager.pending())

    def test_rollback_of_interrupted_deploy_goes_back_one_version(self):
        self.manager.deploy(B)
        self.make_release(self.stage, C)
        self.manager.staging.switch("current", C)
        self.manager.copy_release(C)
        self.manager.record("deploy", C)
        self.manager.switch("current", C)
        self.manager.rollback()
        self.assertEqual((self.manager.pointer("current"), self.manager.pointer("previous")), (B, None))
        self.assertIsNone(self.manager.pending())
        self.assertTrue(self.manager.live_at(self.base / "releases" / B))
        self.assertTrue(self.output.getvalue().endswith(f"Production rolled back: {B}.\n"))
        with self.assertRaisesRegex(release.Refusal, "No healthy previous"):
            self.manager.rollback()

    def interrupted_deploy(self):
        self.manager.deploy(B)
        self.make_release(self.stage, C)
        self.manager.staging.switch("current", C)
        self.manager.copy_release(C)
        self.manager.record("deploy", C)
        self.manager.switch("current", C)
        self.current_process = self.base / "releases" / C

    def test_rollback_continues_to_previous_if_the_restored_release_is_down(self):
        self.interrupted_deploy()
        self.fail = {A, B}
        with self.assertRaisesRegex(release.Refusal, "Switch back failed"):
            self.manager.rollback()
        self.fail = {B}
        self.manager.rollback()
        self.assert_old()
        self.assertIsNone(self.manager.pointer("previous"))
        self.assertTrue(self.output.getvalue().endswith(f"Production rolled back: {A}.\n"))

    def test_new_release_repairs_a_site_that_cannot_be_restored(self):
        self.interrupted_deploy()
        self.fail = {B}
        self.manager.deploy(C)
        self.assertEqual(self.manager.pointer("current"), C)
        self.assertEqual(self.current_process.name, C)
        self.assertIsNone(self.manager.pending())

    def test_recovery_never_returns_to_a_release_without_a_new_contract(self):
        self.interrupted_deploy()
        self.fail = {B}
        D = "20260101-0003-dddddddddddd"
        self.make_release(self.stage, D, contract=True)
        self.manager.staging.switch("current", D)
        with patch.object(self.manager, "record", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.manager.deploy(D)
        self.fail = set()
        with self.assertRaisesRegex(release.Refusal, "Contract migration prevents"):
            self.manager.rollback()
        self.assertIsNotNone(self.manager.pending())
        self.manager.deploy(D)
        self.assertEqual(self.manager.pointer("current"), D)
        self.assertIsNone(self.manager.pending())

    def test_restored_release_is_a_rollback_target_again(self):
        self.interrupted_deploy()
        (self.base / "healthy" / B).unlink()
        self.manager.rollback()
        self.assertTrue((self.base / "healthy" / B).is_file())

    def test_live_copy_is_never_replaced(self):
        self.interrupted_deploy()
        self.fail = {"pm2"}
        with self.assertRaisesRegex(release.Refusal, "Switch back failed"):
            self.manager.rollback()
        folder = self.base / "releases" / C
        before = folder.stat().st_ino
        with self.assertRaises(release.Refusal):
            self.manager.deploy(C)
        self.assertEqual(self.current_process, folder)
        self.assertEqual(folder.stat().st_ino, before)
        self.fail = set()
        self.manager.deploy(C)
        self.assertEqual(self.manager.pointer("current"), C)

    def test_repair_keeps_the_last_working_release_as_previous(self):
        self.interrupted_deploy()
        self.fail = {B}
        self.manager.deploy(C)
        self.assertEqual((self.manager.pointer("current"), self.manager.pointer("previous")), (C, A))
        self.manager.rollback()
        self.assert_old()

    def test_same_release_finishes_a_pending_operation(self):
        self.interrupted_deploy()
        self.manager.switch("current", B)
        self.current_process = self.base / "releases" / B
        self.manager.staging.switch("current", B)
        run, once = self.manager.run, [True]
        def pm2_fails_once(*args, **kwargs):
            if Path(args[0]).name == "pm2" and once:
                once.pop()
                raise self.error(args)
            return run(*args, **kwargs)
        self.manager.run = pm2_fails_once
        self.manager.deploy(B)
        self.assertEqual((self.manager.pointer("current"), self.manager.pointer("previous")), (B, A))
        self.assertIsNone(self.manager.pending())

    def test_slow_release_stops_before_the_migration(self):
        backup = self.manager.backup
        def slow():
            backup()
            self.now += 1500
        with patch.object(self.manager, "backup", slow), self.assertRaisesRegex(release.Refusal, "too long"):
            self.manager.deploy(B)
        self.assertFalse(any(Path(args[0]).name == "node" for args in self.calls))
        self.assert_old()

    def test_interrupted_rollback_continues_to_the_old_release(self):
        for switched in (False, True):
            with self.subTest(switched=switched):
                self.manager.deploy(B)
                self.manager.record("rollback", A)
                if switched:
                    self.manager.switch("current", A)
                self.fail = {B}
                self.manager.rollback()
                self.assert_old()
                self.assertIsNone(self.manager.pointer("previous"))
                self.assertTrue(self.output.getvalue().endswith(f"Production rolled back: {A}.\n"))
                self.fail = set()

    def test_failed_contract_restart_keeps_the_running_folder(self):
        self.manager.deploy(B)
        self.manager.rollback()
        self.make_release(self.stage, C, contract=True)
        self.manager.staging.switch("current", C)
        self.fail.add("pm2")
        with self.assertRaisesRegex(release.Refusal, "New version kept"):
            self.manager.deploy(C)
        self.assertEqual(self.manager.pointer("current"), C)
        self.assertTrue((self.base / "releases" / A).is_dir())
        self.manager.retain()
        self.assertTrue((self.base / "releases" / A).is_dir())
        self.assertEqual(self.current_process, self.base / "releases" / A)

    def test_cleanup_needs_a_known_live_folder(self):
        self.make_release(self.base, C)
        (self.base / "healthy" / C).unlink()
        self.current_process, process = None, self.current_process
        self.manager.retain()
        self.assertTrue((self.base / "releases" / C).is_dir())
        self.current_process = process
        rows = self.manager.listeners(3000)
        with patch.object(self.manager, "listeners", lambda port: rows + "LISTEN 0 511 [::]:3000\n"):
            self.manager.retain()
        self.assertTrue((self.base / "releases" / C).is_dir())
        with patch.object(self.manager, "end_trial", side_effect=release.Refusal("Could not stop the trial.")):
            self.manager.retain()
        self.assertTrue((self.base / "releases" / C).is_dir())
        self.manager.retain()
        self.assertFalse((self.base / "releases" / C).exists())

    def test_stop_between_contract_migration_and_switch_is_visible(self):
        self.make_release(self.stage, C, contract=True)
        self.manager.staging.switch("current", C)
        with patch.object(self.manager, "record", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.manager.deploy(C)
        self.assertEqual(self.manager.pointer("current"), A)
        self.manager.status()
        self.assertIn("Pending operation: yes.", self.output.getvalue())
        self.make_release(self.stage, A)
        self.manager.staging.switch("current", A)
        with self.assertRaisesRegex(release.Refusal, "Contract migration prevents"):
            self.manager.deploy(A)
        self.manager.staging.switch("current", C)
        self.manager.deploy(C)
        self.assertEqual(self.manager.pointer("current"), C)

    def test_retry_stops_an_old_trial_and_removes_partial_copies(self):
        partial = self.base / "releases/.prepare-old"
        partial.mkdir()
        self.trial_process = self.base / "releases" / B
        real = os.statvfs
        def space(path):
            self.assertFalse(partial.exists())
            return real(path)
        with patch.object(production.os, "statvfs", space):
            self.manager.copy_release(B)
        self.assertIsNone(self.trial_process)
        self.assertTrue((self.base / "releases" / B).is_dir())

    def test_backup_at_the_same_time_as_the_hourly_backup(self):
        self.hourly = 1
        self.manager.backup()
        self.assertEqual(self.backup_number, 2)
        self.hourly = 9
        with self.assertRaisesRegex(release.Refusal, "one new dump"):
            self.manager.backup()

    def test_failed_rollback_restores_pre_rollback_version(self):
        self.manager.deploy(B)
        self.fail.add(A)
        with self.assertRaisesRegex(release.Refusal, "Production restored"):
            self.manager.rollback()
        self.assertEqual(self.manager.pointer("current"), B)
        self.assertEqual(self.manager.pointer("previous"), A)

    def test_wrong_head(self):
        self.before_cutover()
        self.head = "a" * 40
        with self.assertRaisesRegex(release.Refusal, "HEAD does not match"):
            self.manager.cutover(B)
        self.assertFalse(self.manager.cut_over())
        self.assertFalse(self.legacy.exists())

    def test_interrupted_cutover_between_renames(self):
        self.before_cutover()
        self.manager.copy_release(B)
        self.manager.record("cutover", B)
        self.manager.switch("current", B)
        self.live.rename(self.legacy)
        self.manager.recover()
        self.assertTrue(self.live.is_dir())
        self.assertFalse(self.live.is_symlink())
        self.assertIsNone(self.manager.pending())
        self.manager.cutover(B)
        self.assertTrue(self.manager.cut_over())

    def test_leave_refuses_possible_migrations(self):
        self.before_cutover()
        self.manager.cutover(B)
        self.manager.leave_blocked.touch()
        with self.assertRaisesRegex(release.Refusal, "Cannot prove leave is safe"):
            self.manager.leave()
        self.assertTrue(self.manager.cut_over())

    def test_leave_refuses_inconclusive_migration_status(self):
        self.before_cutover()
        self.manager.cutover(B)
        self.fail.add("migration")
        with self.assertRaisesRegex(release.Refusal, "Cannot confirm the old database migrations"):
            self.manager.leave()
        self.assertTrue(self.manager.cut_over())

    def test_prepare_does_not_change_live_version(self):
        self.before_cutover()
        self.manager.prepare(B)
        self.assertFalse(self.manager.cut_over())
        self.assertEqual(self.current_process, self.live)
        self.assertIsNone(self.manager.pointer("current"))
        self.assertIsNone(self.trial_process)
        self.assertFalse(any(Path(args[0]).name in {"pm2", "node", "backup_postgres.sh"} for args in self.calls))

    def test_config_error_hides_values(self):
        for content in (f"APP_ENV={SECRET}\nDATABASE_URL={SECRET}\n", f"APP_ENV=production\nAPP_ENV={SECRET}\n",
                        f"APP_ENV=production\nAPP_ENV: {SECRET}\nDATABASE_URL={SECRET}\n"):
            self.config.write_text(content)
            with self.assertRaises(release.Refusal) as error:
                self.manager.deploy(B)
            self.assertNotIn(SECRET, str(error.exception))
            self.assertNotIn(SECRET, self.output.getvalue())
            self.assert_old()


class CommandTests(unittest.TestCase):
    def test_command_path_has_system_tools(self):
        path = production.command("/bin/bash", "-c", 'printf %s "$PATH"', capture=True)
        self.assertEqual(path.split(":"), ["/usr/sbin", "/usr/bin", "/sbin", "/bin"])

    def test_command_error_does_not_include_output(self):
        with self.assertRaises(subprocess.CalledProcessError) as error:
            production.command("/bin/bash", "-c", f"printf {SECRET}; printf {SECRET} >&2; exit 1", capture=True)
        self.assertIsNone(error.exception.output)
        self.assertIsNone(error.exception.stderr)

    def test_only_pm2_does_not_inherit_the_lock(self):
        with tempfile.TemporaryFile() as lock:
            check = f"[[ -e /proc/self/fd/{lock.fileno()} ]] && echo held || echo free"
            self.assertEqual(production.command("/bin/bash", "-c", check, capture=True, lock_fd=lock.fileno()), "held\n")
            with patch.object(production, "PM2", "/bin/bash"):
                self.assertEqual(production.command("/bin/bash", "-c", check, capture=True, lock_fd=lock.fileno()), "free\n")

    def test_print_failure_does_not_abort(self):
        class Closed:
            def write(self, _):
                raise BrokenPipeError()
        production.say("synthetic message", Closed())


class GateTests(unittest.TestCase):
    def test_gate_accepts_only_exact_commands(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            fake = root / "sudo"
            fake.write_text('#!/bin/bash\nprintf "%s\\n" "$@"\n')
            fake.chmod(0o700)
            gate = root / "gate"
            gate.write_text((HERE / "myteam-production-gate").read_text().replace("/usr/bin/sudo", str(fake)))
            for command in ("status", "rollback", f"deploy {A}", "", f"deploy {A} extra", "rollback " + A,
                            f"prepare {A}", f"cutover {A}", "leave", "upload", "status; ls", "deploy ../../etc",
                            "status\nrollback", "deploy  " + A):
                with self.subTest(command=command):
                    result = subprocess.run(["/bin/bash", gate], env={"SSH_ORIGINAL_COMMAND": command},
                                            text=True, capture_output=True)
                    allowed = command in {"status", "rollback", f"deploy {A}"}
                    self.assertEqual(result.returncode == 0, allowed)
                    if allowed:
                        self.assertEqual(result.stdout.splitlines(), ["-n", "--", "/usr/local/sbin/myteam-production", *command.split()])
                    else:
                        self.assertFalse(result.stdout)


if __name__ == "__main__":
    unittest.main()
