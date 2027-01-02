import contextlib
import hashlib
import importlib.machinery
import io
import json
from pathlib import Path
import re
import resource
import runpy
import sys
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

    def test_open_page_actions(self):
        source = dict(copy.validate(source=True))
        self.assertFalse("page_clicks.action action" in source)
        self.assertFalse("partner_discounts.theme_color color" in source)
        self.assertIn("club_finance_categories.color color", source)
        self.assertIn("ELSE NULL", copy.expression("partner_discounts", "theme_color", "text", "color"))
        self.assertIn("partner_discount_usage.action action", source)
        self.assertIn("page_clicks.action action", dict(copy.validate()))
        expression = copy.expression("page_clicks", "action", "text", "action")
        for action in ("page_visit", "unknown", "chatbot_option_fees", "chatbot_option_schedule",
                       "chatbot_option_communication", "chatbot_option_discounts", "chatbot_option_other",
                       "chatbot_cta_call", "chatbot_cta_form"):
            self.assertIn(action, expression)
        self.assertIn("ELSE 'unknown'", expression)

    def test_overlap_domains_and_uuids(self):
        queries = dict(copy.fingerprint_queries())
        for rule in ("jersey", "scope", "origin", "color", "job", "actor", "owner", "order", "recorder"):
            self.assertTrue(copy.EXEMPT[rule])
            matching = [sql for label, sql in queries.items() if label.endswith(" " + rule)]
            self.assertTrue(matching)
            for sql in matching:
                self.assertIn("regexp_matches", sql)
                self.assertNotIn("pg_temp.token(lower(s))", sql)
        for rule in ("phone", "card", "name", "player", "code", "text", "partner", "name-key"):
            self.assertNotIn(rule, copy.EXEMPT)
            for label, sql in queries.items():
                if label.endswith(" " + rule):
                    self.assertIn("pg_temp.token(lower(s))", sql)
        self.assertIn("regexp_matches", queries["sent_messages.club_ids ids"])
        self.assertNotIn("lower(s)", queries["sent_messages.club_ids ids"])
        self.assertIn("fullName", queries["player_report_archives.report json:report"])
        self.assertIn("lower(s)", queries["training_plans.creator_name name"])

    def test_all_refusals_are_counted_without_data(self):
        for source in (True, False):
            labels = [label for label, _ in copy.validate(source)]
            expected = {"payment_logs.recorded_by recorder": 4, "player_report_archives.report json:report": 2}
            totals = [expected.get(label, 0) for label in labels]
            with patch.object(copy, "sql", return_value=json.dumps(totals)):
                self.assertEqual(copy.failures("db", "key", source), expected)
        labels = list(dict(copy.fingerprint_queries()))
        scope = labels.index("training_sessions.scope_key scope")
        name = labels.index("players.full_name name")
        rows = f"{scope}|(0,1)|a\n{scope}|(0,1)|b\n{scope}|(0,2)|b\n{name}|(0,1)|a\n{name}|(0,3)|c"
        with patch.object(copy, "inspect"), patch.object(copy, "failures", return_value=expected), \
                patch.object(copy, "sql", return_value=rows), self.assertRaises(copy.Refusal) as error:
            copy.verify("db", "key", {"a", "b"}, {})
        self.assertEqual(str(error.exception).splitlines(), [
            "Output check failed", "payment_logs.recorded_by recorder 4",
            "player_report_archives.report json:report 2", "training_sessions.scope_key scope overlap 2",
            "players.full_name name overlap 1"])

    def test_writer_formats(self):
        self.assertEqual(copy.pattern("payment_logs", "recorder"), "admin|member|irispay")
        self.assertEqual(copy.pattern("payment_waivers", "waiver"), "admin|coach")
        for rule in ("owner", "actor"):
            self.assertIn("coach-group:", copy.invalid("t", "c", rule))
        self.assertRegex("monthly_status_rollover", "^" + copy.PATTERNS["job"] + "$")
        self.assertIn("training_attendance", copy.FIXED["notification"])
        self.assertIn("competition_registration", copy.FIXED["notification"])
        self.assertIn("training_registration", copy.FIXED["notification"])
        self.assertIn("weekly_birthdays", copy.FIXED["notification"])
        self.assertIn("daily_birthdays", copy.FIXED["notification"])
        self.assertEqual(copy.expression("clubs", "training_time", "text", "time"), "nullif(\"training_time\", '')")
        self.assertEqual(copy.expression("club_matches", "match_time", "text", "time"), '"match_time"')
        self.assertIn("birthdays", copy.invalid("admin_notifications", "id", "notification-id"))

    def test_name_identity_and_reservations(self):
        self.assertIn("coalesce(player_id, id)", copy.expression("sent_message_recipients", "player_name", "text", "player"))
        self.assertIn("fullName", copy.name_tables())
        self.assertIn("name text UNIQUE", copy.name_tables())
        self.assertIn("pg_temp.reserved", copy.functions())
        self.assertIn("pg_temp.person(full_name,id)", (copy.HERE / "copydata.py").read_text())

    def test_name_grammars_agree(self):
        sql = (copy.HERE / "transform.sql").read_text()
        loader = (copy.HERE.parent / "vps/myteam-staging-load").read_text()
        groups = [re.findall("'([^']+)'", re.search(rf"{key} text\[\] := ARRAY\[(.*?)\]", sql)[1])
                  for key in ("short_names", "first_names", "middle_names", "stems", "endings")]
        expected = [groups[0] + groups[1], *groups[2:]]
        for pattern in (copy.verify_copy.FORMATS["name"], loader.split("player_format text :=")[1].split(";", 1)[0]):
            self.assertEqual([x.split("|") for x in re.findall(r"\(([А-Яа-я|]+)\)", pattern)], expected)
            self.assertIn("[бвгджзклмнпрстфх]{0,8}", pattern)
            self.assertIn("[бвгджзклмнпрстфх]{8}", pattern)
        self.assertIn("8),'0123456789abcdef','бвгджзклмнпрстфх'", sql)

    def test_owner_recovery_instructions(self):
        staging = (copy.ROOT / "docs/staging.md").read_text()
        data = (copy.ROOT / "docs/staging-data.md").read_text()
        self.assertIn("six staging systemd files", staging)
        self.assertIn("web, migration, seed, load and cleanup units are inactive", staging)
        self.assertNotIn("updated seed before", staging)
        self.assertIn("myteam-release data-status", data)
        self.assertIn(
            "If status shows `Maintenance operation: seed.` and `data-status` shows `Loaded data: yes`, "
            "cleanup is unconfirmed. Web stays stopped. The manager refuses deploy, rollback and new loads.",
            data,
        )
        self.assertIn(
            "After seed and health succeed, the manager removes the marker and syncs its directory "
            "before clearing maintenance.",
            data,
        )

    def test_owner_deletes_the_transferred_file(self):
        guide = (copy.ROOT / "docs/staging-data.md").read_text()
        local = guide.index('local_dump="$HOME/.local/share/myteam-staging-data/staging-data_TIME.dump"')
        transfer = guide.index('scp "$local_dump"')
        self.assertLess(local, transfer)
        self.assertGreater(guide.index('rm -- "$local_dump"'), transfer)
        self.assertIn('rm -- "$file"', guide)
        self.assertIn("sudo rm -- /root/staging-data_TIME.dump", guide)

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

    def history(self):
        return [[name, checksum, True, False, 1] for name, checksum in copy.migrations().items()]

    def inspect(self, rows, source=False, columns=None, unvalidated=0):
        columns = schema(self.text) if columns is None else columns
        result = f"{json.dumps(rows)}\n{json.dumps(columns)}\n{unvalidated}"
        with patch.object(copy, "sql", return_value=result) as sql:
            copy.inspect("db", source)
        return sql

    def test_bad_migration(self):
        rows = self.history()
        name, checksum, *_ = rows[0]
        other = hashlib.sha256(b"other migration").hexdigest()
        for source in (False, True):
            for bad in ([], [["private", other, True, False, 1]], rows[:-1],
                        rows + [["private", checksum, True, False, 1]],
                        rows + [["private", other, False, True, 0]],
                        rows[1:] + [[name, checksum, False, True, 0]]):
                with self.assertRaisesRegex(copy.Refusal, "Use the commit of production") as error:
                    self.inspect(bad, source)
                self.assertNotIn("private", str(error.exception))
            for bad in (rows + [rows[0]], rows + [[name, checksum, False, False, 0]],
                        [[name, other, True, False, 1]] + rows[1:]):
                with self.assertRaisesRegex(copy.Refusal, name) as error:
                    self.inspect(bad, source)
                self.assertNotIn("private", str(error.exception))
                self.assertNotIn(other, str(error.exception))
                self.assertNotIn("commit", str(error.exception))

    def test_source_history_only(self):
        rows = self.history()
        name, checksum, *_ = rows[0]
        attempts = [[name, checksum, False, True, 0]] * 2
        data = (copy.MIGRATIONS / name / "migration.sql").read_bytes()
        crlf = hashlib.sha256(data.replace(b"\n", b"\r\n")).hexdigest()
        changed = [[name, crlf, True, False, 1]] + rows[1:]
        self.inspect(changed + attempts, True)
        other = hashlib.sha256(b"earlier migration").hexdigest()
        unknown = rows + [[name, other, False, True, 0]]
        self.inspect(unknown, True)
        for bad in (changed, rows + attempts, unknown):
            with self.assertRaisesRegex(copy.Refusal, name):
                self.inspect(bad)

    def test_source_rollback_limits(self):
        rows = self.history()
        first, second = rows[:2]
        self.inspect(rows + [[first[0], first[1], False, True, 0],
                             [second[0], second[1], False, True, 0]], True)
        for finished, steps in ((False, 1), (True, 0)):
            with self.assertRaisesRegex(copy.Refusal, first[0]):
                self.inspect(rows + [[first[0], first[1], finished, True, steps]], True)

    def test_source_columns_only(self):
        rows = self.history()
        self.assertEqual(self.inspect(rows).call_count, 1)
        sql = self.inspect(rows, True)
        self.assertEqual(sql.call_args_list[0].args, ("db", 'ALTER TABLE public.players '
            'ADD COLUMN IF NOT EXISTS "avatar_url" text, ADD COLUMN IF NOT EXISTS "nfc_tag_id" text'))
        for field in ("full_name", "avatar_url", "nfc_tag_id"):
            columns = schema(self.text)
            del columns["players"][field]
            with self.assertRaises(ValueError):
                self.inspect(rows, field == "full_name", columns)
        for field in ("avatar_url", "nfc_tag_id", "extra"):
            columns = schema(self.text)
            columns["players"][field] = "int4"
            with self.assertRaises(ValueError):
                self.inspect(rows, True, columns)
        for field in copy.SOURCE_COLUMNS:
            path = "players." + field
            self.assertIn("lower(s)", dict(copy.fingerprint_queries())[path + " null"])
            self.assertEqual(copy.expression("players", field, *copy.RULES["players"][field]), "NULL")
            self.assertTrue(copy.verify_copy.valid(path, "private", None, {}, "key", None))
            self.assertFalse(copy.verify_copy.valid(path, None, "private", {}, "key", None))

    def test_refuse_unvalidated_constraints(self):
        rows = self.history()
        for source in (False, True):
            with self.assertRaises(ValueError):
                self.inspect(rows, source, unvalidated=1)
        with self.assertRaises(ValueError):
            self.inspect(rows + [[rows[0][0], rows[0][1], False, False, 0]])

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
        for receipt, hashes in (({}, {}), ({"clubs": 1}, {"players.full_name name": 1})):
            with patch.object(copy, "inspect"), patch.object(copy, "failures", return_value={}), \
                    patch.object(copy, "receipt", return_value=receipt), \
                    patch.object(copy, "fingerprints", return_value=hashes), self.assertRaises(ValueError):
                copy.verify("db", "key", {"old"}, {"clubs": 1})


