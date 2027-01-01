#!/usr/bin/python3 -I
"""Exercise the full copy pipeline with local migrations and synthetic data."""
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
import json
import hashlib
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import copydata as copy


REFERENCES = {
    "A": "coach_groups", "B": "players", "player_id": "players", "playerId": "players",
    "club_id": "clubs", "finance_club_id": "clubs", "coach_group_id": "coach_groups",
    "billing_coach_group_id": "coach_groups", "created_by_coach_group_id": "coach_groups",
    "group_id": "club_custom_training_groups", "custom_group_id": "club_custom_training_groups",
    "field_id": "fields", "training_field_id": "fields", "training_field_piece_ids": "field_pieces",
    "payment_log_id": "payment_logs", "payment_reference": "payment_logs", "match_id": "club_matches",
    "event_id": "limited_training_events", "message_id": "sent_messages", "discount_id": "partner_discounts",
    "training_session_id": "training_sessions", "cycle_id": "training_microcycles",
    "image_id": "training_images", "background_image_id": "training_images",
    "document_id": "training_plan_documents", "bug_report_id": "bug_reports",
    "created_by_user_id": "users", "updated_by_user_id": "users", "club_ids": "clubs",
    "coach_group_ids": "coach_groups", "custom_group_ids": "club_custom_training_groups",
    "scope_id": "coach_groups", "recurrence_id": "recurrence", "row_id": "row",
}
VALUES = {
    "date": "2026-03-02", "month": "2026-03", "time": "17:30", "color": "#123456",
    "currency": "EUR", "reminder": "overdue:2026-03", "scope-type": "coachGroup",
    "event": "match", "mode": "paid", "grant": "paid", "finance": "revenue", "reason": "other",
}
PHONE = "+359000111222"


def reference(table, column):
    if column == "category_id":
        return "club_finance_categories" if table == "club_finance_entries" else "training_plan_categories"
    if column == "payment_id":
        return table.replace("_grants", "_payments").replace("_payment_months", "_payments")
    return REFERENCES.get(column, table)


def structured(ids, table, rule):
    if rule == "action":
        return copy.ACTIONS[table].split()[0]
    if rule in VALUES:
        return VALUES[rule]
    if rule in copy.FIXED:
        return copy.FIXED[rule].split()[0]
    return {
        "scope": "coach_group:" + ids["coach_groups"],
        "occurrence": ids["training_sessions"],
        "group": "custom:" + ids["club_custom_training_groups"],
        "job": "monthly_status_rollover:" + ids["clubs"],
        "origin": f"{ids['training_microcycles']}/custom:{ids['club_custom_training_groups']}/{ids['row']}",
    }[rule]


def data(ids, rule, marker):
    selection = dict(trainingFieldId=ids["fields"], trainingFieldPieceIds=[ids["field_pieces"]])
    activity = [dict(**{"from": "2026-03", "until": None, "billingStart": True})]
    report = dict(id=ids["player_report_archives"], fullName=marker, reportActivity=activity,
                  teamGroup=3, paymentWorkflow="calendar_month", firstBillingMonth="2026-03-01",
                  paymentLogs=[dict(id=ids["archived_log"], paidFor="2026-03-02", paidAt="2026-03-02",
                                    amount="50.00", currency="EUR")], paymentWaivers=[])
    image = f"/api/admin/clubs/{ids['clubs']}/training-plans/images/{ids['training_images']}"
    document = dict(sections=[dict(drawing=dict(sourceId=ids["training_plans"],
                                                 layout=dict(background=dict(src=image))))])
    values = {
        "json:times": {"2026-03-02": "17:30"}, "json:fields": {"2026-03-02": selection},
        "json:recurrences": [dict(selection, weekday=1, id=ids["recurrence"], trainingTime="17:30",
                                  trainingDurationMinutes=60, excludedDates=[])],
        "json:activity": activity, "json:report": report, "json:paid": ["2026-03-02T00:00:00.000Z"],
        "json:details": dict(amount="50.00", effectiveMonth="2026-03", enabled=True, kind="trial",
                             paymentId=ids["club_subscription_payments"], note=marker, billingMode="monthly"),
        "json:request": dict(months=["2026-03"], note=marker, expectedTotal="50.00", paidOn="2026-03-02"),
        "json:cycle": dict(version=2, rows=[dict(id=ids["row"], cells=[marker]*5)]),
        "json:layout": dict(version=2, background=dict(src=image)), "json:document": document,
    }
    value = values[rule]
    if isinstance(value, dict):
        value["unknown"] = marker
    elif isinstance(value[0], dict):
        value[0]["unknown"] = marker
    else:
        value.append(marker)
    return copy.quote(json.dumps(value)) + "::jsonb"


