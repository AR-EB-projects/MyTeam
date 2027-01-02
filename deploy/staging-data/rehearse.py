#!/usr/bin/python3 -I
"""Exercise the full copy pipeline with local migrations and synthetic data."""
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
import io
import json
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


def prepare_load(container, folder):
    install_tools(container)
    # The prepared database was cloned before planting the full source fixture.
    copy.sql((container, "prepared"), f"""
        INSERT INTO clubs(name) VALUES ('Клуб 0123456789ab');
        INSERT INTO players(club_id,full_name,updated_at)
            SELECT id,'Иван Фиктанов',now() FROM clubs;
        INSERT INTO users(roles,password) VALUES
            ('{{admin}}','synthetic'), ('{{coach}}','synthetic');
        INSERT INTO page_clicks(action) VALUES ('unknown');
        INSERT INTO partner_discounts(name,code,logo_url,updated_at)
            VALUES ('Партньор 0123456789ab','DEMO0123456789ab',{copy.quote(copy.IMAGE)},now());""")
    output = folder / "prepared.dump"
    copy.dump(container, output, "prepared")
    return output


def load_test(container, output, source):
    secret = secrets.token_hex(24)
    copy.sql(container, f"ALTER ROLE myteam_staging PASSWORD '{secret}';")
    address = f"postgresql://myteam_staging:{secret}@127.0.0.1:5432/myteam_staging?sslmode=disable"
    env = {**os.environ, "APP_ENV": "staging", "DIRECT_URL": address,
           "DATABASE_URL": address + "&connection_limit=4", "PGPASSWORD": secret,
           "WRONG_URL": address.replace(secret, secrets.token_hex(24))}
    # One exec keeps the individual loader invocations and the TCP connection tests
    # inside the isolated container. Only the two synthetic dumps cross stdin.
    script = r"""
set -eu
umask 077
tar -xf -
query() {
    psql -XqAt -h 127.0.0.1 -U myteam_staging -d myteam_staging -v ON_ERROR_STOP=1 -c "$1"
}
envelope() {
    local sum
    sum=$(sha256sum "$1")
    printf 'MYTEAM-STAGING-DATA v1\n%s\n%s\n' "${sum%% *}" "$(stat -c%s "$1")"
    cat "$1"
}
load() {
    local rc=0
    bash deploy/vps/myteam-staging-load < "$1" > stdout 2> stderr || rc=$?
    if [[ $2 == failure ]]; then
        [[ $rc != 0 ]]
    else
        [[ $rc == "$2" && ! -s stdout && ! -s stderr ]]
    fi
}
reject_current() {
    pg_dump -Fc -h 127.0.0.1 -U myteam_staging myteam_staging > current
    envelope current > rejected
    load rejected 25
}
envelope prepared > checked
query "CREATE TABLE sentinel(n int); INSERT INTO sentinel VALUES (7);"
head -c -1 checked > short
load short 22
head -c -100 prepared > damaged
envelope damaged > invalid
load invalid 23
APP_ENV=production load checked 21
DATABASE_URL="$WRONG_URL&connection_limit=4" load checked failure
DIRECT_URL="$WRONG_URL" DATABASE_URL="$WRONG_URL&connection_limit=4" load checked failure
load raw 22
envelope raw > wrapped
load wrapped failure
[[ $(query 'SELECT n FROM sentinel') == 7 ]]
load checked 0
[[ $(query 'SELECT action FROM page_clicks;
    SELECT count(*) FROM partner_discounts WHERE theme_color IS NOT NULL') == $'unknown\n0' ]]
players='SELECT id FROM players ORDER BY id'
before=$(query "$players")
[[ -n $before ]]
for table in players clubs; do
    query "TRUNCATE $table CASCADE"
    reject_current
    [[ $(query "SELECT count(*) FROM $table") == 0 ]]
    load checked 0
done
query "UPDATE partner_discounts SET code='raw'"
reject_current
[[ $(query 'SELECT code FROM partner_discounts') == raw ]]
query "UPDATE partner_discounts SET code='DEMO123456789abc';
    UPDATE _prisma_migrations SET migration_name='future' WHERE id=(SELECT min(id) FROM _prisma_migrations)"
reject_current
[[ $(query "$players") == "$before" ]]
[[ $(query "SELECT count(*) FROM _prisma_migrations WHERE migration_name='future'") == 1 ]]
load checked 0
[[ $(query "$players") == "$before" ]]
bash deploy/vps/myteam-staging-load clean
[[ $(query 'SELECT count(*) FROM _prisma_migrations') != 0 ]]
empty='SELECT count(*) FROM page_clicks; SELECT count(*) FROM partner_discounts'
[[ $(query "$empty") == $'0\n0' ]]
LD_LIBRARY_PATH=/tmp ./node scripts/seed-synthetic.mjs
[[ $(query "SELECT count(*) FROM players; $empty") == $'3\n0\n0' ]]
"""
    cmd = ["podman", "exec", "-i", "-w", "/tmp"]
    for name in ("APP_ENV", "DATABASE_URL", "DIRECT_URL", "PGPASSWORD", "WRONG_URL"):
        cmd.extend(["--env", name])
    with tempfile.TemporaryFile() as payload:
        with tarfile.open(fileobj=payload, mode="w") as archive:
            archive.add(output, "prepared")
            raw = tarfile.TarInfo("raw")
            raw.size = len(source)
            archive.addfile(raw, io.BytesIO(source))
        payload.seek(0)
        result = subprocess.run(cmd + [container, "bash", "-ec", script], stdin=payload,
                                env=env, capture_output=True, timeout=90)
    if result.returncode:
        raise copy.Refusal(f"TCP tests failed with exit {result.returncode}")
    print("TCP load, refusal, rollback, repeat and seed passed", flush=True)


