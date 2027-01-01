import contextlib
import hashlib
import importlib.machinery
import io
import json
from pathlib import Path
import re
import stat
import tempfile
import unittest
from unittest.mock import patch

import copydata as copy
from assets import IMAGE, JPEG, pdf

make = importlib.machinery.SourceFileLoader("make", str(copy.HERE / "make-copy")).load_module()


def schema(text):
    """Read scalar columns, mapped names and native types from the Prisma models."""
    blocks = re.findall(r"^(model|enum) (\w+) \{(.*?)^\}", text, re.M | re.S)
    enums = {}
    models = set()
    for kind, name, body in blocks:
        if kind == "enum":
            enums[name] = (re.search(r'@@map\("([^"]+)"\)', body) or [None, name])[1]
        else:
            models.add(name)
    types = dict(String="text", Int="int4", BigInt="int8", Boolean="bool", Bytes="bytea",
                 DateTime="timestamp(3)", Float="float8", Decimal="numeric", Json="jsonb", **enums)
    native = dict(Uuid="uuid", Timestamptz="timestamptz", Date="date", Decimal="numeric", VarChar="varchar")
    tables = {}
    relations = {}
    for kind, name, body in blocks:
        if kind == "enum":
            continue
        table = (re.search(r'@@map\("([^"]+)"\)', body) or [None, name])[1]
        columns = tables.setdefault(table, {})
        for line in body.splitlines():
            if not line.strip() or line.strip().startswith(("//", "@@")):
                continue
            field, ty, *attrs = line.split()
            base = ty.removesuffix("[]").removesuffix("?")
            if base in models:
                relation = re.search(r'@relation\("([^"]+)"\)', line)
                if ty.endswith("[]"):
                    key = relation[1] if relation else "To".join(sorted((name, base)))
                    relations.setdefault(key, []).append((name, base))
                continue
            column = (re.search(r'@map\("([^"]+)"\)', line) or [None, field])[1]
            db_type = re.search(r"@db\.(\w+)(\([^)]+\))?", line)
            value = types[base]
            if db_type:
                value = native[db_type[1]] + (db_type[2] or "").replace(" ", "")
            columns[column] = ("_" if ty.endswith("[]") else "") + value
    for key, sides in relations.items():
        if len(sides) == 2 and sides[0] == sides[1][::-1]:
            tables["_" + key] = {"A": "uuid", "B": "uuid"}
    # The migrations retain these columns and the fee migration snapshot outside Prisma.
    tables["players"].update(avatar_url="text", nfc_tag_id="text")
    tables["player_fee_migration_backup"] = dict(player_id="uuid", previous_amount="numeric(10,2)",
                                                club_amount="numeric(10,2)")
    tables["_prisma_migrations"] = dict(id="varchar(36)", checksum="varchar(64)", migration_name="varchar(255)",
                                        logs="text", finished_at="timestamptz(6)", started_at="timestamptz(6)",
                                        rolled_back_at="timestamptz(6)", applied_steps_count="int4")
    return tables


class Rules(unittest.TestCase):
    def setUp(self):
        self.text = (copy.ROOT / "prisma/schema.prisma").read_text()

    def test_inventory(self):
        copy.check_schema(schema(self.text))

    def test_refuse_new_removed_retyped(self):
        for changed in ("extra String\n  password String", "", "password Json", "password String @db.VarChar(64)"):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                copy.check_schema(schema(self.text.replace("password  String", changed)))

    def test_every_rule_has_a_transform_and_check(self):
        for table, columns in copy.RULES.items():
            for column, (ty, rule) in columns.items():
                with self.subTest(table=table, column=column):
                    if rule != "empty":
                        self.assertTrue(copy.expression(table, column, ty, rule))
                    if rule not in ("id", "ids", "birthdate", "empty", "keep"):
                        self.assertTrue(copy.invalid(table, column, rule))
                    if rule == "keep":
                        self.assertFalse(ty.startswith(("text", "_text", "varchar", "json", "bytea", "uuid", "_uuid")))
        with self.assertRaises(ValueError):
            copy.expression("players", "full_name", "text", "keep")
        with self.assertRaises(ValueError):
            copy.expression("players", "full_name", "text", "unknown")

    def test_logins(self):
        accounts = dict(copy.logins())
        self.assertEqual(set(accounts), {"admin", "coach"})
        for role, hashed in accounts.items():
            algorithm, salt, digest = hashed.split(":")
            self.assertEqual(algorithm, "scrypt")
            password = ("e2e-" + role + "-password").encode()
            self.assertTrue(hashlib.scrypt(password, salt=salt.encode(), n=16384, r=8, p=1).hex() == digest)
        self.assertTrue(accounts != dict(copy.logins()))

    def test_assets(self):
        self.assertTrue(IMAGE.startswith("data:image/jpeg;base64,/9j/"))
        self.assertTrue(JPEG.endswith(b"\xff\xd9"))
        document = pdf()
        self.assertTrue(document.startswith(b"%PDF-"))
        start = int(document.split(b"startxref\n")[1].splitlines()[0])
        self.assertTrue(document[start:].startswith(b"xref\n"))
        for index, line in enumerate(document[start:].splitlines()[3:8], 1):
            self.assertTrue(document[int(line[:10]):].startswith(f"{index} 0 obj".encode()))

    def test_bad_migration(self):
        columns = json.dumps(schema(self.text))
        for rows in ([], [["extra", "bad"]], list(copy.migrations().items())[:-1]):
            with patch.object(copy, "sql", side_effect=[columns, json.dumps(rows)]), self.assertRaises(ValueError):
                copy.inspect("db")

    def test_refuse_unvalidated_constraints(self):
        columns = json.dumps(schema(self.text))
        applied = json.dumps(list(copy.migrations().items()))
        for counts in (["1"], ["0", "1"]):
            with patch.object(copy, "sql", side_effect=[columns, applied, *counts]), self.assertRaises(ValueError):
                copy.inspect("db")

    def test_sql_errors_are_quiet(self):
        with patch.object(copy.subprocess, "run") as process:
            process.return_value.returncode = 1
            process.return_value.stderr = b"marker"
            with self.assertRaisesRegex(ValueError, "^Invalid staging data$"):
                copy.sql("db", "marker")

    def test_fetch_latest_daily(self):
        with patch.object(copy.restore, "read", return_value={"buckets": {"daily": "bucket"}}), \
                patch.object(copy.restore, "authorize") as authorize, patch.object(copy.restore, "unlock") as unlock, \
                patch.object(copy.restore, "newest") as newest, patch.object(copy.restore, "download") as download:
            api = authorize.return_value
            self.assertIs(make.fetch("folder", "identity", "now"), download.return_value)
            unlock.assert_called_once_with("identity")
            api.list_names.assert_called_once_with("bucket")
            newest.assert_called_once_with(api.list_names.return_value, "daily", "myteam", "now")
            download.assert_called_once_with(api, newest.return_value, "folder", unlock.return_value)

    def test_final_refusals(self):
        for receipt, hashes in (({}, set()), ({"clubs": 1}, {"old"})):
            with patch.object(copy, "inspect"), patch.object(copy, "sql"), \
                    patch.object(copy, "receipt", return_value=receipt), \
                    patch.object(copy, "fingerprints", return_value=hashes), self.assertRaises(ValueError):
                copy.verify("db", "key", {"old"}, {"clubs": 1})


