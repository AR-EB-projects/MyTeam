"""Generate SQL from the closed column inventory. Data stays in PostgreSQL."""
import errno
import hashlib
from concurrent.futures import ThreadPoolExecutor
import importlib.machinery
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys

from assets import IMAGE, JPEG, pdf
import verify_copy

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.dont_write_bytecode = True
restore = importlib.machinery.SourceFileLoader(
    "restore_test", str(ROOT / "deploy/backup/restore-test")
).load_module()
RULES = json.loads((HERE / "rules.json").read_text())
MIGRATIONS = ROOT / "prisma/migrations"
UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
MONTH = "[0-9]{4}-(0[1-9]|1[0-2])"
DATE = MONTH + "-(0[1-9]|[12][0-9]|3[01])"
TIME = "([01][0-9]|2[0-3]):[0-5][0-9]"
BIRTHDAY_ID = f"(daily|weekly)-birthdays:(club:)?{UUID}:{DATE}"
FIXED = {
    "billing": "monthly yearly lifetime",
    "category": "friendly official",
    "event": "match duel competition participation tournament",
    "field": "football basketball tennis volleyball boxing karate swimming",
    "finance": "revenue expense",
    "grant": "trial contract paid free",
    "group-mode": "team_group custom_group",
    "mode": "trial contract paid",
    "reason": "injury sick other limited_event",
    "scope-type": "club teamGroup trainingGroup customGroup coachGroup",
    "status": "scheduled cancelled",
    "timezone": "Europe/Sofia",
    "notification": """visit_registered membership_almost_finished training_reminder match_schedule
        competition_registration_open competition_promoted competition_waitlisted
        competition_registration_removed competition_cancelled trainer_message
        monthly_membership_payment_reminder monthly_overdue_payment_reminder admin_message
        myteam_message member_push_enabled limited_training_created limited_training_promoted
        limited_training_waitlisted training_cancelled birthday bug_report_resolved
        bug_report_created bug_report_assigned match_attendance training_microcycle
        training_attendance training_registration competition_registration daily_birthdays weekly_birthdays""",
    "recorder": "admin member irispay",
    "waiver": "admin coach",
}
ACTIONS = {
    "page_clicks": """unknown page_visit chatbot_option_fees chatbot_option_schedule
        chatbot_option_communication chatbot_option_discounts chatbot_option_other chatbot_cta_call chatbot_cta_form""",
    "partner_discount_usage": "view copy link_click",
    "club_subscription_changes": "setup initial_trial configure contract trial start_paid fee payment void",
    "club_calculator_changes": "configure price grant payment restore void",
    "club_training_plan_changes": "configure price grant payment restore void",
}
# These two routes accept arbitrary text. Check the replacement on output.
OPEN_INPUT = {("page_clicks", "action"): "'unknown'", ("partner_discounts", "theme_color"): "NULL"}
PATTERNS = {
    "date": DATE, "month": MONTH, "time": TIME, "color": "#[a-fA-F0-9]{6}",
    "currency": "EUR|BGN", "checksum": "[a-f0-9]{64}",
    "reminder": f"(trial|paid):{DATE}:(1|7|expired)|overdue:{MONTH}",
    "scope": f"club|team_group:[0-9]{{1,4}}|(training|coach|custom)_group:{UUID}(:session:{UUID})?",
    "group": f"(training|custom):{UUID}", "occurrence": f"|{UUID}",
    "job": f"monthly_status_rollover(:{UUID})?",
    "origin": f"private|{UUID}/(training|custom):{UUID}/{UUID}",
}
FIELDS = "rank weight age jerseyNumber teamGroup"

# Only these domains may repeat. UUID extraction always runs, even on exempt columns.
EXEMPT = {
    **dict.fromkeys(FIXED, "closed application vocabulary or system recorder"),
    "action": "table-specific event vocabulary",
    "fields": "fixed player form options",
    "dates": "schedule dates",
    "date": "calendar day", "month": "billing month", "time": "clock time or absent optional training time",
    "color": "six-digit display color", "currency": "EUR or BGN",
    "checksum": "repository migration checksum", "migration": "repository migration name",
    "reminder": "fixed reminder stage and calendar period",
    "jersey": "generated numbers from 0 to 99",
    "scope": "scope type and team year", "group": "group type",
    "origin": "private or structured session origin", "occurrence": "empty or session UUID",
    "job": "fixed job name", "actor": "system account or UUID",
    "owner": "system account, UUID or coach-group UUID",
    "order": "myclub prefix and UUID", "text-id": "UUID",
    "notification-id": "UUID or birthday digest period and remapped group or club",
}


class Refusal(ValueError):
    """Only trusted labels and counts may enter diagnostics."""