def role_test(container, output, ids, markers):
    rows = " UNION ALL ".join(f"SELECT to_jsonb(t)::text FROM {copy.ident(t)} t" for t in copy.RULES)
    script = """
set -eu
psql_probe() {
    psql -XqAt -v ON_ERROR_STOP=1 -h /tmp -U myteam_staging -d probe "$@"
}
pg_restore --no-owner --no-privileges -f /tmp/probe.sql
psql_probe -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE TABLE sentinel(n int);'
restore() {
    printf 'BEGIN; DROP EXTENSION IF EXISTS pgcrypto; DROP SCHEMA public CASCADE; CREATE SCHEMA public;\n'
    cat /tmp/probe.sql
    printf '\n%s\n' "$1"
}
if restore 'SELECT 1/0; COMMIT;' | psql_probe; then exit 1; fi
[[ $(psql_probe -c 'SELECT count(*) FROM sentinel') == 0 ]]
restore 'COMMIT;' | psql_probe
psql_probe -c "$1"
"""
    cmd = ["podman", "exec", "-i", container, "bash", "-ec", script, "probe", rows]
    with output.open("rb") as file:
        data = copy.restore.command(cmd, stdin=file, capture=True).decode().lower()
    for value in (*ids.values(), *markers, PHONE, '"unknown":'):
        copy.require(value.lower() not in data and value.encode().hex() not in data)


def backup_shape(db):
    updates = [f"UPDATE _prisma_migrations SET checksum='{copy.crlf_checksum(name)}' "
               f"WHERE migration_name={copy.quote(name)}" for name in list(copy.migrations())[:11]]
    drops = ", ".join(f"DROP COLUMN {copy.ident(name)}" for name in copy.SOURCE_COLUMNS)
    copy.sql(db, f"""{';'.join(updates)};
        INSERT INTO _prisma_migrations(id, checksum, migration_name, started_at, rolled_back_at, applied_steps_count)
        SELECT gen_random_uuid(), repeat('0', 64), migration_name,
               finished_at - (n+1)*interval '1 minute', finished_at - n*interval '1 minute', 0
        FROM (SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY migration_name LIMIT 1) m
        CROSS JOIN generate_series(1,2) AS attempts(n);
        ALTER TABLE players {drops};""")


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
        "match limits": ("""SELECT count(*) FROM club_matches WHERE
            (team_groups=ARRAY[0,2015] OR team_groups=ARRAY[0,1,9999,2] OR team_groups IS NULL)
            AND home_score=0 AND away_score=999 AND max_spots=200 AND duration_minutes=1440""", "3"),
        "group collisions": ("""SELECT count(*) FROM team_discount_configs
            WHERE team_group IN (0,1,2,9999)""", "15"),
        "archived groups": ("SELECT count(*) FROM player_report_archives WHERE report->>'teamGroup'='2'", "3"),
        "snapshot groups": ("""SELECT count(*) FROM training_session_players s JOIN players p ON p.id=s.player_id
            WHERE s.team_group=p.team_group AND p.team_group IN (0,1,2)""", "63"),
        "group scopes": ("""SELECT count(*) FROM attendance_memberships WHERE scope_key='team_group:2'""", "3"),
        "group notes": ("SELECT count(*) FROM training_notes WHERE scope_key='team_group:1'", "3"),
        "group arrays": ("SELECT count(*) FROM club_training_schedule_groups WHERE team_groups=ARRAY[2,1,0]", "3"),
        "session groups": ("""SELECT count(*) FROM training_sessions WHERE scope_key='team_group:2'
            AND team_group=2 AND team_groups=ARRAY[1,2]""", "1"),
        "bounded sort": ("SELECT count(*) FROM club_finance_categories WHERE sort_order=999999", "3"),
        "bounded credits": ("SELECT count(*) FROM players WHERE team_group=9999 AND remaining_training_credits=999999", "3"),
        "reserved names": ("""SELECT count(*) FROM players WHERE full_name ~* '(^| )(Иван|Демо|Клуб|Отбор)( |$)'""", "0"),
        "distinct names": ("SELECT count(*), count(DISTINCT full_name), count(DISTINCT club_id) FROM players", "2605|2605|3"),
        "payment recorders": ("""SELECT count(DISTINCT recorded_by),count(*) FROM payment_logs
            WHERE recorded_by IN ('admin','member','irispay')""", "3|300"),
        "club and team scopes": ("""SELECT count(*) FROM training_sessions
            WHERE scope_key IN ('club','team_group:2015')""", "5"),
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
    for table in ("calculator_price_revisions", "training_plan_price_revisions"):
        checks[table] = (f"SELECT array_agg(revision ORDER BY effective_month) FROM {table}", "{1,2}")
        checks[table + " next"] = (f"""INSERT INTO {table}(id,billing_mode,effective_month,monthly,actor_id)
            VALUES(gen_random_uuid(),'monthly','2026-04',50,'env-admin') RETURNING revision""", "3")
    results = copy.sql(db, "BEGIN;\n" + ";\n".join(query for query, _ in checks.values()) +
                       ";\nROLLBACK;").removesuffix("\n").split("\n")
    copy.require(len(results) == len(checks))
    for (label, (_, expected)), actual in zip(checks.items(), results):
        if actual != expected:
            raise copy.Refusal("Realistic check failed " + label)


