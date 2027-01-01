"""Generate SQL from the closed column inventory. Data stays in PostgreSQL."""
import hashlib
import importlib.machinery
import json
from pathlib import Path
import re
import secrets
import subprocess
import sys

from assets import IMAGE, JPEG, pdf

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
        bug_report_created bug_report_assigned match_attendance training_microcycle""",
}
ACTIONS = {
    "page_clicks": "unknown page_visit",
    "partner_discount_usage": "view copy link_click",
    "club_subscription_changes": "setup initial_trial configure contract trial start_paid fee payment void",
    "club_calculator_changes": "configure price grant payment restore void",
    "club_training_plan_changes": "configure price grant payment restore void",
}
PATTERNS = {
    "date": DATE, "month": MONTH, "time": TIME, "color": "#[a-fA-F0-9]{6}",
    "currency": "EUR|BGN", "checksum": "[a-f0-9]{64}",
    "reminder": f"(trial|paid):{DATE}:(1|7|expired)|overdue:{MONTH}",
    "scope": f"club|team_group:[0-9]{{1,4}}|(training|coach|custom)_group:{UUID}(:session:{UUID})?",
    "group": f"(training|custom):{UUID}", "occurrence": f"|{UUID}",
    "job": f"monthly_status_rollover:{UUID}",
    "origin": f"private|{UUID}/(training|custom):{UUID}/{UUID}",
}
FIELDS = "rank weight age jerseyNumber teamGroup"


def require(condition):
    if not condition:
        raise ValueError("Invalid staging data")


def quote(value):
    return "'" + value.replace("'", "''") + "'"


def ident(value):
    require(re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", value))
    return '"' + value + '"'


def sql(container, script):
    # Feed stdin, never argv, for the run key and the hashes.
    result = subprocess.run(
        ["podman", "exec", "-i", container, "psql", "-XqAt", "-h", "/tmp",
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


def inspect(container):
    check_schema(json.loads(sql(container, COLUMNS)))
    applied = json.loads(sql(container, """SELECT json_agg(json_build_array(migration_name,checksum))
        FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"""))
    expected = migrations()
    require(applied and len(applied) == len(expected) and dict(applied) == expected)
    require(sql(container, """SELECT count(*) FROM public._prisma_migrations
        WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL""").strip() == "0")
    require(sql(container, """SELECT count(*) FROM pg_constraint WHERE NOT convalidated
        AND connamespace='public'::regnamespace""").strip() == "0")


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


def expression(table, column, ty, rule):
    c = ident(column)
    if rule == "keep":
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
        return f"pg_temp.birthday({c}, id)"
    if rule.startswith("json:"):
        require(ty == "jsonb")
        return f"pg_temp.rebuild({quote(rule[5:])}, {c}, to_jsonb(t))"
    if rule.startswith("label:"):
        value = f"{quote(rule[6:] + ' ')} || pg_temp.code(id::text)"
    elif rule in ("scope", "group", "job", "origin", "occurrence"):
        value = f"pg_temp.remap({c})"
    elif rule in ("actor", "text-id", "order", "owner"):
        value = f"pg_temp.actor({c})"
    elif rule == "card":
        value = f"'TEST' || upper(pg_temp.code({c}))"
    elif rule == "phone":
        value = f"'000' || left(pg_temp.number({c}), 9)"
    elif rule == "name":
        value = f"pg_temp.person({c})"
    elif rule == "player":
        value = f"coalesce((SELECT name FROM pg_temp.names WHERE original=t.player_id LIMIT 1), pg_temp.person({c}))"
    elif rule == "finance-player":
        value = f"coalesce((SELECT name FROM pg_temp.names WHERE payment=t.payment_reference), pg_temp.person({c}))"
    elif rule == "name-key":
        value = " 'раздел ' || pg_temp.code(id::text)"
    elif rule == "group-name":
        value = "'Група ' || pg_temp.code(split_part(group_key,':',2))"
    elif rule == "jersey":
        value = f"(pg_temp.number({c})::bigint % 100)::text"
    elif rule == "code":
        value = f"'DEMO' || pg_temp.code({c})"
    elif rule == "partner":
        value = f"'Партньор ' || pg_temp.code({c})"
    elif rule == "text":
        value = "'Демо'"
    elif rule == "location":
        value = "'Демо игрище'"
    elif rule == "opponent":
        value = "'Демо отбор'"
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
    elif rule in ("dates", "fields", "migration") or rule in FIXED or rule in PATTERNS or rule == "action":
        return c
    else:
        raise ValueError("Unknown rule")
    return f"CASE WHEN {c} IS NOT NULL THEN {value} END"


def changes():
    for table, columns in RULES.items():
        name = "public." + ident(table)
        if table == "users" or all(rule == "empty" for _, rule in columns.values()):
            yield f"DELETE FROM {name};"
            continue
        assignments = []
        for column, (ty, rule) in columns.items():
            value = expression(table, column, ty, rule)
            if value != ident(column):
                assignments.append(f"{ident(column)} = {value}")
        if assignments:
            yield f"UPDATE {name} t SET " + ",\n".join(assignments) + ";"
    for role, password in logins():
        yield f"INSERT INTO public.users(password,roles) VALUES ({quote(password)}, ARRAY['{role}'::public.\"UserRole\"]);"


def invalid(table, column, rule):
    c = ident(column)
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
        return f"{c} <> 'Демо'"
    if rule == "terms":
        return f"cardinality({c}) <> 0"
    if rule.startswith("label:"):
        return f"NOT {regex(c, rule[6:] + ' [a-f0-9]{12}')}"
    if rule in ("name", "player", "finance-player"):
        return f"{c} IS DISTINCT FROM pg_temp.person({c})"
    if rule in ("group-name", "partner", "opponent", "location",
                "code", "card", "jersey", "actor", "text-id", "owner", "order", "name-key", "login"):
        formats = {
            "group-name": "Група [a-f0-9]{12}", "partner": "Партньор [a-f0-9]{12}",
            "opponent": "Демо отбор", "location": "Демо игрище", "code": "DEMO[a-f0-9]{12}",
            "card": "TEST[A-F0-9]{12}", "jersey": "[0-9]{1,2}", "name-key": "раздел [a-f0-9]{12}",
            "login": "scrypt:[a-f0-9]{32}:[a-f0-9]{128}", "owner": f"(coach-group:)?{UUID}",
        }
        return f"NOT {regex(c, formats.get(rule, UUID))}"
    if rule == "jpeg":
        return f"""octet_length({c}) <> {len(JPEG)+36}
            OR substring({c} from 1 for 6) <> decode('ffd8fffe0022','hex')
            OR substring({c} from 39) <> decode('{JPEG[2:].hex()}','hex')"""
    if rule == "digest":
        return f"{c} <> encode(sha256(bytes),'hex')"
    if rule.startswith("json:"):
        return f"{c} IS DISTINCT FROM pg_temp.rebuild({quote(rule[5:])}, {c}, to_jsonb(t))"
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
            .replace("MONTH_PATTERN", MONTH).replace("DATE_PATTERN", DATE).replace("TIME_PATTERN", TIME))


def validate(source=False):
    for table, columns in RULES.items():
        name = "public." + ident(table)
        if all(rule == "empty" for _, rule in columns.values()):
            if not source:
                yield f"SELECT 1 FROM {name}"
            continue
        tests = []
        for column, (_, rule) in columns.items():
            if source and rule not in (*PATTERNS, *FIXED, "action", "dates", "fields", "migration"):
                continue
            condition = invalid(table, column, rule)
            if condition:
                tests.append(condition)
        if tests:
            yield f"SELECT 1 FROM {name} t WHERE " + " OR ".join(tests)
    if source:
        return
    yield """SELECT 1 WHERE (SELECT count(*) FROM public.users) <> 2
             OR (SELECT count(DISTINCT roles) FROM public.users WHERE roles IN
              ('{admin}'::public."UserRole"[], '{coach}'::public."UserRole"[])) <> 2"""
    yield "SELECT 1 FROM public.training_plan_categories WHERE name_key <> translate(name,'Р','р')"
    yield """SELECT 1 FROM public.club_finance_entries f JOIN public.payment_logs l ON l.id=f.payment_reference
             JOIN public.players p ON p.id=l.player_id WHERE f.player_name <> p.full_name"""
    yield "SELECT 1 FROM public.player_report_archives WHERE report->>'id' IS DISTINCT FROM id::text"
    yield """SELECT 1 FROM public.training_sessions WHERE occurrence_key <> '' AND occurrence_key <> id::text
             OR scope_key LIKE '%:session:%' AND split_part(scope_key,':',4) <> id::text"""
    for table in ("training_session_players", "sent_message_recipients"):
        yield f"""SELECT 1 FROM public.{table} t JOIN public.players p ON p.id=t.player_id
                  WHERE t.player_name <> p.full_name"""
    yield """SELECT 1 FROM public.club_subscription_payments p
             WHERE total IS DISTINCT FROM (SELECT sum(amount) FROM public.club_subscription_payment_months
                                          WHERE payment_id=p.id)"""
    yield """SELECT 1 FROM public.sent_messages m WHERE recipient_count <>
             (SELECT count(*) FROM public.sent_message_recipients WHERE message_id=m.id)"""
    yield """SELECT 1 FROM public.training_session_documents d JOIN public.training_microcycles c ON c.id=d.cycle_id
             WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(c.content->'rows') x WHERE x->>'id'=d.row_id::text)"""
    yield """SELECT 1 FROM public.training_document_images i JOIN public.training_plan_documents d ON d.id=i.document_id
             WHERE NOT EXISTS (SELECT FROM jsonb_array_elements(d.content->'sections') s
             WHERE s#>>'{drawing,layout,background,src}' =
              '/api/admin/clubs/'||i.club_id||'/training-plans/images/'||i.image_id)"""


def checks(source=False):
    return "\n".join(f"SELECT 1 / (NOT EXISTS ({query}))::int;" for query in validate(source))


def transform(container, key):
    script = f"""BEGIN;
    SET LOCAL TIME ZONE 'UTC';
    SET LOCAL session_replication_role = replica;
    SET LOCAL myteam.key = '{key}';
    SET LOCAL myteam.verify = 'off';
    {functions()}
    {checks(source=True)}
    CREATE TEMP TABLE names AS
      SELECT p.id original, pg_temp.person(p.full_name) name, l.id payment
      FROM public.players p LEFT JOIN public.payment_logs l ON l.player_id=p.id;
    CREATE INDEX ON names(original);
    CREATE INDEX ON names(payment);
    {chr(10).join(changes())}
    SET LOCAL session_replication_role = origin;
    SET LOCAL myteam.verify = 'on';
    {checks()}
    COMMIT;"""
    sql(container, script)


def fingerprints(container, key):
    """Compare keyed digests, including UUIDs embedded in keys, arrays and JSON."""
    queries = []
    for table, columns in RULES.items():
        name = "public." + ident(table)
        values = []
        for column, (ty, rule) in columns.items():
            c = ident(column)
            if ty in ("uuid", "_uuid") or ty.startswith(("text", "varchar", "_text")):
                if rule in (*FIXED, *PATTERNS, "action", "dates", "fields", "migration") and rule not in (
                        "job", "origin", "group", "scope", "occurrence"):
                    continue
                values.append(f"to_jsonb({c})")
            elif ty == "jsonb":
                # Date, amount and enum strings intentionally survive JSON reconstruction.
                # Compare UUIDs from every JSON value and the sensitive report name separately.
                queries.append(f"""SELECT pg_temp.token(lower(m[1])) FROM {name},
                    regexp_matches({c}::text,'({UUID})','gi') m""")
                if rule == "json:report":
                    values.append(f"to_jsonb({c}->>'fullName')")
            if ty == "bytea":
                queries.append(f"SELECT sha256({c}) FROM {name} WHERE {c} IS NOT NULL")
        if values:
            data = "jsonb_build_array(" + ",".join(values) + ")"
            queries.append(f"""SELECT pg_temp.token(lower(s)) FROM {name},
              jsonb_path_query({data}, 'strict $.** ? (@.type() == "string")') x,
              LATERAL (SELECT x#>>'{{}}' s) a WHERE length(s)>0""")
            queries.append(f"""SELECT pg_temp.token(lower(m[1])) FROM {name},
              regexp_matches({data}::text,'({UUID})','gi') m""")
    # Keep only opaque hashes in memory. A single shared value in sensitive fields is a refusal.
    script = f"""BEGIN; SET LOCAL jit = off; SET LOCAL myteam.key = '{key}'; {functions()}
    SELECT DISTINCT encode(h,'hex') FROM ({' UNION ALL '.join(queries)}) hashes(h);
    ROLLBACK;"""
    return set(sql(container, script).splitlines())


def receipt(container):
    """Bind the final check to every restored row, including duplicate rows."""
    queries = []
    for table in RULES:
        queries.append(f"""SELECT {quote(table)}, count(*),
        sha256(convert_to(coalesce(string_agg(h,'' ORDER BY h),''),'UTF8'))
        FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') h
              FROM public.{ident(table)} t) rows""")
    result = sql(container, "SET TIME ZONE 'UTC'; SELECT json_object_agg(name, json_build_array(n,h)) FROM ("
                 + " UNION ALL ".join(queries) + ") summary(name,n,h);")
    data = json.loads(result)
    require(data.keys() == RULES.keys())
    return data


def verify(container, key, original, expected):
    inspect(container)
    sql(container, f"""BEGIN; SET LOCAL TIME ZONE 'UTC';
        SET LOCAL myteam.key = '{key}'; SET LOCAL myteam.verify = 'on';
        {functions()} {checks()} ROLLBACK;""")
    require(receipt(container) == expected)
    require(original.isdisjoint(fingerprints(container, key)))


def dump(container, destination):
    with destination.open("xb") as file:
        result = subprocess.run(["podman", "exec", container, "pg_dump", "-Fc", "--no-owner",
                                 "--no-privileges", "-h", "/tmp", "-U", "postgres", "postgres"],
                                stdout=file, stderr=subprocess.DEVNULL, timeout=300)
        require(result.returncode == 0 and file.tell() > 0)


def make_copy(source, folder):
    label = "myteam.restore.run=" + secrets.token_hex(24)
    key = secrets.token_hex(32)
    output = folder / "checked.dump"
    with restore.container("myteam", restore.IMAGE, label) as first:
        restore.load_dump(first, source, "myteam")
        source.unlink()
        inspect(first)
        original = fingerprints(first, key)
        transform(first, key)
        expected = receipt(first)
        dump(first, output)
    with restore.container("staging", restore.IMAGE, label) as second:
        restore.load_dump(second, output, "staging")
        verify(second, key, original, expected)
    return output, {name: data[0] for name, data in expected.items()}
