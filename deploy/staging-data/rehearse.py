#!/usr/bin/python3 -I
"""Exercise the full copy pipeline with local migrations and synthetic data."""
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
import uuid

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import copydata as copy

MIGRATION_TABLE = """CREATE TABLE _prisma_migrations(
 id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz,
 migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
 started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count int NOT NULL DEFAULT 0);"""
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


def migrate(container):
    statements = [MIGRATION_TABLE]
    for name, checksum in copy.migrations().items():
        statements.append((copy.MIGRATIONS / name / "migration.sql").read_text())
        statements.append(f"""INSERT INTO _prisma_migrations(id,checksum,finished_at,migration_name,applied_steps_count)
                            VALUES(gen_random_uuid(),'{checksum}',now(),'{name}',1);""")
    copy.sql(container, "\n".join(statements))
    copy.inspect(container)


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
                fields[name] = "1"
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
    markers.update(copy.sql(container, "SELECT id FROM _prisma_migrations").splitlines())
    return ids, markers, repair


def role_test(container, output, ids, markers):
    role = (copy.ROOT / "deploy/vps/staging.sql").read_text().replace("\\password myteam_staging", "")
    copy.sql(container, role)
    cmd = ["podman", "exec", "-i", container]
    connect = ["-h", "/tmp", "-U", "myteam_staging", "-d", "myteam_staging"]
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


def main():
    start = time.monotonic()
    label = "myteam.restore.run=" + secrets.token_hex(24)
    with tempfile.TemporaryDirectory(dir=copy.restore.runtime()) as path:
        folder = Path(path)
        with copy.restore.container("synthetic", copy.restore.IMAGE, label) as db:
            migrate(db)
            ids, markers, repair = plant(db)
            try:
                copy.transform(db, secrets.token_hex(32))
            except ValueError:
                print("Restricted fields refused")
            else:
                raise ValueError("Invalid text accepted")
            copy.sql(db, "BEGIN; SET LOCAL session_replication_role=replica;\n" + "\n".join(repair) + "\nCOMMIT;")
            source = folder / "source.dump"
            copy.dump(db, source)
            print("Synthetic database", round(time.monotonic()-start, 1))
            output, counts = copy.make_copy(source, folder)
            print("Checked copy", len(counts), "tables", round(time.monotonic()-start, 1))
            role_test(db, output, ids, markers)
            print("Role and leak checks", round(time.monotonic()-start, 1))


if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit("Rehearsal failed")