def exercise(kind, db, tools=None, prepared=None):
    start = time.monotonic()
    with tempfile.TemporaryDirectory(dir=copy.restore.runtime()) as path:
        folder = Path(path)
        key = copy.new_key()
        source = folder / "source.dump"
        if kind == "markers":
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
            copy.dump(db, source)
            tcp = tools.submit(load_test, db, prepared.result(), source.read_bytes())
        else:
            realistic((db, "realistic"), key)
            if kind == "large":
                copy.sql((db, "realistic"), "INSERT INTO page_clicks(action) SELECT 'page_visit' FROM generate_series(1,106000)")
            backup_shape((db, "realistic"))
            copy.dump(db, source, "realistic")
        print(kind, "synthetic database", round(time.monotonic()-start, 1), flush=True)
        verify = copy.verify
        audit = copy.verify_copy.audit

        def checked_audit(*args):
            return audit(*args, probe=kind == "markers")

        def checked_copy(container, *args):
            verify(container, *args)
            private = " OR ".join(f"{copy.ident(name)} IS NOT NULL" for name in copy.SOURCE_COLUMNS)
            copy.require(copy.sql(container, f"SELECT count(*) FROM players WHERE {private}") == "0\n")
            if kind != "markers":
                check_realistic(container)

        with patch.object(copy, "new_key", return_value=key), patch.object(copy, "verify", checked_copy), \
                patch.object(copy.verify_copy, "audit", checked_audit):
            output, counts = copy.make_copy(source, folder)
        print(kind, "checked copy", len(counts), "tables", round(time.monotonic()-start, 1), flush=True)
        if kind == "large":
            copy.require(counts["page_clicks"] == 106002)
            print("Restored rows", sum(counts.values()), flush=True)
        if kind == "markers":
            role_test(db, output, ids, markers)
            tcp.result()
        print(kind, "checks", round(time.monotonic()-start, 1), flush=True)


def main():
    copy.require(sys.argv[1:] in ([], ["--large"]))
    start = time.monotonic()
    label = "myteam.restore.run=" + secrets.token_hex(24)
    # Share one disposable source, with separate databases for the fixtures and TCP tests.
    # Each copy still runs in its own socket-only container.
    start_db = copy.restore.START
    if not sys.argv[1:]:
        copy.restore.START = start_db.replace("-A trust", "--auth-local=trust --auth-host=scram-sha-256").replace(
            "-h ''", "-h 127.0.0.1")
    with copy.restore.container("synthetic", copy.restore.IMAGE, label) as db:
        copy.restore.START = start_db
        copy.migrate(db)
        if sys.argv[1:]:
            copy.sql(db, "CREATE DATABASE realistic TEMPLATE postgres")
            exercise("large", db)
            return
        role = (copy.ROOT / "deploy/vps/staging.sql").read_text().replace("\\password myteam_staging", "")
        copy.sql(db, role + """
            CREATE DATABASE realistic TEMPLATE postgres;
            CREATE DATABASE prepared TEMPLATE postgres;
            CREATE DATABASE probe OWNER myteam_staging;""")
        with ProcessPoolExecutor(1) as pool, tempfile.TemporaryDirectory(dir=copy.restore.runtime()) as path:
            other = pool.submit(exercise, "realistic", db)
            with ThreadPoolExecutor(1) as tools:
                prepared = tools.submit(prepare_load, db, Path(path))
                exercise("markers", db, tools, prepared)
            other.result()
    print("Both rehearsals", round(time.monotonic()-start, 1))


if __name__ == "__main__":
    try:
        main()
    except copy.Refusal as error:
        sys.exit(str(error))
    except (Exception, KeyboardInterrupt):
        sys.exit("Rehearsal failed")