class IndependentCheck(unittest.TestCase):
    def test_normalized_values_and_nested_keys(self):
        source = copy.verify_copy.Sources()
        source.add("players.full_name", "ИВАН ДЕМАНОВ")
        source.add("players.player_phone", "+359 88 123 4567")
        source.add("clubs.id", "12345678-9abc-4def-abcd-0123456789ab")
        for value in ("Иван", "Демо", "Клуб", "Отбор", "Иван Петров"):
            self.assertFalse(source.leaks(value))
        for value in ("Деманов", "Иван Деманов", "0881-234-567",
                      {"inner": [{"ДЕМАНОВ": "Клуб"}]}, {"123456789ABC4DEFABCD0123456789AB": 1},
                      ["12345678-9ABC-4DEF-ABCD-0123456789AB"]):
            self.assertTrue(source.leaks(value))

    def test_closed_labels_and_free_names(self):
        source = copy.verify_copy.Sources()
        for name in ("Играч 1", "Тест Демо", "Играч Клуб", "Test Admin", "Иван П.", "Никола Иван", "Петър Отбор"):
            source.add("players.full_name", name)
        for value in ("Демо 123456789abc", "Клуб 123456789abc", "admin", "Демо отбор 123456789abc"):
            self.assertFalse(source.leaks(value, words=False))
            self.assertTrue(source.leaks(value))
        self.assertTrue(source.leaks("Иван Фиктанов"))

    def test_phone_in_amounts(self):
        source = copy.verify_copy.Sources()
        source.add("players.parent_phone", "+359 888 123 456")
        for value in (888123456, "888123456.00", {"amount": "8881234.56"}, {"total": "0888123456.00"}):
            self.assertTrue(source.numeric_leak(value))
        self.assertFalse(source.numeric_leak({"amount": "99.00"}))
        verify = copy.verify_copy
        schema = {"players": {"id": "uuid", "parent_phone": "text", "payment_amount": "numeric"}}
        old = {"id": "12345678-9abc-4def-abcd-0123456789ab", "parent_phone": "+359 888 123 456",
               "payment_amount": 8881234.56}
        new = dict(old, id=verify.mapped("key", old["id"]), parent_phone="000123456789")
        self.assertEqual(verify.compare(schema, {"players": [old]}, {"players": [new]}, "key", None),
                         {"players.payment_amount": 1})

    def test_international_phone_digits(self):
        for phone in ("+359\u00a02\u00a0123\u00a04567", "00359 2 123 4567", "０２/１２３４５６７", "٠٢١٢٣٤٥٦٧"):
            source = copy.verify_copy.Sources()
            source.add("players.parent_phone", phone)
            for value in ("21234567.00", "0212345.67", {"total": 21234567}, [{"amount": "212345.67"}],
                          {"number": copy.verify_copy.Decimal("2.1234567E+7")}):
                self.assertTrue(source.numeric_leak(value), phone)
            self.assertFalse(source.numeric_leak("2123456.00"))

    def test_bare_country_prefix_retains_both_numbers(self):
        for phone, national in (("359 2 123 4567", "21234567"), ("359 88 123 4567", "881234567")):
            source = copy.verify_copy.Sources()
            source.add("players.parent_phone", phone)
            self.assertTrue(source.numeric_leak(national + ".00"))
            self.assertTrue(source.numeric_leak("359" + national))
        for phone in ("3591234567", "3591234567890"):
            source = copy.verify_copy.Sources()
            source.add("players.parent_phone", phone)
            self.assertFalse(source.numeric_leak(phone[3:]))

    def test_nullable_integer_arrays(self):
        for table, columns in copy.RULES.items():
            for column, (ty, rule) in columns.items():
                if ty == "_int4":
                    expr = copy.expression(table, column, ty, rule)
                    self.assertIn(f'CASE WHEN "{column}" IS NOT NULL THEN ARRAY', expr)
                    self.assertTrue(copy.verify_copy.valid(table + "." + column, None, None, {}, "key", None))

    def test_group_mapping_by_club(self):
        rows = [dict(club_id="a", team_group=n) for n in (0, 1, 9999, 10000, -1)]
        rows.append(dict(club_id="b", team_group=10000))
        mapping = copy.verify_copy.group_numbers({"players": [dict(id=i, **r) for i, r in enumerate(rows)],
                                                  "team_discount_configs": rows})
        self.assertEqual([mapping[id(r)][r["team_group"]] for r in rows], [0, 1, 9999, 3, 2, 1])
        self.assertIn("IS NOT NULL", copy.counter_expression("club_matches", "team_groups", "_int4"))
        self.assertTrue(copy.verify_copy.valid("club_matches.team_groups", None, None, {}, "key", None))
        self.assertIn("pg_temp.team", copy.functions())
        self.assertIn("pg_temp.team", copy.expression("training_notes", "scope_key", "text", "scope"))

    def test_price_sequences_and_period_keys(self):
        for table in ("calculator_price_revisions", "training_plan_price_revisions"):
            self.assertIn("ORDER BY revision", copy.counter_expression(table, "revision", "int4"))
            load = next(load for _, load in copy.transfers() if table in load)
            self.assertIn("max(revision)", load)
            self.assertIn("pg_get_serial_sequence", load)
        for column in ("run_month", "run_year"):
            self.assertEqual(copy.counter_expression("cron_job_runs", column, "int4"), copy.ident(column))

    def test_numeric_limits_and_valid_empty_values(self):
        check = copy.verify_copy.valid
        times = {"2026-03-02": "", "2026-03-03": "23:59", "unknown": "private"}
        self.assertTrue(check("coach_groups.training_date_times", times, {"2026-03-03": "23:59"}, {}, "key", None))
        self.assertFalse(check("coach_groups.training_date_times", times, {}, {}, "key", None))
        for path, old, new in (("team_discount_configs.team_group", 0, 0),
                               ("club_matches.team_groups", [0, 2015], [0, 2015]),
                               ("partner_discounts.theme_color", "", None),
                               ("club_matches.max_spots", 888123456, 200),
                               ("club_matches.home_score", 888123456, 999),
                               ("players.remaining_training_credits", 888123456, 999999)):
            self.assertTrue(check(path, old, new, {}, "key", None), path)
            if old != new:
                self.assertFalse(check(path, old, old, {}, "key", None), path)
        for table, columns in copy.RULES.items():
            for column, (ty, rule) in columns.items():
                if ty in ("int4", "_int4") and rule == "keep" and table != "_prisma_migrations":
                    expr = copy.expression(table, column, ty, rule)
                    if column in ("run_month", "run_year"):
                        self.assertEqual(expr, copy.ident(column))
                    else:
                        self.assertRegex(expr, "least|row_number|pg_temp.team", table + "." + column)

    def test_discount_order_per_club_and_team(self):
        verify = copy.verify_copy
        rows = [dict(id=str(i), club_id=club, team_group=team, order=order)
                for i, (club, team, order) in enumerate([(1, 0, 888123456), (1, 0, -1), (2, 0, 7), (1, 2015, 9)])]
        self.assertEqual(verify.discount_positions(rows), {"0": 1, "1": 0, "2": 0, "3": 0})

    def test_age_and_unrelated_birthday(self):
        from datetime import date
        age = copy.verify_copy.age_on
        self.assertEqual(age(date(2012, 2, 29), date(2026, 2, 28)), 13)
        self.assertEqual(age(date(2012, 2, 29), date(2026, 3, 1)), 14)
        self.assertIsNone(age(date(2027, 1, 1), date(2026, 1, 1)))
        self.assertIn("gen_random_bytes", copy.functions())
        self.assertNotIn("player", copy.functions().split("FUNCTION pg_temp.birthday")[1].split("$$;")[0])

    def test_json_and_domain_exemptions(self):
        check = copy.verify_copy.json_valid
        self.assertTrue(check("document", {}, {"version": 1, "layout": {"version": 2}}, "key"))
        self.assertFalse(check("layout", {}, {"version": 2, "background": {"width": 888123456}}, "key"))
        self.assertTrue(check("details", {}, {"kind": "free", "enabled": True}, "key"))
        for value in ({"note": "Ivan"}, {"private": {"kind": "free"}}, {"kind": "custom"},
                      {"amount": "359881234567"}, {"amount": {"comment": "private"}}):
            self.assertFalse(check("details", {}, value, "key"))
        self.assertFalse(copy.verify_copy.valid("page_clicks.action", "custom", "custom", {}, "key", None))

    def test_numeric_domains_and_image_comment(self):
        check = copy.verify_copy.valid
        for path, value in (("players.team_group", 359881234), ("players.weight", 55),
                            ("players.weight", 359881234567), ("players.jersey_number", "99")):
            self.assertFalse(check(path, value, value, {}, "key", None))
        self.assertTrue(check("players.weight", 359881234567, 55, {}, "key", None))
        self.assertTrue(check("players.team_group", 2015, 2015, {}, "key", None))
        self.assertFalse(check("iris_payments.training_credits", 1000, 1000, {}, "key", None))
        self.assertFalse(check("training_sessions.training_duration_minutes", 1441, 1441, {}, "key", None))
        self.assertFalse(copy.verify_copy.json_valid("report", {}, {"teamGroup": 359881234}, "key"))
        comment = hashlib.sha256(b"key:original").hexdigest()
        jpeg = "\\x" + copy.JPEG[:2].hex() + "fffe0022" + comment + copy.JPEG[2:].hex()
        self.assertTrue(check("training_images.bytes", "", jpeg, {}, "key", None, "original"))
        self.assertFalse(check("training_images.bytes", "", jpeg, {}, "key", None, "different"))

    def test_audit_compares_counts_against_source(self):
        audit = copy.verify_copy
        schema = {"sent_messages": {"id": "uuid", "audience": "sent_message_audience",
                                     "recipient_count": "int4", "club_ids": "_uuid", "coach_group_ids": "_uuid"}}
        original = "12345678-9abc-4def-abcd-0123456789ab"
        row = dict(id=original, audience="coaches", recipient_count=1, club_ids=[original], coach_group_ids=[])
        mapped = audit.mapped("key", original)
        new = dict(row, id=mapped, club_ids=[mapped])
        before, after = {"sent_messages": [row]}, {"sent_messages": [new]}
        self.assertFalse(audit.compare(schema, before, after, "key", None))
        new["recipient_count"] = 0
        self.assertEqual(audit.compare(schema, before, after, "key", None), {"sent_messages.recipient_count": 1})

    def test_approved_rows_and_order(self):
        exports, loads = zip(*copy.transfers())
        self.assertTrue(all(" COPY " not in s and " FROM public." in s for s in exports))
        for query in exports:
            if "cron_job_runs" in query or "club_match_registrations" in query:
                self.assertIn("ORDER BY t.id", query)
            else:
                self.assertIn("ORDER BY random()", query)
        self.assertTrue(all(' ("' in s for s in loads))
        for table in ("_prisma_migrations", "admin_notifications", "player_notifications", "users"):
            self.assertNotIn(table, " ".join(exports))