class Publication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        self.output = self.path / "out"
        self.output.mkdir()
        self.argv = ["--output", str(self.output)]

    def test_atomic_private_no_replace(self):
        checked = self.path / "checked"
        checked.write_bytes(b"synthetic")
        path = self.output / "test.dump"
        make.publish(checked, path)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        checked.write_bytes(b"replacement")
        with self.assertRaises(ValueError):
            make.publish(checked, path)
        self.assertEqual(path.read_bytes(), b"synthetic")
        self.assertEqual(list(self.output.iterdir()), [path])

    def test_failure_removes_partial_output(self):
        checked = self.path / "checked"
        checked.write_bytes(b"synthetic")
        with patch.object(make.shutil, "copyfileobj", side_effect=OSError("marker")), self.assertRaises(OSError):
            make.publish(checked, self.output / "test.dump")
        self.assertEqual(list(self.output.iterdir()), [])

    def test_unknown_option_is_quiet(self):
        with contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(make.run(["--marker"]), 1)
        self.assertEqual(errors.getvalue(), "Staging copy failed\n")

    def test_cleanup_precedes_publication(self):
        checked = self.path / "checked"
        checked.write_bytes(b"synthetic")
        with self.assertRaises(OSError):
            make.publish(checked, self.output / "test.dump", cleanup=checked.parent.rmdir)
        self.assertEqual(list(self.output.iterdir()), [])

    def test_failures_are_quiet_and_cleanup(self):
        def fetch(folder, identity, now):
            source = folder / "source"
            source.write_bytes(b"marker")
            return source

        @contextlib.contextmanager
        def container(*args):
            active.append(args[0])
            try:
                yield args[0]
            finally:
                active.pop()

        for stage in ("fetch", "load_dump", "inspect", "fingerprints", "transform", "receipt",
                      "dump", "verify", "publish"):
            active = []
            error = ValueError("marker")
            with self.subTest(stage=stage), contextlib.ExitStack() as stack:
                stack.enter_context(patch.object(copy.restore, "runtime", return_value=self.path))
                stack.enter_context(patch.object(copy.restore, "container", container))
                stack.enter_context(patch.object(make, "fetch", fetch))
                for method in ("load_dump", "inspect", "fingerprints", "transform", "receipt", "dump", "verify"):
                    module = copy.restore if method == "load_dump" else copy
                    stack.enter_context(patch.object(module, method, return_value={}))
                target = make if stage in ("fetch", "publish") else copy.restore if stage == "load_dump" else copy
                stack.enter_context(patch.object(target, stage, side_effect=error))
                stdout = stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
                stderr = stack.enter_context(contextlib.redirect_stderr(io.StringIO()))
                self.assertEqual(make.run(self.argv), 1)
                self.assertEqual(stdout.getvalue(), "")
                self.assertEqual(stderr.getvalue(), "Staging copy failed\n")
                self.assertEqual(active, [])
                self.assertEqual(list(self.path.iterdir()), [self.output])
                self.assertEqual(list(self.output.iterdir()), [])