def step(label, operation, *args):
    try:
        return operation(*args)
    except Refusal:
        raise
    except OSError as error:
        if error.errno == errno.ENOSPC:
            raise Refusal("Insufficient disk space for staging copy") from None
        raise Refusal(label + " failed") from None
    except (Exception, KeyboardInterrupt):
        raise Refusal(label + " failed") from None


def require(condition):
    if not condition:
        raise ValueError("Invalid staging data")


def quote(value):
    return "'" + value.replace("'", "''") + "'"


def ident(value):
    require(re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", value))
    return '"' + value + '"'


def sql(container, script):
    name, database = container if isinstance(container, tuple) else (container, "postgres")
    # Feed stdin, never argv, for the run key and the hashes.
    result = subprocess.run(
        ["podman", "exec", "-i", name, "psql", "-d", database, "-XqAt", "-h", "/tmp",
         "-U", "postgres", "-v", "ON_ERROR_STOP=1"], input=script.encode(),
        capture_output=True, timeout=300)
    require(result.returncode == 0)
    return result.stdout.decode()


def migrations():
    return {f.parent.name: hashlib.sha256(f.read_bytes()).hexdigest()
            for f in sorted(MIGRATIONS.glob("*/migration.sql"))}


COLUMNS = """SELECT json_object_agg(table_name, columns) FROM (
 SELECT table_name, json_object_agg(column_name, udt_name ||
 CASE WHEN udt_name='numeric' THEN format('(%s,%s)',numeric_precision,numeric_scale)
 WHEN udt_name IN ('varchar','timestamp','timestamptz')
 THEN format('(%s)',coalesce(character_maximum_length, datetime_precision))
 ELSE '' END) AS columns
 FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name
) s"""


def check_schema(actual):
    expected = {t: {c: ty for c, (ty, _) in columns.items()} for t, columns in RULES.items()}
    require(actual == expected)


# The production backup of 2027-01-02 lacks these unused columns (schema drift, group 3).
SOURCE_COLUMNS = ("avatar_url", "nfc_tag_id")


def crlf_checksum(name):
    data = (MIGRATIONS / name / "migration.sql").read_bytes()
    return hashlib.sha256(data.replace(b"\n", b"\r\n")).hexdigest()


def check_history(rows, source):
    expected = migrations()
    applied = [name for name, _, finished, rolled_back, _ in rows if finished and not rolled_back]
    unknown = {name for name, *_ in rows} - expected.keys()
    if set(applied) != expected.keys() or unknown:
        raise Refusal(f"Migration names differ. Unknown names: {len(unknown)}. Use the commit of production.")

    seen = set()
    for name, checksum, finished, rolled_back, steps in rows:
        if source and not finished and rolled_back and steps == 0:
            continue
        if finished and not rolled_back and name not in seen:
            if checksum == expected[name] or source and checksum == crlf_checksum(name):
                seen.add(name)
                continue
        raise Refusal(f"Migration check failed for {name}. The text or history differs.")


def inspect(container, source=False):
    if source:
        additions = ", ".join(f"ADD COLUMN IF NOT EXISTS {ident(name)} text" for name in SOURCE_COLUMNS)
        sql(container, "ALTER TABLE public.players " + additions)
    result = sql(container, f"""SELECT json_agg(json_build_array(migration_name,checksum,
        finished_at IS NOT NULL,rolled_back_at IS NOT NULL,applied_steps_count)) FROM public._prisma_migrations;
        {COLUMNS};
        SELECT count(*) FROM pg_constraint WHERE NOT convalidated AND connamespace='public'::regnamespace;""")
    history, columns, unvalidated = result.removesuffix("\n").split("\n")
    check_history(json.loads(history) or [], source)
    check_schema(json.loads(columns))
    require(unvalidated == "0")


MIGRATION_TABLE = """CREATE TABLE _prisma_migrations(
 id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz,
 migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz,
 started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count int NOT NULL DEFAULT 0);"""


def migrate(container):
    statements = [MIGRATION_TABLE]
    for name, checksum in migrations().items():
        statements.append((MIGRATIONS / name / "migration.sql").read_text())
        statements.append(f"""INSERT INTO _prisma_migrations(id,checksum,finished_at,migration_name,applied_steps_count)
                            VALUES(gen_random_uuid(),'{checksum}',now(),'{name}',1);""")
    sql(container, "\n".join(statements))
    inspect(container)


def logins():
    fixtures = (ROOT / "e2e/fixtures.mjs").read_text()
    for role in ("admin", "coach"):
        key = role.upper() + "_PASSWORD"
        match = re.search(rf'export const {key} = process.env.E2E_{key} \|\| "([^"]+)";', fixtures)
        require(match)
        salt = secrets.token_hex(16)
        digest = hashlib.scrypt(match[1].encode(), salt=salt.encode(), n=16384, r=8, p=1)
        yield role, f"scrypt:{salt}:{digest.hex()}"


def pattern(table, rule):
    if rule == "action":
        return "|".join(ACTIONS[table].split())
    if rule in FIXED:
        return "|".join(FIXED[rule].split())
    return PATTERNS[rule]


def regex(value, regex):
    return f"{value} ~ {quote('^(' + regex + ')$')}"


# Writer limits and staging caps for counters with no application ceiling.
COUNTERS = {
    "training_duration_minutes": (1, 1440), "duration_minutes": (1, 1440),
    "training_weekdays": (1, 7), "training_window_days": (0, 366),
    "max_spots": (1, 200), "home_score": (0, 999), "away_score": (0, 999),
    "training_credits": (1, 999), "default_online_training_credits": (0, 999),
    "remaining_training_credits": (0, 999999), "recipient_count": (0, 999999),
    "revision": (1, 999999), "version": (0, 999999),
    "sort_order": (0, 999999), "expense_sort_order": (0, 999999), "revenue_sort_order": (0, 999999),
    "day": (1, 28), "hour": (0, 23), "minute": (0, 59),
}


def group_club(table):
    if table == "attendance_memberships":
        return "(SELECT club_id FROM public.players WHERE id=t.player_id)"
    if table == "training_session_players":
        return "(SELECT club_id FROM public.training_sessions WHERE id=t.training_session_id)"
    return "t.club_id"


def group_table():
    values = []
    for table, columns in RULES.items():
        for column in ("team_group", "team_groups", "scope_key", "report"):
            if column not in columns:
                continue
            value = column
            if column == "team_groups":
                value = "unnest(team_groups)"
            elif column == "scope_key":
                value = "substring(scope_key from '^team_group:(-?[0-9]+)$')::int"
            elif column == "report":
                value = "(report->>'teamGroup')::int"
            values.append(f"SELECT {group_club(table)} AS club, {value} AS original FROM public.{table} t")
    return f"""CREATE TEMP TABLE team_map AS
    WITH groups AS ({' UNION '.join(values)}),
    outside AS (
        SELECT club, original, row_number() OVER (PARTITION BY club ORDER BY original) AS position
        FROM groups WHERE original NOT BETWEEN 0 AND 9999
    ), available AS (
        SELECT c.club, n, row_number() OVER (PARTITION BY c.club ORDER BY n) AS position
        FROM (SELECT DISTINCT club FROM outside) c CROSS JOIN generate_series(1,9999) n
        WHERE NOT EXISTS (SELECT FROM groups g WHERE g.club=c.club AND g.original=n)
    )
    SELECT o.club, o.original, a.n AS replacement FROM outside o
    LEFT JOIN available a USING (club, position);
    ALTER TABLE team_map ALTER COLUMN replacement SET NOT NULL;
    CREATE UNIQUE INDEX ON team_map(club,original);"""


def counter_expression(table, column, ty):
    c = ident(column)
    if table == "team_discount_configs" and column == "order":
        return '(row_number() OVER (PARTITION BY club_id,team_group ORDER BY "order",id) - 1)::int'
    if column == "revision" and table.endswith("_price_revisions"):
        return "row_number() OVER (ORDER BY revision)::int"
    if column in ("run_month", "run_year"):
        return c
    if column == "team_group":
        return f"pg_temp.team({group_club(table)}, {c})"
    if column == "team_groups":
        return f"""CASE WHEN {c} IS NOT NULL THEN ARRAY(
            SELECT pg_temp.team(t.club_id,x) FROM unnest({c}) WITH ORDINALITY AS a(x,i) ORDER BY i) END"""
    low, high = COUNTERS[column.rsplit("_", 1)[-1] if table == "clubs" and column.endswith(
        ("_day", "_hour", "_minute")) else column]
    if ty == "_int4":
        return f"""CASE WHEN {c} IS NOT NULL THEN ARRAY(
            SELECT greatest({low},least({high},x)) FROM unnest({c}) x) END"""
    return f"CASE WHEN {c} IS NOT NULL THEN greatest({low},least({high},{c})) END"


def expression(table, column, ty, rule):
    c = ident(column)
    if (table, column) in OPEN_INPUT:
        require(ty == "text" and rule in ("action", "color"))
        return f"CASE WHEN {regex(c, pattern(table, rule))} THEN {c} ELSE {OPEN_INPUT[table, column]} END"
    if rule == "keep":
        if ty in ("int4", "_int4") and table != "_prisma_migrations":
            return counter_expression(table, column, ty)
        require(ty.split("(")[0] in {
            "bool", "int4", "int8", "_int4", "float8", "date", "numeric", "timestamp",
            "timestamptz", "billing_status", "payment_workflow", "player_status",
            "iris_payment_status", "sent_message_audience", "_UserRole"})
        return c
    if rule in ("id", "ids"):
        require(ty == ("uuid" if rule == "id" else "_uuid"))
        return f"pg_temp.{rule}({c})"
    if rule in ("null", "login"):
        return "NULL"
    if rule == "birthdate":
        return "fake.day"
    if rule == "age":
        return "CASE WHEN fake.day <= today THEN extract(year FROM age(today,fake.day))::int END"
    if rule == "weight":
        return "pg_temp.draw(weight,20,90)"
    if rule == "sequence":
        return "row_number() OVER (ORDER BY id)"
    if rule.startswith("json:"):
        require(ty == "jsonb")
        return f"pg_temp.rebuild({quote(rule[5:])}, {c}, to_jsonb(t))"
    if rule.startswith("label:"):
        value = f"{quote(rule[6:] + ' ')} || pg_temp.code(id::text)"
    elif rule == "scope":
        value = f"""CASE WHEN {c} LIKE 'team_group:%' THEN 'team_group:' ||
            pg_temp.team({group_club(table)},split_part({c},':',2)::int) ELSE pg_temp.remap({c}) END"""
    elif rule in ("group", "job", "origin", "occurrence"):
        value = f"pg_temp.remap({c})"
    elif rule in ("actor", "owner"):
        value = f"pg_temp.actor({c})"
    elif rule == "notification-id":
        value = f"CASE WHEN {regex(c, BIRTHDAY_ID)} THEN pg_temp.remap({c}) ELSE pg_temp.actor_id({c}) END"
    elif rule == "text-id":
        value = f"pg_temp.actor_id({c})"
    elif rule == "order":
        value = f"'myclub-' || pg_temp.actor_id(regexp_replace({c},'^myclub-',''))"
    elif rule == "card":
        value = f"'TEST' || upper(pg_temp.code({c}))"
    elif rule == "phone":
        value = f"'000' || left(pg_temp.number({c}), 9)"
    elif rule == "name":
        value = f"pg_temp.person({c}, id)"
    elif rule == "player":
        value = f"pg_temp.person({c}, coalesce(player_id, id))"
    elif rule == "finance-player":
        value = f"pg_temp.person({c}, coalesce((SELECT original FROM pg_temp.payments WHERE payment=t.payment_reference), id))"
    elif rule == "name-key":
        value = " 'раздел ' || pg_temp.code(id::text)"
    elif rule == "group-name":
        value = "'Група ' || pg_temp.code(split_part(group_key,':',2))"
    elif rule == "jersey":
        value = f"pg_temp.draw(CASE WHEN trim({c}) ~ '^[0-9]{{1,2}}$' THEN trim({c})::int ELSE -1 END,0,99)::text"
    elif rule == "code":
        value = f"'DEMO' || pg_temp.code({c})"
    elif rule == "partner":
        value = f"'Партньор ' || pg_temp.code({c})"
    elif rule == "text":
        identity = "id" if "id" in RULES[table] else "player_id"
        value = f"'Демо ' || pg_temp.code({identity}::text)"
    elif rule == "location":
        value = "'Демо игрище ' || pg_temp.code(id::text)"
    elif rule == "opponent":
        value = "'Демо отбор ' || pg_temp.code(id::text)"
    elif rule == "image":
        value = quote(IMAGE)
    elif rule == "pdf":
        value = f"decode('{pdf().hex()}','hex')"
    elif rule == "terms":
        value = "ARRAY[]::text[]"
    elif rule == "jpeg":
        value = f"pg_temp.picture(id, decode('{JPEG.hex()}','hex'))"
    elif rule == "digest":
        value = f"encode(sha256(pg_temp.picture(id, decode('{JPEG.hex()}','hex'))),'hex')"
    elif rule == "time" and column == "training_time":
        return f"nullif({c}, '')"
    elif rule in ("dates", "fields", "migration") or rule in FIXED or rule in PATTERNS or rule == "action":
        return c
    else:
        raise ValueError("Unknown rule")
    if rule in ("phone", "jersey"):
        return f"CASE WHEN nullif(trim({c}),'') IS NOT NULL THEN {value} END"
    return f"CASE WHEN {c} IS NOT NULL THEN {value} END"


def transfers():
    for table, columns in RULES.items():
        if table in ("users", "_prisma_migrations") or all(rule == "empty" for _, rule in columns.values()):
            continue
        name = "public." + ident(table)
        fields = ", ".join(ident(c) for c in columns)
        values = ", ".join(expression(table, c, *spec) for c, spec in columns.items())
        source = name + " t"
        if table == "players":
            source += """ CROSS JOIN LATERAL (SELECT pg_temp.birthday(t.birth_date) AS day,
                       (now() AT TIME ZONE 'Europe/Sofia')::date AS today) fake"""
        queue = columns.get("id", [None])[0] == "int8"
        order = "t.id" if queue else "random()"
        path = quote("/tmp/" + table + ".data")
        export = f"COPY (SELECT {values} FROM {source} ORDER BY {order}) TO {path};"
        load = f"COPY {name} ({fields}) FROM {path};"
        if queue or table.endswith("_price_revisions"):
            sequence = "id" if queue else "revision"
            load += f"""SELECT setval(pg_get_serial_sequence('{name}','{sequence}'),
                         coalesce(max({sequence}),0)+1,false) FROM {name};"""
        yield export, load


def invalid(table, column, rule):
    c = ident(column)
    if rule == "age":
        return "age IS DISTINCT FROM CASE WHEN birth_date <= today THEN extract(year FROM age(today,birth_date))::int END".replace("today", "(now() AT TIME ZONE 'Europe/Sofia')::date")
    if rule == "weight":
        return "weight NOT BETWEEN 20 AND 90 OR weight <> trunc(weight)"
    if rule == "sequence":
        return "id <= 0"
    if rule == "null":
        return f"{c} IS NOT NULL"
    if rule == "fields":
        return f"EXISTS (SELECT FROM unnest({c}) x WHERE x IS NULL OR NOT {regex('x', '|'.join(FIELDS.split()))})"
    if rule == "dates":
        return f"EXISTS (SELECT FROM unnest({c}) x WHERE x IS NULL OR NOT {regex('x', DATE)})"
    if rule == "migration":
        return f"{c} NOT IN ({','.join(map(quote, migrations()))})"
    if rule in FIXED or rule in PATTERNS or rule == "action":
        return f"NOT {regex(c, pattern(table, rule))}"
    if rule == "phone":
        return f"NOT {regex(c, '000[0-9]{9}')}"
    if rule == "image":
        return f"{c} <> {quote(IMAGE)}"
    if rule == "pdf":
        return f"{c} <> decode('{pdf().hex()}','hex')"
    if rule == "text":
        return f"NOT {regex(c, 'Демо [a-f0-9]{12}')}"
    if rule == "terms":
        return f"cardinality({c}) <> 0"
    if rule.startswith("label:"):
        return f"NOT {regex(c, rule[6:] + ' [a-f0-9]{12}')}"
    if rule in ("name", "player", "finance-player"):
        return f"{c} IS DISTINCT FROM pg_temp.person({c}, NULL)"
    if rule in ("group-name", "partner", "opponent", "location",
                "code", "card", "jersey", "actor", "text-id", "notification-id", "owner", "order", "name-key", "login"):
        formats = {
            "group-name": "Група [a-f0-9]{12}", "partner": "Партньор [a-f0-9]{12}",
            "opponent": "Демо отбор [a-f0-9]{12}", "location": "Демо игрище [a-f0-9]{12}", "code": "DEMO[a-f0-9]{12}",
            "card": "TEST[A-F0-9]{12}", "jersey": "[0-9]{1,2}", "name-key": "раздел [a-f0-9]{12}",
            "login": "scrypt:[a-f0-9]{32}:[a-f0-9]{128}", "owner": f"(coach-group:)?{UUID}|env-admin",
            "actor": f"(coach-group:)?{UUID}|env-admin|migration",
            "order": f"myclub-{UUID}",
            "notification-id": f"{UUID}|{BIRTHDAY_ID}",
        }
        return f"NOT {regex(c, formats.get(rule, UUID))}"
    if rule == "jpeg":
        return f"""octet_length({c}) <> {len(JPEG)+36}
            OR substring({c} from 1 for 6) <> decode('ffd8fffe0022','hex')
            OR substring({c} from 39) <> decode('{JPEG[2:].hex()}','hex')"""
    if rule == "digest":
        return f"{c} <> encode(sha256(bytes),'hex')"
    if rule.startswith("json:"):
        return f"{c} IS DISTINCT FROM pg_temp.try_json({quote(rule[5:])}, {c}, to_jsonb(t))"
    require(rule in ("keep", "id", "ids", "birthdate", "empty"))
    return None


def functions():
    fields = ("title season halfSeason period microcycle sessionNumber gameMoment objective "
              "tasks date day time playerCount duration equipment absences injuries coach group")
    sections = ["Загрявка", "Фаза №1 (РФК)", "Фаза №2 · Технико-тактическо упражнение",
                "Фаза №3 · Игрова форма / Позиционна игра / Тактика",
                "Игрова форма / Игра с акцент / Свободна игра"]
    blank = dict(version=1, session=dict.fromkeys(fields.split(), ""), merge="none",
                 sections=[dict(title=s, organization="", coaching="", repetitions="",
                                duration="", drawing=None) for s in sections])
    return ((HERE / "transform.sql").read_text().replace("BLANK_DOCUMENT", json.dumps(blank, ensure_ascii=False))
            .replace("UUID_PATTERN", UUID.replace("a-f", "a-fA-F"))
            .replace("MONTH_PATTERN", MONTH).replace("DATE_PATTERN", DATE).replace("TIME_PATTERN", TIME))


def validate(source=False):
    for table, columns in RULES.items():
        name = "public." + ident(table)
        if all(rule == "empty" for _, rule in columns.values()):
            if not source:
                yield f"{table}.* empty", f"SELECT 1 FROM {name}"
            continue
        for column, (_, rule) in columns.items():
            if source and (table, column) in OPEN_INPUT:
                continue
            if source and rule.startswith("json:"):
                c = ident(column)
                condition = f"{c} IS NOT NULL AND pg_temp.try_json({quote(rule[5:])}, {c}, to_jsonb(t)) IS NULL"
                if rule == "json:activity":
                    condition += f" AND {c} <> 'null'"
            elif source and rule in ("scope", "group", "job", "origin", "occurrence"):
                grammar = pattern(table, rule).replace(UUID, UUID.replace("a-f", "a-fA-F"))
                condition = "NOT " + regex(ident(column), grammar.replace("[0-9]{1,4}", "-?[0-9]{1,10}"))
            elif source and column == "training_time" and rule == "time":
                condition = f"{ident(column)} <> '' AND {invalid(table, column, rule)}"
            elif source and rule not in (*PATTERNS, *FIXED, "action", "dates", "fields", "migration"):
                continue
            else:
                condition = invalid(table, column, rule)
            if condition:
                yield f"{table}.{column} {rule}", f"SELECT 1 FROM {name} t WHERE {condition}"
    if source:
        return
    yield f"users.roles login", """SELECT 1 WHERE (SELECT count(*) FROM public.users) <> 2
             OR (SELECT count(DISTINCT roles) FROM public.users WHERE roles IN
              ('{admin}'::public."UserRole"[], '{coach}'::public."UserRole"[])) <> 2"""
    yield f"training_plan_categories.name_key name-key", "SELECT 1 FROM public.training_plan_categories WHERE name_key <> translate(name,'Р','р')"
    yield f"club_finance_entries.player_name finance-player", """SELECT 1 FROM public.club_finance_entries f JOIN public.payment_logs l ON l.id=f.payment_reference
             JOIN public.players p ON p.id=l.player_id WHERE f.player_name <> p.full_name"""
    yield "player_report_archives.report json:report id", "SELECT 1 FROM public.player_report_archives WHERE report->>'id' IS DISTINCT FROM id::text"
    yield "training_sessions.occurrence_key occurrence reference", """SELECT 1 FROM public.training_sessions
             WHERE occurrence_key <> '' AND occurrence_key <> id::text"""
    yield "training_sessions.scope_key scope reference", """SELECT 1 FROM public.training_sessions
             WHERE scope_key LIKE '%:session:%' AND split_part(scope_key,':',4) <> id::text"""
    for table in ("training_session_players", "sent_message_recipients"):
        yield f"{table}.player_name player", f"""SELECT 1 FROM public.{table} t JOIN public.players p ON p.id=t.player_id
                  WHERE t.player_name <> p.full_name"""
    yield f"training_session_documents.row_id id", """SELECT 1 FROM public.training_session_documents d JOIN public.training_microcycles c ON c.id=d.cycle_id
             WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(c.content->'rows') x WHERE x->>'id'=d.row_id::text)"""
    yield f"training_document_images.image_id id", """SELECT 1 FROM public.training_document_images i JOIN public.training_plan_documents d ON d.id=i.document_id
             WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(d.content->'sections') s
             WHERE s#>>'{drawing,layout,background,src}' =
              '/api/admin/clubs/'||i.club_id||'/training-plans/images/'||i.image_id)"""


def failures(container, key, source=False):
    labels, queries = zip(*validate(source))
    counts = " UNION ALL ".join(f"SELECT {i} AS n, count(*) AS total FROM ({query}) invalid"
                              for i, query in enumerate(queries))
    script = f"""BEGIN; SET LOCAL TIME ZONE 'UTC'; SET LOCAL jit=off;
    SET LOCAL myteam.key='{key}'; SET LOCAL myteam.verify='{'off' if source else 'on'}';
    {functions()}
    {name_tables() + group_table() if source else ''}
    SELECT json_agg(total ORDER BY n) FROM ({counts}) results;
    ROLLBACK;"""
    totals = json.loads(sql(container, script))
    require(len(totals) == len(labels) and all(type(n) is int and n >= 0 for n in totals))
    return {label: n for label, n in zip(labels, totals) if n}


def refuse(label, errors):
    if errors:
        raise Refusal(label + " failed" + "".join(f"\n{column} {count}" for column, count in errors.items()))


def name_tables():
    reserved = ["SELECT report->>'fullName' FROM public.player_report_archives"]
    for table, columns in RULES.items():
        for column, (ty, rule) in columns.items():
            if rule in ("name", "player", "finance-player"):
                reserved.append(f"SELECT {ident(column)} FROM public.{ident(table)}")
    return f"""CREATE TEMP TABLE names(original uuid PRIMARY KEY, name text UNIQUE);
    CREATE TEMP TABLE reserved AS SELECT DISTINCT lower(word COLLATE "C.utf8") AS value
    FROM ({' UNION ALL '.join(reserved)}) r(value),
      regexp_split_to_table(normalize(value,NFKC) COLLATE "C.utf8", '[^[:alnum:]]+')
        WITH ORDINALITY AS parts(word,position)
    WHERE length(word) BETWEEN 1 AND 64 AND position >
        CASE WHEN normalize(value,NFKC) COLLATE "C.utf8" ~ '^[[:alnum:]]' THEN 1 ELSE 2 END;
    CREATE INDEX ON reserved(value);
    -- Only reuse an archived name for a unique match within the snapshot's club.
    CREATE TEMP TABLE aliases AS
    SELECT r.id snapshot, (array_agg(a.id))[1] original
    FROM public.sent_message_recipients r JOIN public.sent_messages m ON m.id=r.message_id
    JOIN public.player_report_archives a ON a.club_id=ANY(m.club_ids) AND a.report->>'fullName'=r.player_name
    WHERE r.player_id IS NULL GROUP BY r.id HAVING count(*)=1
    UNION ALL
    SELECT r.id, (array_agg(a.id))[1]
    FROM public.training_session_players r JOIN public.training_sessions s ON s.id=r.training_session_id
    JOIN public.player_report_archives a ON a.club_id=s.club_id AND a.report->>'fullName'=r.player_name
    WHERE r.player_id IS NULL GROUP BY r.id HAVING count(*)=1;
    CREATE INDEX ON aliases(snapshot);"""


def transform(container, key):
    refuse("Source check", step("Source check", failures, container, key, True))
    exports, imports = zip(*transfers())
    script = f"""BEGIN;
    SET LOCAL jit = off;
    SET LOCAL TIME ZONE 'UTC';
    SET LOCAL myteam.key = '{key}';
    SET LOCAL myteam.verify = 'off';
    {functions()}
    {name_tables()}
    {group_table()}
    SELECT count(pg_temp.person(full_name,id)) FROM public.players;
    CREATE TEMP TABLE payments AS SELECT player_id original, id payment FROM public.payment_logs;
    CREATE INDEX ON payments(payment);
    {chr(10).join(exports)}
    COMMIT;"""
    step("Transform", sql, container, script)
    target = (container, "clean")
    accounts = [f"""INSERT INTO public.users(password,roles)
                   VALUES ({quote(password)}, ARRAY['{role}'::public."UserRole"]);"""
                for role, password in logins()]
    tables = ", ".join("public." + ident(t) for t in RULES if t != "_prisma_migrations")
    step("Copy rows", sql, target, "\n".join(["BEGIN; SET LOCAL session_replication_role=replica;",
                                               "TRUNCATE " + tables + ";",
                                               *imports, *accounts, "COMMIT;"]))
    refuse("Output check", step("Output check", failures, target, key))


def fingerprint_queries():
    for table, columns in RULES.items():
        name = "public." + ident(table)
        for column, (ty, rule) in columns.items():
            if ty not in ("uuid", "_uuid", "bytea", "jsonb", "_text", "text") and not ty.startswith("varchar"):
                continue
            c = ident(column)
            tokens = []
            if ty == "bytea":
                tokens.append(f"SELECT sha256({c}) WHERE {c} IS NOT NULL")
            else:
                tokens.append(f"SELECT pg_temp.token(lower(m[1])) FROM regexp_matches({c}::text,'({UUID})','gi') m")
                if rule == "json:report":
                    tokens.append(f"SELECT pg_temp.token(lower({c}->>'fullName'))")
                elif rule in ("json:details", "json:request"):
                    tokens.append(f"SELECT pg_temp.token(lower({c}->>'note')) WHERE length({c}->>'note')>0")
                elif rule == "json:document":
                    tokens.append(f"SELECT pg_temp.token(lower({c}#>>'{{session,title}}')) "
                                  f"WHERE length({c}#>>'{{session,title}}')>0")
                    tokens.append(f"SELECT pg_temp.token(lower(x#>>'{{drawing,title}}')) "
                                  f"FROM jsonb_path_query({c},'$.sections[*]') x WHERE length(x#>>'{{drawing,title}}')>0")
                elif ty not in ("jsonb", "uuid", "_uuid") and rule not in EXEMPT:
                    value = f"unnest({c})" if ty == "_text" else f"(VALUES ({c}::text))"
                    tokens.append(f"SELECT pg_temp.token(lower(s)) FROM {value} v(s) WHERE length(s)>0")
            yield f"{table}.{column} {rule}", (
                f"t.ctid::text, encode(h,'hex') FROM {name} t, "
                f"LATERAL ({' UNION ALL '.join(tokens)}) tokens(h) WHERE h IS NOT NULL")


def fingerprints(container, key, original=None):
    """Match opaque tokens by output column and row. Never return raw source values."""
    labels, parts = zip(*fingerprint_queries())
    queries = [f"SELECT {i}, {part}" for i, part in enumerate(parts)]
    script = f"""BEGIN; SET LOCAL jit = off; SET LOCAL myteam.key = '{key}'; {functions()}
    {' UNION ALL '.join(queries)};
    ROLLBACK;"""
    rows = sql(container, script).removesuffix("\n").split("\n")
    if original is None:
        return {row.split("|")[2] for row in rows}
    matches = {}
    for row in rows:
        index, position, digest = row.split("|")
        if digest in original:
            matches.setdefault(labels[int(index)], set()).add(position)
    return {label: len(positions) for label, positions in matches.items()}


def receipt(container):
    """Bind the final check to every restored row, including duplicate rows."""
    queries = []
    for table in RULES:
        queries.append(f"""SELECT {quote(table)}, count(*),
        sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8'))
        FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h
              FROM public.{ident(table)} t) rows""")
    result = sql(container, "SET jit=off; SET TIME ZONE 'UTC'; SELECT json_object_agg(name, json_build_array(n,h)) FROM ("
                 + " UNION ALL ".join(queries) + ") summary(name,n,h);")
    data = json.loads(result)
    require(data.keys() == RULES.keys())
    return data


def verify(container, key, original, expected):
    step("Restored schema check", inspect, container)
    errors = step("Output check", failures, container, key)
    overlap = step("Overlap check", fingerprints, container, key, original)
    errors.update({label + " overlap": n for label, n in overlap.items()})
    refuse("Output check", errors)
    if step("Output digest", receipt, container) != expected:
        raise Refusal("Output digest failed")


def dump(container, destination, database="postgres"):
    with destination.open("xb") as file:
        result = subprocess.run(["podman", "exec", container, "pg_dump", "-Fc", "--no-owner",
                                 "--no-privileges", "-h", "/tmp", "-U", "postgres", database],
                                stdout=file, stderr=subprocess.DEVNULL, timeout=300)
        require(result.returncode == 0 and file.tell() > 0)


def new_key():
    return secrets.token_hex(32)


PREFIX = "myteam-staging-"


def run_label(folder):
    token = folder.name.removeprefix(PREFIX) if folder.name.startswith(PREFIX) else secrets.token_hex(24)
    return "myteam.restore.run=" + token


def make_copy(source, folder):
    key = new_key()
    output = folder / "checked.dump"
    with restore.container("myteam", restore.IMAGE, run_label(folder)) as db, ThreadPoolExecutor(1) as pool:
        step("Create databases", sql, db, "CREATE DATABASE clean; CREATE DATABASE restored;")
        build = pool.submit(step, "Build schema", migrate, (db, "clean"))
        step("Source restore", restore.load_dump, db, source, "myteam")
        source.unlink()
        step("Source schema check", inspect, db, True)
        original = step("Source fingerprints", fingerprints, db, key)
        build.result()
        transform(db, key)
        expected = step("Output digest", receipt, (db, "clean"))
        step("Dump", dump, db, output, "clean")
        step("Output restore", restore.load_dump, db, output, "staging", "restored")
        restored = (db, "restored")
        audit = pool.submit(step, "Independent check", verify_copy.audit, sql, db, restored, key)
        step("Final verification", verify, restored, key, original, expected)
        refuse("Independent check", audit.result())
    return output, {name: data[0] for name, data in expected.items()}