class Publication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        self.output = self.path / "out"
        self.output.mkdir(mode=0o700)
        cleanup = patch.object(copy.restore, "cleanup")
        cleanup.start()
        self.addCleanup(cleanup.stop)
        self.argv = ["--output", str(self.output)]
        self.check_memory = make.check_memory
        memory = patch.object(make, "check_memory")
        self.memory = memory.start()
        self.addCleanup(memory.stop)

    def test_cli_disables_core_dumps(self):
        with patch.object(resource, "setrlimit") as limit, patch.object(sys, "argv", ["make-copy", "--help"]), \
                contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
            runpy.run_path(make.__file__, run_name="__main__")
        limit.assert_called_once_with(resource.RLIMIT_CORE, (0, 0))

    def test_memory_and_swap_before_fetch(self):
        check_memory = self.check_memory

        def read(path):
            return {"/proc/meminfo": f"MemAvailable: {available} kB\n",
                    "/proc/swaps": f"Filename Type Size Used Priority\n{swap}",
                    "/sys/block/zram0/backing_dev": backing}[str(path)]

        with patch.object(Path, "read_text", read), patch.object(Path, "exists", return_value=True):
            available, swap, backing = 4 * 1024**2, "", "none"
            check_memory()
            swap = "/dev/zram0 partition 200 1 -2\n"
            check_memory()
            backing = "/dev/sda1"
            with self.assertRaisesRegex(copy.Refusal, "disk backing"):
                check_memory()
            for swap in ("/dev/sda1 partition 200 0 -2\n", "/swapfile file 200 0 -2\n"):
                with self.assertRaisesRegex(copy.Refusal, "Disk swap"):
                    check_memory()
            available -= 1
            with self.assertRaisesRegex(copy.Refusal, "4 GiB"):
                check_memory()

    def test_run_checks_memory_before_fetch(self):
        self.memory.side_effect = copy.Refusal("Disk swap")
        with patch.object(copy.restore, "runtime", return_value=self.path), \
                patch.object(make, "fetch") as fetch, contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(make.run(self.argv), 1)
            self.memory.assert_called_once_with()
            fetch.assert_not_called()
            self.assertEqual(errors.getvalue(), "Disk swap\n")

    def test_fetch_errors(self):
        cases = [
            ("unlock", "Cannot open identity", "Check the password"),
            ("unlock", "Invalid identity", "The key file contains an invalid key."),
            ("unlock", "Invalid file mode", "Check the file type, owner and permissions."),
            ("authorize", "Invalid buckets", "Check the B2 bucket configuration."),
            ("authorize", "Invalid key rights", "incorrect permissions"),
            ("newest", "Future copy", "more than 10 minutes in the future"),
            ("newest", "Invalid size", "The copy size is invalid."),
            ("newest", "Small copy", "smaller than half the size of the previous copy"),
            ("newest", "Missing copy", "No daily copy"),
            ("newest", "Old copy", "26 hours"),
            ("authorize", "B2 error 401", "B2 refused authentication."),
            ("list_names", "B2 error 401", "B2 refused authentication."),
            ("download", "B2 error 401", "B2 refused authentication."),
            ("download", "B2 error 403", "B2 refused access."),
            ("download", "Decryption failed", "Cannot decrypt the copy"),
            ("authorize", "B2 request failed", "Cannot reach B2"),
            ("download", "Invalid download", "download is damaged"),
            ("download", "Insufficient temporary space", "Free at least 1 GiB"),
            ("download", "private URL", "Fetch and decrypt failed"),
        ]
        # Reconciliation reads the run record with the same function.
        read = copy.restore.read

        def reader(path):
            return {"buckets": {"daily": "private"}} if path.name == "reader.json" else read(path)

        with patch.object(copy.restore, "runtime", return_value=self.path), \
                patch.object(copy.restore, "read", reader), \
                patch.multiple(copy.restore, **{name: unittest.mock.DEFAULT for name in
                               ("authorize", "unlock", "newest", "download")}) as methods:
            methods["list_names"] = methods["authorize"].return_value.list_names
            for name, message, expected in cases:
                with self.subTest(stage=name, message=message), contextlib.redirect_stderr(io.StringIO()) as errors:
                    methods[name].side_effect = copy.restore.Error(message)
                    self.assertEqual(make.run(self.argv), 1)
                    methods[name].side_effect = None
                    self.assertIn(expected, errors.getvalue())
                    self.assertNotIn("private", errors.getvalue())

    def test_storage_refusal_is_specific(self):
        with patch.object(copy.restore, "runtime", return_value=self.path), \
                patch.object(make, "fetch") as fetch, \
                contextlib.redirect_stderr(io.StringIO()) as errors:
            fetch.side_effect = OSError(28, "private")
            self.assertEqual(make.run(self.argv), 1)
            self.assertEqual(errors.getvalue(), "Insufficient disk space for staging copy\n")

    def test_refuse_checkout_and_public_folder(self):
        self.output.chmod(0o700)
        (self.path / ".git").touch()
        with self.assertRaises(ValueError):
            make.output_folder(self.output)
        (self.path / ".git").unlink()
        self.output.chmod(0o755)
        with self.assertRaises(ValueError):
            make.output_folder(self.output)

    def test_recover_killed_copy(self):
        record = self.path / "staging-run.json"
        with patch.object(copy.restore, "runtime", return_value=self.path), \
                patch.object(copy.restore, "cleanup", side_effect=OSError):
            with self.assertRaises(OSError), make.workspace() as folder:
                (folder / "source").touch()
        self.assertTrue(record.exists())
        with patch.object(copy.restore, "runtime", return_value=self.path), \
                patch.object(copy.restore, "cleanup") as cleanup, make.workspace():
            cleanup.assert_called_once_with(copy.run_label(folder))
            self.assertFalse(folder.exists())

    def test_no_named_partial_file(self):
        checked = self.path / "checked"
        checked.touch()
        make.publish(checked, self.output / "test.dump",
                     cleanup=lambda: self.assertEqual(list(self.output.iterdir()), []))

    def test_atomic_private_no_replace(self):
        checked = self.path / "checked"
        checked.write_bytes(b"synthetic")
        path = self.output / "test.dump"
        make.publish(checked, path)
        self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
        checked.write_bytes(b"replacement")
        with self.assertRaises(ValueError):
            make.publish(checked, path)
        digest = hashlib.sha256(b"synthetic").hexdigest()
        self.assertEqual(path.read_bytes(), f"MYTEAM-STAGING-DATA v1\n{digest}\n9\nsynthetic".encode())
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
        self.assertEqual(errors.getvalue(), "Arguments failed\n")

    def test_check_only_runs_copy_without_publication(self):
        with patch.object(copy.restore, "runtime", return_value=self.path), \
                patch.object(make, "fetch") as fetch, patch.object(make, "make_copy", return_value=(None, {})) as run, \
                patch.object(make, "publish") as publish, contextlib.redirect_stdout(io.StringIO()) as stdout:
            self.assertEqual(make.run(self.argv + ["--check-only"]), 0)
            run.assert_called_once_with(fetch.return_value, fetch.call_args.args[0])
            publish.assert_not_called()
            self.assertEqual(stdout.getvalue(), "Pseudonymized copy checked\n")
            self.assertEqual(list(self.path.iterdir()), [self.output])
            self.assertEqual(list(self.output.iterdir()), [])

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
                stack.enter_context(patch.object(copy, "sql"))
                stack.enter_context(patch.object(copy.verify_copy, "audit", return_value={}))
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
                self.assertRegex(stderr.getvalue(), r"^[A-Za-z ]+ failed\n$")
                self.assertNotIn("marker", stderr.getvalue())
                self.assertEqual(active, [])
                self.assertEqual(list(self.path.iterdir()), [self.output])
                self.assertEqual(list(self.output.iterdir()), [])