def plant(container):
    ids = {table: str(uuid.uuid4()) for table in (*copy.RULES, "recurrence", "row", "archived_log")}
    markers = set()
    stmts = ["BEGIN; SET LOCAL session_replication_role=replica;"]
    repair = []
    for table, columns in copy.RULES.items():
        fields = {}
        for column, (ty, rule) in columns.items():
            name = copy.ident(column)
            marker = "M" + secrets.token_hex(7)
            if ty in ("uuid", "_uuid"):
                value = copy.quote(ids[reference(table, column)]) + "::uuid"
                fields[name] = "ARRAY[" + value + "]" if ty == "_uuid" else value
            elif rule in ("billing", "grant", "mode", "event", "category", "finance", "currency"):
                fields[name] = copy.quote(structured(ids, table, rule))
            elif ty == "bytea":
                markers.add(marker)
                fields[name] = f"decode('ffd8ff{marker.encode().hex()}','hex')"
            elif ty == "jsonb":
                markers.add(marker)
                fields[name] = data(ids, rule, marker) if rule.startswith("json:") else copy.quote(json.dumps({"unknown": marker}))
            elif ty == "_text" or ty.startswith(("text", "varchar")):
                if table == "_prisma_migrations" and column in ("migration_name", "checksum"):
                    continue
                if ty.startswith("varchar"):
                    marker = marker[:int(ty[8:-1])]
                if rule == "phone":
                    marker = PHONE + str(secrets.randbelow(10000000))
                markers.add(marker)
                fields[name] = f"ARRAY['{marker}']" if ty == "_text" else copy.quote(marker)
                if (table, column) in copy.OPEN_INPUT:
                    continue
                if rule in (*copy.PATTERNS, *copy.FIXED, "action", "dates", "fields"):
                    if ty == "_text":
                        value = "ARRAY['rank']" if rule == "fields" else "ARRAY['2026-03-02']"
                    else:
                        value = copy.quote(structured(ids, table, rule))
                    repair.append(f"UPDATE {copy.ident(table)} SET {name}={value};")
            elif ty == "_int4":
                fields[name] = "ARRAY[1,2]"
            elif ty.startswith("numeric") and column not in ("yearly", "lifetime"):
                fields[name] = "50"
            elif ty == "date":
                fields[name] = "'2011-03-02'" if column == "birth_date" else "'2026-03-02'"
            elif ty.startswith("timestamp"):
                fields[name] = "'2026-03-02'"
            elif ty == "int4":
                fields[name] = "888123456" if table == "team_discount_configs" and column == "order" else "1"
            elif ty == "int8":
                fields[name] = "987654321"
            elif ty == "bool":
                fields[name] = "false"
            elif ty == "sent_message_audience":
                fields[name] = "'players'"
            elif ty == "bug_report_reporter":
                fields[name] = "'admin'"
        if table == "_prisma_migrations":
            stmts.append(f"""UPDATE _prisma_migrations SET logs={fields['"logs"']},
                          id=gen_random_uuid();""")
            continue
        if table == "club_subscriptions":
            fields['"trial_end_date"'] = "NULL"
            repair = [s for s in repair if 'SET "trial_end_date"' not in s]
        if table == "club_matches":
            fields['"max_spots"'] = "NULL"
        if table == "facebook_connect_attempts":
            fields['"status"'] = "'pending'"
        if table == "facebook_birthday_posts":
            fields['"status"'] = "'published'"
        if table == "players":
            fields['"weight"'] = "50"
        if table == "users":
            fields['"roles"'] = """ARRAY['coach'::"UserRole"]"""
        stmts.append(f"INSERT INTO {copy.ident(table)} ({','.join(fields)}) VALUES ({','.join(fields.values())});")
    copy.sql(container, "\n".join(stmts + ["COMMIT;"]))
    # Probe every column, including constrained values and migration metadata.
    # Roll back the deliberately invalid data before building the restorable fixture.
    probe = ["""BEGIN; SET LOCAL session_replication_role=replica;
        DO $$ DECLARE c record; BEGIN
        FOR c IN SELECT conrelid::regclass AS tab, conname FROM pg_constraint
                 WHERE connamespace='public'::regnamespace AND contype='c' LOOP
            EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.tab,c.conname);
        END LOOP; END $$;"""]
    restricted = []
    for table, columns in copy.RULES.items():
        assignments = []
        for column, (ty, rule) in columns.items():
            if not ty.startswith(("text", "varchar", "_", "jsonb", "bytea")):
                continue
            marker = "M" + secrets.token_hex(7)
            if ty.startswith("varchar"):
                marker = marker[:int(ty[8:-1])]
            value = copy.quote(marker)
            if ty == "bytea":
                value = f"decode('{marker.encode().hex()}','hex')"
            elif ty == "jsonb":
                value = f"to_jsonb({value}::text)"
            elif ty == "_text":
                value = f"ARRAY[{value}]"
            elif ty == "_uuid":
                marker = str(uuid.uuid4())
                value = f"ARRAY['{marker}'::uuid]"
            elif ty == "_int4":
                value = f"ARRAY[{secrets.randbelow(1000000000)+1000000000}]"
                marker = None
            elif ty == "_UserRole":
                value = """ARRAY['coach'::"UserRole"]"""
                marker = None
            if marker:
                markers.add(marker)
            assignments.append(f"{copy.ident(column)}={value}")
            if rule in (*copy.FIXED, *copy.PATTERNS, "action", "dates", "fields", "migration"):
                restricted.append(f"SELECT 1 / (EXISTS (SELECT FROM {copy.ident(table)} WHERE "
                                  f"{copy.invalid(table, column, rule)}))::int;")
        if assignments:
            probe.append(f"UPDATE {copy.ident(table)} SET {','.join(assignments)} "
                         f"WHERE ctid=(SELECT ctid FROM {copy.ident(table)} LIMIT 1);")
    copy.sql(container, "\n".join(probe + restricted + ["ROLLBACK;"]))
    markers.update(copy.sql(container, "SELECT id FROM _prisma_migrations").removesuffix("\n").split("\n"))
    return ids, markers, repair


def envelope(payload):
    digest = hashlib.sha256(payload).hexdigest()
    return f"MYTEAM-STAGING-DATA v1\n{digest}\n{len(payload)}\n".encode() + payload


def install_tools(container):
    # Copy only the runtime and the seed's explicit dependencies. No project environment files.
    root = copy.ROOT
    node = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip())
    with subprocess.Popen(["podman", "exec", "-i", container, "tar", "-x", "-C", "/tmp"],
                          stdin=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        with tarfile.open(fileobj=proc.stdin, mode="w|") as archive:
            archive.add(node, "node")
            atomic = Path("/usr/lib/libatomic.so.1")
            if atomic.exists():
                archive.add(atomic.resolve(), "libatomic.so.1")
            for name in ("deploy/vps/myteam-staging-load", "scripts/seed-synthetic.mjs",
                         "scripts/ci/testDatabaseGuard.mjs", "e2e/fixtures.mjs",
                         "node_modules/@prisma/client", "node_modules/.prisma/client"):
                archive.add(root / name, name)
            for migration in copy.MIGRATIONS.glob("*/migration.sql"):
                archive.add(migration, migration.relative_to(root))
        proc.stdin.close()
        copy.require(proc.wait() == 0)


def load_test(container, output, raw):
    secret = secrets.token_hex(24)
    copy.sql(container, f"ALTER ROLE myteam_staging PASSWORD '{secret}';")
    address = f"postgresql://myteam_staging:{secret}@127.0.0.1:5432/myteam_staging?sslmode=disable"
    env = {**os.environ, "APP_ENV": "staging", "DIRECT_URL": address,
           "DATABASE_URL": address + "&connection_limit=4"}
    cmd = ["podman", "exec", "-i", "-w", "/tmp", "--env", "APP_ENV", "--env", "DATABASE_URL",
           "--env", "DIRECT_URL", container]

    def run(args, data=b"", success=True, status=None, **overrides):
        options = ["--env", "PGPASSWORD"] if "PGPASSWORD" in overrides else []
        result = subprocess.run(cmd[:-1] + options + [container] + args, input=data, capture_output=True,
                                env={**env, **overrides}, timeout=90)
        copy.require((result.returncode == 0) == success)
        if status is not None and (result.returncode != status or result.stderr or result.stdout):
            raise copy.Refusal(f"Expected silent load failure at stage {status}, got exit {result.returncode}")
        return result.stdout.strip()

    def query(sql):
        return run(["psql", "-XqAt", "-h", "127.0.0.1", "-U", "myteam_staging", "-d", "myteam_staging",
                    "-v", "ON_ERROR_STOP=1"], sql.encode(), PGPASSWORD=secret)

    def load(data, success=False, **overrides):
        run(["/bin/bash", "deploy/vps/myteam-staging-load"], data, success, **overrides)

    checked = envelope(output.read_bytes())
    query("CREATE TABLE sentinel(n int); INSERT INTO sentinel VALUES (7);")
    load(raw, status=22)
    load(envelope(raw))
    load(checked[:-1], status=22)
    load(envelope(output.read_bytes()[:-100]), status=23)
    load(checked, APP_ENV="production", status=21)
    load(checked, DATABASE_URL=address.replace(secret, secrets.token_hex(24)) + "&connection_limit=4")
    wrong = address.replace(secret, secrets.token_hex(24))
    load(checked, DIRECT_URL=wrong, DATABASE_URL=wrong + "&connection_limit=4")
    copy.require(query("SELECT n FROM sentinel") == b"7")
    load(checked, True)
    copy.require(query("SELECT action FROM page_clicks") == b"unknown")
    copy.require(query("SELECT count(*) FROM partner_discounts WHERE theme_color IS NOT NULL") == b"0")
    before = query("SELECT id FROM players ORDER BY id")
    copy.require(before)
    def dump():
        return run(["pg_dump", "-Fc", "-h", "127.0.0.1", "-U", "myteam_staging",
                    "myteam_staging"], PGPASSWORD=secret)

    for table in ("players", "clubs"):
        query("TRUNCATE " + table + " CASCADE")
        load(envelope(dump()), status=25)
        copy.require(query("SELECT count(*) FROM " + table) == b"0")
        load(checked, True)
    query("UPDATE partner_discounts SET code='raw'")
    load(envelope(dump()), status=25)
    copy.require(query("SELECT code FROM partner_discounts") == b"raw")
    query("UPDATE partner_discounts SET code='DEMO123456789abc'")
    query("UPDATE _prisma_migrations SET migration_name='future' WHERE id=(SELECT min(id) FROM _prisma_migrations)")
    load(envelope(dump()), status=25)
    copy.require(query("SELECT id FROM players ORDER BY id") == before)
    copy.require(query("SELECT count(*) FROM _prisma_migrations WHERE migration_name='future'") == b"1")
    load(checked, True)
    copy.require(query("SELECT id FROM players ORDER BY id") == before)
    run(["/bin/bash", "deploy/vps/myteam-staging-load", "clean"])
    copy.require(query("SELECT count(*) FROM _prisma_migrations") != b"0")
    copy.require(query("SELECT count(*) FROM page_clicks") == b"0")
    copy.require(query("SELECT count(*) FROM partner_discounts") == b"0")
    run(["/bin/bash", "-c", "LD_LIBRARY_PATH=/tmp exec ./node scripts/seed-synthetic.mjs"])
    copy.require(query("SELECT count(*) FROM players") == b"3")
    copy.require(query("SELECT count(*) FROM page_clicks") == b"0")
    copy.require(query("SELECT count(*) FROM partner_discounts") == b"0")
    print("TCP load, refusal, rollback, repeat and seed passed", flush=True)


def role_test(container, output, ids, markers):
    cmd = ["podman", "exec", "-i", container]
    connect = ["-h", "/tmp", "-U", "myteam_staging", "-d", "probe"]
    with output.open("rb") as file:
        script = copy.restore.command(cmd + ["pg_restore", "--no-owner", "--no-privileges", "-f", "-"],
                                      stdin=file, capture=True)
    prefix = b"BEGIN; DROP EXTENSION IF EXISTS pgcrypto; DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n"
    command = cmd + ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"] + connect
    subprocess.run(command, input=b"CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE TABLE sentinel(n int);",
                   capture_output=True, check=True)
    failure = subprocess.run(command, input=prefix + script + b"\nSELECT 1/0; COMMIT;\n", capture_output=True)
    copy.require(failure.returncode != 0)
    before = subprocess.run(command, input=b"SELECT count(*) FROM sentinel;", capture_output=True, check=True)
    copy.require(before.stdout.strip() == b"0")
    result = subprocess.run(command, input=prefix + script + b"\nCOMMIT;\n", capture_output=True)
    copy.require(result.returncode == 0)
    rows = " UNION ALL ".join(f"SELECT to_jsonb(t)::text FROM {copy.ident(t)} t" for t in copy.RULES)
    result = subprocess.run(command, input=rows.encode(), capture_output=True, check=True)
    data = result.stdout.decode().lower()
    for value in (*ids.values(), *markers, PHONE, '"unknown":'):
        copy.require(value.lower() not in data and value.encode().hex() not in data)


def realistic(db, key):
    fixture = (copy.HERE / 'realistic.sql').read_text().replace("FIXTURE_JPEG", copy.JPEG.hex())
    result = copy.sql(db, f"""SET myteam.key='{key}'; SET myteam.verify='off';
        {copy.functions()} {fixture}
        SELECT count(*) FROM roster r JOIN players p ON p.id=r.player
        WHERE n=1 AND i IN (1,2) AND p.full_name=pg_temp.candidate(p.full_name,p.id,0)""")
    copy.require(result.removesuffix("\n").split("\n")[-1] == "2")


def check_realistic(db):
    checks = {
        "optional times": ("SELECT count(*) FROM clubs WHERE training_time IS NULL", "2"),
        "untimed sessions": ("""SELECT count(*) FROM coach_groups
            WHERE training_date_times='{"2026-03-03":"23:59"}'""", "3"),
        "empty color": ("SELECT count(*) FROM partner_discounts WHERE theme_color IS NULL", "1"),
        "whole club order": ("""SELECT count(*) FROM team_discount_configs d
            JOIN partner_discounts p ON p.id=d.discount_id WHERE d.team_group=0
            AND d."order"=CASE WHEN p.theme_color IS NULL THEN 1 ELSE 0 END""", "6"),
        "match limits": ("""SELECT count(*) FROM club_matches WHERE team_groups=ARRAY[0,2015]
            AND home_score=0 AND away_score=999 AND max_spots=200 AND duration_minutes=1440""", "3"),
        "bounded sort": ("SELECT count(*) FROM club_finance_categories WHERE sort_order=999999", "3"),
        "bounded credits": ("SELECT count(*) FROM players WHERE team_group=9999 AND remaining_training_credits=999999", "3"),
        "reserved names": ("""SELECT count(*) FROM players WHERE full_name ~* '(^| )(Иван|Демо|Клуб|Отбор)( |$)'""", "0"),
        "distinct names": ("SELECT count(*), count(DISTINCT full_name), count(DISTINCT club_id) FROM players", "2605|2605|3"),
        "payment recorders": ("""SELECT count(DISTINCT recorded_by),count(*) FROM payment_logs
            WHERE recorded_by IN ('admin','member','irispay')""", "3|300"),
        "club and team scopes": ("""SELECT count(*) FROM training_sessions
            WHERE scope_key IN ('club','team_group:2015')""", "6"),
        "private documents": ("""SELECT count(*) FROM training_plan_documents
            WHERE origin_key='private' AND owner_id LIKE 'coach-group:%'""", "3"),
        "coach actors": ("""SELECT count(*) FROM training_notes WHERE created_by_user_id LIKE 'coach-group:%'""", "6"),
        "waiver roles": ("SELECT count(DISTINCT created_by) FROM payment_waivers WHERE created_by IN ('admin','coach')", "2"),
        "legacy job": ("SELECT count(*) FROM cron_job_runs WHERE job_name='monthly_status_rollover'", "1"),
        "birthday histories": ("SELECT count(*) FROM admin_notifications", "0"),
        "player histories": ("SELECT count(*) FROM player_notifications", "0"),
        "deleted recipients": ("SELECT count(*) FROM sent_message_recipients WHERE player_id IS NULL AND player_name <> ''", "6"),
        "archived recipients": ("""SELECT count(*) FROM sent_message_recipients r JOIN sent_messages m ON m.id=r.message_id
          JOIN player_report_archives a ON a.club_id=m.club_ids[1] AND a.report->>'fullName'=r.player_name
          WHERE r.player_id IS NULL""", "3"),
        "coaches": ("SELECT count(*) FROM sent_messages WHERE audience='coaches' AND recipient_count=1", "3"),
        "free grants": ("SELECT count(*) FROM club_training_plan_changes WHERE details->>'kind'='free'", "3"),
        "partners": ("SELECT count(*) FROM partner_discounts d JOIN partner_discount_usage u ON d.name=u.partner", "1"),
        "actions": ("SELECT count(*) FROM page_clicks WHERE action IN ('chatbot_cta_form','unknown')", "2"),
        "birthday entropy": ("SELECT count(DISTINCT birth_date)>100 FROM players", "t"),
        "weight": ("SELECT count(*) FROM players WHERE weight BETWEEN 20 AND 90", "4"),
        "clean metadata": ("""SELECT to_regclass('other.contact') IS NULL AND
          col_description('players'::regclass,(SELECT attnum FROM pg_attribute WHERE attrelid='players'::regclass
            AND attname='full_name')) IS NULL AND NOT EXISTS (SELECT FROM pg_largeobject_metadata)
          AND NOT EXISTS (SELECT FROM pg_enum WHERE enumlabel='extra_label')""", "t"),
        "queue": ("SELECT min(id),max(id),count(*) FROM cron_job_runs", "1|4|4"),
        "next queue id": ("SELECT nextval(pg_get_serial_sequence('cron_job_runs','id'))", "5"),
        "registration queue": ("SELECT min(id),max(id),count(*) FROM club_match_registrations", "1|3|3"),
        "historical difference": ("""SELECT count(*) FROM club_subscription_payments p
          JOIN club_subscription_payment_months m ON p.id=m.payment_id WHERE p.total-m.amount=49""", "3"),
    }
    results = copy.sql(db, ";\n".join(query for query, _ in checks.values()) + ";").removesuffix("\n").split("\n")
    copy.require(len(results) == len(checks))
    for (label, (_, expected)), actual in zip(checks.items(), results):
        if actual != expected:
            raise copy.Refusal("Realistic check failed " + label)


def exercise(kind):
    start = time.monotonic()
    label = "myteam.restore.run=" + secrets.token_hex(24)
    if kind == "markers":
        # Only the disposable source container accepts TCP. Keep the copy restores socket-only.
        start_db = copy.restore.START
        copy.restore.START = start_db.replace("-A trust", "--auth-local=trust --auth-host=scram-sha-256").replace(
            "-h ''", "-h 127.0.0.1")
    with tempfile.TemporaryDirectory(dir=copy.restore.runtime()) as path:
        folder = Path(path)
        with copy.restore.container("synthetic", copy.restore.IMAGE, label) as db, ThreadPoolExecutor(2) as tools:
            if kind == "markers":
                copy.restore.START = start_db
                installed = tools.submit(install_tools, db)
                role = (copy.ROOT / "deploy/vps/staging.sql").read_text().replace("\\password myteam_staging", "")
                copy.sql(db, role + "\nCREATE DATABASE probe OWNER myteam_staging;")
            copy.migrate(db)
            key = copy.new_key()
            if kind in ("realistic", "large"):
                realistic(db, key)
                if kind == "large":
                    copy.sql(db, "INSERT INTO page_clicks(action) SELECT 'page_visit' FROM generate_series(1,106000)")
            else:
                ids, markers, repair = plant(db)
                try:
                    copy.transform(db, key)
                except copy.Refusal as error:
                    copy.require("Source check failed" in str(error) and "training_time time" in str(error))
                    copy.require("payment_logs.recorded_by recorder 1" in str(error))
                    copy.require(all(marker not in str(error) for marker in markers))
                    print("Restricted fields refused")
                else:
                    raise ValueError("Invalid text accepted")
                copy.sql(db, "BEGIN; SET LOCAL session_replication_role=replica;\n" + "\n".join(repair) + "\nCOMMIT;")
            source = folder / "source.dump"
            copy.dump(db, source)
            if kind == "markers":
                raw = source.read_bytes()
            print(kind, "synthetic database", round(time.monotonic()-start, 1), flush=True)
            verify = copy.verify
            audit = copy.verify_copy.audit

            def checked_audit(*args):
                return audit(*args, probe=kind == "markers")

            def checked_copy(container, *args):
                verify(container, *args)
                if kind in ("realistic", "large"):
                    check_realistic(container)

            with patch.object(copy, "new_key", return_value=key), patch.object(copy, "verify", checked_copy), \
                    patch.object(copy.verify_copy, "audit", checked_audit):
                output, counts = copy.make_copy(source, folder)
            print(kind, "checked copy", len(counts), "tables", round(time.monotonic()-start, 1), flush=True)
            if kind == "large":
                copy.require(counts["page_clicks"] == 106002)
                print("Restored rows", sum(counts.values()), flush=True)
            if kind == "markers":
                installed.result()
                role = tools.submit(role_test, db, output, ids, markers)
                load_test(db, output, raw)
                role.result()
            print(kind, "checks", round(time.monotonic()-start, 1), flush=True)


def main():
    if sys.argv[1:] == ["--large"]:
        exercise("large")
        return
    copy.require(not sys.argv[1:])
    start = time.monotonic()
    with ProcessPoolExecutor(max_workers=2) as pool:
        list(pool.map(exercise, ("markers", "realistic")))
    print("Both rehearsals", round(time.monotonic()-start, 1))


if __name__ == "__main__":
    try:
        main()
    except copy.Refusal as error:
        sys.exit(str(error))
    except (Exception, KeyboardInterrupt):
        sys.exit("Rehearsal failed")
