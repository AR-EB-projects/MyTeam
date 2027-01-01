"""Independent audit of restored rows. Never log a value from either database."""
from collections import Counter
from datetime import date
from decimal import Decimal
import hashlib
import json
import re
import unicodedata
import uuid

# Equality is limited to the following audited columns. Amounts and counters
# preserve accounting and attendance. Calendar fields preserve schedules.
# Closed vocabularies, display colors and system actors have no free text.
# JSON permits only specific structural keys and typed values (see below).
# UUIDs must be remapped everywhere. All other text must change or disappear.
EMPTY = set("admin_notifications admin_push_subscriptions bug_report_images bug_reports facebook_birthday_posts facebook_connect_attempts facebook_page_connections platform_admin_push_subscriptions player_notifications push_subscriptions".split())
POLICY = {
    "action": (
        "club_calculator_changes.action club_subscription_changes.action "
        "club_training_plan_changes.action page_clicks.action "
        "partner_discount_usage.action "),
    "actor": (
        "calculator_price_revisions.actor_id club_calculator_changes.actor_id "
        "club_calculator_payments.created_by club_calculator_payments.voided_by "
        "club_subscription_changes.actor_id club_subscription_payments.created_by "
        "club_subscription_payments.voided_by club_training_plan_changes.actor_id "
        "club_training_plan_payments.created_by club_training_plan_payments.voided_by "
        "sent_messages.sender_user_id training_notes.created_by_user_id "
        "training_plan_price_revisions.actor_id "),
    "age": (
        "players.age "),
    "amount": (
        "calculator_price_revisions.lifetime calculator_price_revisions.monthly "
        "calculator_price_revisions.yearly club_calculator_grants.amount "
        "club_calculator_payments.total club_calculator_prices.amount "
        "club_finance_entries.amount club_subscription_fees.amount "
        "club_subscription_payment_months.amount club_subscription_payments.total "
        "club_training_plan_grants.amount club_training_plan_payments.total "
        "club_training_plan_prices.amount clubs.default_payment_amount "
        "coach_groups.payment_amount iris_payments.amount "
        "payment_logs.amount player_fee_migration_backup.club_amount "
        "player_fee_migration_backup.previous_amount players.payment_amount "
        "training_plan_price_revisions.lifetime training_plan_price_revisions.monthly "
        "training_plan_price_revisions.yearly "),
    "billing": (
        "calculator_price_revisions.billing_mode club_calculator_payments.billing_mode "
        "club_calculator_prices.billing_mode club_calculator_subscriptions.billing_mode "
        "club_training_plan_payments.billing_mode club_training_plan_prices.billing_mode "
        "club_training_plan_subscriptions.billing_mode training_plan_price_revisions.billing_mode "),
    "birthdate": (
        "players.birth_date "),
    "card": (
        "cards.cardCode "),
    "category": (
        "club_matches.category "),
    "code": (
        "partner_discounts.code "),
    "color": (
        "club_custom_training_groups.color club_finance_categories.color "
        "partner_discounts.theme_color "),
    "counter": (
        "calculator_price_revisions.revision club_calculator_subscriptions.version "
        "club_custom_training_groups.training_duration_minutes club_custom_training_groups.training_weekdays "
        "club_custom_training_groups.training_window_days club_finance_categories.expense_sort_order "
        "club_finance_categories.revenue_sort_order club_finance_categories.sort_order "
        "club_matches.away_score club_matches.duration_minutes "
        "club_matches.home_score club_matches.max_spots "
        "club_matches.team_groups club_subscriptions.version "
        "club_training_group_schedules.team_group club_training_group_schedules.training_duration_minutes "
        "club_training_group_schedules.training_weekdays club_training_group_schedules.training_window_days "
        "club_training_plan_subscriptions.version club_training_schedule_groups.team_groups "
        "club_training_schedule_groups.training_duration_minutes club_training_schedule_groups.training_weekdays "
        "club_training_schedule_groups.training_window_days clubs.default_online_training_credits "
        "clubs.overdue_day clubs.overdue_hour "
        "clubs.overdue_minute clubs.reminder_day "
        "clubs.reminder_hour clubs.reminder_minute "
        "clubs.second_reminder_day clubs.second_reminder_hour "
        "clubs.second_reminder_minute clubs.third_reminder_day "
        "clubs.third_reminder_hour clubs.third_reminder_minute "
        "clubs.training_duration_minutes clubs.training_weekdays "
        "clubs.training_window_days coach_groups.training_duration_minutes "
        "coach_groups.training_weekdays coach_groups.training_window_days "
        "cron_job_runs.run_month cron_job_runs.run_year "
        "field_pieces.sort_order iris_payments.training_credits "
        "limited_training_events.max_spots limited_training_events.team_group "
        "players.remaining_training_credits players.team_group "
        "sent_messages.recipient_count team_discount_configs.order "
        "team_discount_configs.team_group training_microcycles.revision "
        "training_plan_documents.revision training_plan_price_revisions.revision "
        "training_session_players.team_group training_sessions.team_group "
        "training_sessions.team_groups training_sessions.training_duration_minutes "),
    "currency": (
        "club_finance_entries.currency iris_payments.currency "
        "payment_logs.currency "),
    "date": (
        "club_calculator_payments.paid_on club_matches.match_date "
        "club_subscription_payments.paid_on club_subscriptions.trial_end_date "
        "club_training_plan_payments.paid_on training_microcycle_groups.week "
        "training_microcycles.week "),
    "dates": (
        "club_custom_training_groups.training_dates club_training_group_schedules.training_dates "
        "club_training_schedule_groups.training_dates clubs.training_dates "
        "coach_groups.training_dates "),
    "digest": (
        "training_images.sha256 "),
    "event": (
        "club_matches.event_type "),
    "field": (
        "fields.field_type "),
    "fields": (
        "clubs.player_fields "),
    "finance": (
        "club_finance_entries.kind "),
    "grant": (
        "club_calculator_grants.kind club_training_plan_grants.kind "),
    "group": (
        "training_microcycle_groups.group_key training_session_documents.group_key "),
    "group-mode": (
        "clubs.training_group_mode "),
    "group-name": (
        "training_microcycle_groups.group_name "),
    "image": (
        "clubs.emblem_url clubs.image_url "
        "images.image_url partner_discounts.logo_url "),
    "jersey": (
        "players.jersey_number "),
    "job": (
        "cron_job_runs.job_name "),
    "jpeg": (
        "training_images.bytes "),
    "json:activity": (
        "players.report_activity "),
    "json:cycle": (
        "training_microcycles.content "),
    "json:details": (
        "club_calculator_changes.details club_subscription_changes.details "
        "club_training_plan_changes.details "),
    "json:document": (
        "training_plan_documents.content "),
    "json:fields": (
        "club_custom_training_groups.training_field_selections club_training_group_schedules.training_field_selections "
        "club_training_schedule_groups.training_field_selections clubs.training_field_selections "
        "coach_groups.training_field_selections "),
    "json:layout": (
        "training_plans.layout "),
    "json:paid": (
        "iris_payments.quoted_paid_dates "),
    "json:recurrences": (
        "coach_groups.training_recurrences "),
    "json:report": (
        "player_report_archives.report "),
    "json:request": (
        "club_calculator_payments.request club_training_plan_payments.request "),
    "json:times": (
        "club_custom_training_groups.training_date_times club_training_group_schedules.training_date_times "
        "club_training_schedule_groups.training_date_times clubs.training_date_times "
        "coach_groups.training_date_times "),
    "label:Група": (
        "club_custom_training_groups.name club_training_schedule_groups.name "),
    "label:Документ": (
        "training_plan_documents.title "),
    "label:Игрище": (
        "fields.name "),
    "label:Категория": (
        "club_finance_categories.name "),
    "label:Клуб": (
        "clubs.name "),
    "label:Отбор": (
        "coach_groups.name "),
    "label:План": (
        "training_plans.title "),
    "label:Правила": (
        "club_rules_documents.name "),
    "label:Раздел": (
        "training_plan_categories.name "),
    "label:Сектор": (
        "field_pieces.name "),
    "location": (
        "club_matches.location "),
    "mode": (
        "club_subscriptions.mode "),
    "month": (
        "calculator_price_revisions.effective_month club_calculator_prices.effective_month "
        "club_subscription_fees.effective_month club_subscription_payment_months.month "
        "club_subscriptions.first_billing_month club_training_plan_prices.effective_month "
        "training_plan_price_revisions.effective_month "),
    "name": (
        "club_finance_entries.player_name players.full_name "
        "sent_message_recipients.player_name training_plans.creator_name "
        "training_session_players.player_name "),
    "name-key": (
        "training_plan_categories.name_key "),
    "occurrence": (
        "training_sessions.occurrence_key "),
    "opponent": (
        "club_matches.opponent "),
    "order": (
        "iris_payments.order_id "),
    "origin": (
        "training_plan_documents.origin_key "),
    "owner": (
        "training_plan_documents.owner_id "),
    "partner": (
        "partner_discount_usage.partner partner_discounts.name "),
    "pdf": (
        "club_rules_documents.document clubs.rules_document "),
    "phone": (
        "partner_discounts.phone_number players.parent_phone "
        "players.player_phone "),
    "reason": (
        "club_match_players.reason_code training_opt_outs.reason_code "
        "training_session_players.reason_code "),
    "recorder": (
        "payment_logs.recorded_by "),
    "reminder": (
        "club_subscription_reminders.key "),
    "scope": (
        "attendance_memberships.scope_key limited_training_events.scope_key "
        "training_notes.scope_key training_sessions.scope_key "),
    "scope-type": (
        "training_sessions.scope_type "),
    "sequence": (
        "club_match_registrations.id cron_job_runs.id "),
    "status": (
        "training_sessions.status "),
    "terms": (
        "partner_discounts.terms "),
    "text": (
        "club_calculator_payments.note club_finance_entries.description "
        "club_match_players.reason_text club_matches.description "
        "club_subscription_payments.note club_training_plan_payments.note "
        "partner_discounts.badge_text partner_discounts.call_button_text "
        "partner_discounts.description partner_discounts.store_button_text "
        "payment_waivers.reason players.coach_note "
        "sent_messages.body training_notes.note "
        "training_opt_outs.reason_text training_plans.description "
        "training_plans.requirements training_session_players.reason_text "
        "training_sessions.note "),
    "text-id": (
        "cards.id "),
    "time": (
        "club_custom_training_groups.training_time club_matches.match_time "
        "club_training_group_schedules.training_time club_training_schedule_groups.training_time "
        "clubs.training_time coach_groups.training_time "
        "training_sessions.training_time "),
    "timezone": (
        "clubs.reminder_tz "),
    "waiver": (
        "payment_waivers.created_by "),
    "weight": (
        "players.weight "),
}
COLUMNS = {path: kind for kind, paths in POLICY.items() for path in paths.split()}

VOCABULARY = {
    "billing": "monthly yearly lifetime", "category": "friendly official",
    "event": "match duel competition participation tournament",
    "field": "football basketball tennis volleyball boxing karate swimming",
    "finance": "revenue expense", "grant": "trial contract paid free",
    "group-mode": "team_group custom_group", "mode": "trial contract paid",
    "reason": "injury sick other limited_event", "recorder": "admin member irispay",
    "scope-type": "club teamGroup trainingGroup customGroup coachGroup",
    "status": "scheduled cancelled", "timezone": "Europe/Sofia", "waiver": "admin coach",
    "currency": "BGN EUR", "fields": "rank weight age jerseyNumber teamGroup",
    "page_clicks": """unknown page_visit chatbot_option_fees chatbot_option_schedule
        chatbot_option_communication chatbot_option_discounts chatbot_option_other chatbot_cta_call chatbot_cta_form""",
    "partner_discount_usage": "view copy link_click",
    "club_subscription_changes": "setup initial_trial configure contract trial start_paid fee payment void",
    "club_calculator_changes": "configure price grant payment restore void",
    "club_training_plan_changes": "configure price grant payment restore void",
}
MONTH = r"[0-9]{4}-(?:0[1-9]|1[0-2])"
DAY = MONTH + r"-(?:0[1-9]|[12][0-9]|3[01])"
CLOCK = r"(?:[01][0-9]|2[0-3]):[0-5][0-9]"
IDENTIFIER = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
UUID = re.compile(IDENTIFIER + r"|[0-9a-f]{32}", re.I | re.ASCII)
FORMATS = {
    "date": DAY, "month": MONTH, "time": CLOCK, "color": r"#[a-fA-F0-9]{6}",
    "reminder": f"(trial|paid):{DAY}:(1|7|expired)|overdue:{MONTH}",
    "scope": f"club|team_group:[0-9]{{1,4}}|(training|coach|custom)_group:{IDENTIFIER}(:session:{IDENTIFIER})?",
    "group": f"(training|custom):{IDENTIFIER}", "occurrence": f"|{IDENTIFIER}",
    "job": f"monthly_status_rollover(:{IDENTIFIER})?",
    "origin": f"private|{IDENTIFIER}/(training|custom):{IDENTIFIER}/{IDENTIFIER}",
    "order": f"myclub-{IDENTIFIER}", "text-id": IDENTIFIER,
    "owner": f"env-admin|(coach-group:)?{IDENTIFIER}",
    "actor": f"migration|env-admin|(coach-group:)?{IDENTIFIER}",
    "phone": "000[0-9]{9}", "jersey": "[0-9]{1,2}", "card": "TEST[A-F0-9]{12}",
    "code": "DEMO[a-f0-9]{12}", "digest": "[a-f0-9]{64}",
    "name": (
        "(?:(Ива|Лия|Иво|Ана|Яна|Ема|Мия|Ева|Дея|Ясен|Жана|Лора|Вера|Мила|Рая|Крис|"
        "Петър|Мария|Иван|Стефан|Никола|Даниела|Борислав|Екатерина|Радостин|Теодора|Димитър|"
        "Александра|Кристина|Васил|Михаил|Антония|Виктор|Симона|Росица|Калоян|Георги|Антон|Валентин|Елена)"
        "|Проб[бвгджзклмнпрстфх]{8}) "
        "((Фиктин|Пробинов|Деминов|Мниминов|Макетинов|Сценариев|Тестинов|Измислиев) )?"
        "(Фикт|Проб|Дем|Мним|Макет|Измисл|Тест|Сценар|Приказ|Игров|Сънов|Образ)"
        "[бвгджзклмнпрстфх]{0,8}(анов|ев|инов|унов|илов|янов|иновски|овски|арев|енов|исов|иров)"),
    "partner": "Партньор", "text": "Демо", "location": "Демо игрище", "opponent": "Демо отбор",
    "name-key": "раздел", "group-name": "Група",
}
for label in ("partner", "text", "location", "opponent", "name-key", "group-name"):
    FORMATS[label] += " [a-f0-9]{12}"

# These are hashes of the public, fixed placeholders. A JPEG carries a fresh
# 32-byte comment, so the hash covers the image after its comment.
PLACEHOLDERS = {
    "jpeg": "d2300276ac46721731cf6517cdc56aaa469af162bf2d1b9319821e521e06c442",
    "image": "1d686092a5a4a85562e98a3594552ad412461c1709b94dfaee30664442ea6ae8",
    "pdf": "ec302e2f9ff4bb276585456bda0321449fd06f132839c1e9082423076a6122d3",
}


def normalized(s):
    return unicodedata.normalize("NFKC", s).casefold()


def strings(value):
    if isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)
    elif isinstance(value, str):
        yield value


def national_digits(s, *, bare_country=False):
    text = unicodedata.normalize("NFKC", s)
    digits = "".join(str(unicodedata.decimal(c)) for c in text if c.isdecimal())
    if digits.startswith("00359"):
        digits = digits[5:]
    elif text.lstrip().startswith("+") and digits.startswith("359"):
        digits = digits[3:]
    elif bare_country and digits.startswith("359") and len(digits) in (11, 12):
        digits = digits[3:]
    return digits.lstrip("0")


class Sources:
    def __init__(self):
        self.ids = set()
        self.surnames = set()
        self.names = set()
        self.phones = set()

    def add(self, path, value):
        if value is None:
            return
        kind = COLUMNS.get(path)
        # Hex-encoded images and checksums are not UUID text. Check their bytes separately.
        if kind in ("jpeg", "digest", "pdf") or path == "_prisma_migrations.checksum":
            return
        name = value if kind == "name" else None
        if kind == "json:report":
            name = value.get("fullName")
        if name:
            words = re.findall(r"[^\W_]+", normalized(name))
            self.surnames.update(words[1:])
            if len(words) > 1:
                self.names.add(" ".join(words))
        for s in strings(value):
            if kind == "phone":
                for digits in (national_digits(s), national_digits(s, bare_country=True)):
                    if len(digits) >= 7:
                        self.phones.add(digits)
            self.ids.update(x.replace("-", "").lower() for x in UUID.findall(s))

    def numeric_leak(self, value):
        if isinstance(value, dict):
            return any(self.numeric_leak(v) for v in value.values())
        if isinstance(value, list):
            return any(self.numeric_leak(v) for v in value)
        if not isinstance(value, (Decimal, int, float, str)):
            return False
        digits = format(value, "f") if isinstance(value, Decimal) else str(value)
        if not re.fullmatch(r"-?\d+(?:\.\d+)?", digits):
            return False
        return any(national_digits(part) in self.phones for part in (digits, digits.split(".")[0]))

    def leaks(self, value, words=True):
        for s in strings(value):
            s = normalized(s)
            if any(x.replace("-", "") in self.ids for x in UUID.findall(s)):
                return True
            if not words:
                continue
            if self.phones and any(national_digits(m[0]) in self.phones
                                   for m in re.finditer(r"\+?\d(?:[\s().-]*\d){6,}", s)):
                return True
            words = re.findall(r"[^\W_]+", s)
            if self.surnames.intersection(words) or " ".join(words) in self.names:
                return True
        return False


def mapped(key, original):
    if original is None:
        return None
    canonical = str(uuid.UUID(original))
    digest = hashlib.sha256(f"{key}:{canonical}".encode()).hexdigest()
    return str(uuid.UUID(digest[:12] + "4" + digest[13:16] + "a" + digest[17:32]))


def actor(key, original):
    if original in ("migration", "env-admin"):
        return original
    prefix = "coach-group:" if original.startswith("coach-group:") else ""
    identity = original.removeprefix(prefix)
    if not UUID.fullmatch(identity):
        prefix = ""
        identity = hashlib.md5(original.encode()).hexdigest()
    return prefix + mapped(key, identity)


def age_on(birth, today):
    if not birth or birth > today:
        return None
    return today.year - birth.year - ((today.month, today.day) < (birth.month, birth.day))


def placeholder(kind, value):
    if kind == "image":
        data = value.encode()
    else:
        data = bytes.fromhex(value.removeprefix("\\x"))
    if kind == "jpeg":
        if not data.startswith(bytes.fromhex("ffd8fffe0022")):
            return False
        data = data[:2] + data[38:]
    return hashlib.sha256(data).hexdigest() == PLACEHOLDERS[kind]


def bounded_counter(path, old):
    field = path.split(".")[1]
    limits = {
        "training_weekdays": (1, 7), "training_window_days": (0, 366), "max_spots": (1, 200),
        "home_score": (0, 999), "away_score": (0, 999), "training_credits": (1, 999),
        "default_online_training_credits": (0, 999), "remaining_training_credits": (0, 999999),
        "version": (0, 999999),
        "revision": (1, 999999), "recipient_count": (0, 999999),
        "sort_order": (0, 999999), "expense_sort_order": (0, 999999), "revenue_sort_order": (0, 999999),
        "duration_minutes": (1, 1440), "training_duration_minutes": (1, 1440),
    }
    if field in ("team_group", "team_groups", "run_year", "run_month"):
        return old
    if path.startswith("clubs.") and field.endswith(("_day", "_hour", "_minute")):
        low, high = {"day": (1, 28), "hour": (0, 23), "minute": (0, 59)}[field.split("_")[-1]]
    else:
        low, high = limits[field]
    if isinstance(old, list):
        return [min(high, max(low, n)) for n in old]
    return min(high, max(low, old))


def valid(path, old, new, row, key, today, source_id=None):
    kind = COLUMNS.get(path)
    if kind == "age":
        birth = row["birth_date"]
        return new == age_on(date.fromisoformat(birth) if birth else None, today)
    if kind == "time" and old == "" and path.endswith(".training_time"):
        return new is None
    if path == "partner_discounts.theme_color" and old is not None and not re.fullmatch(FORMATS["color"], old):
        return new is None
    if kind is None:
        return new is None
    if old is None or new is None:
        return old is new or (kind in ("jersey", "phone") and not (old or "").strip() and new is None)
    if kind == "birthdate":
        return old != new and old[:4] == new[:4]
    if kind == "weight":
        return 20 <= new <= 90 and int(new) == new and old != new
    if kind == "jersey":
        return re.fullmatch(FORMATS[kind], new) and int(new) != (int(old) if re.fullmatch("[0-9]{1,2}", old.strip()) else -1)
    if kind == "terms":
        return new == []
    if kind == "counter":
        if path.endswith((".team_group", ".team_groups")):
            return new == old and all(0 <= n <= 9999 for n in (new if isinstance(new, list) else [new]))
        if path == "cron_job_runs.run_year":
            return new == old and 1 <= new <= 9999
        if path == "cron_job_runs.run_month":
            return new == old and 1 <= new <= 12
        return path != "team_discount_configs.order" and new == bounded_counter(path, old)
    if kind == "amount":
        return new == old
    if kind == "sequence":
        return new == row["id"]
    if kind == "action":
        kind = path.split(".")[0]
        if kind == "page_clicks" and old not in VOCABULARY[kind].split():
            return new == "unknown"
    if kind in VOCABULARY:
        words = VOCABULARY[kind].split()
        return new == old and all(s in words for s in (new if isinstance(new, list) else [new]))
    if kind == "dates":
        return new == old and all(re.fullmatch(DAY, day) for day in new)
    if kind == "jpeg":
        comment = hashlib.sha256(f"{key}:{source_id}".encode()).hexdigest()
        return new[14:78] == comment and placeholder(kind, new)
    if kind == "digest":
        return new == hashlib.sha256(bytes.fromhex(row["bytes"][2:])).hexdigest()
    if kind in PLACEHOLDERS:
        return placeholder(kind, new)
    if kind == "json:times":
        populated = {day: time for day, time in old.items()
                     if re.fullmatch(DAY, day) and time and time.strip()}
        return new == populated and json_valid("times", old, new, key)
    if kind.startswith("json:"):
        return json_valid(kind[5:], old, new, key)
    if kind.startswith("label:"):
        return old != new and re.fullmatch(kind[6:] + " [a-f0-9]{12}", new)
    if not re.fullmatch(FORMATS[kind], new):
        return False
    if kind in ("actor", "owner", "text-id"):
        return new == actor(key, old)
    if kind == "order":
        return new == "myclub-" + actor(key, old.removeprefix("myclub-"))
    if kind in ("origin", "group", "job", "scope", "occurrence"):
        return new == UUID.sub(lambda m: mapped(key, m[0]), old)
    if kind in ("date", "month", "time", "color", "reminder"):
        return new == old
    return old != new

# Dates, amounts, fixed enums and IDs are the only variable leaves.
# These lists also constrain nested objects, including keys supplied by users.
JSON_KEYS = {
    "activity": "from until billingStart",
    "times": "", "fields": "trainingFieldId trainingFieldPieceIds",
    "recurrences": "trainingFieldId trainingFieldPieceIds id trainingTime trainingDurationMinutes weekday excludedDates",
    "report": """id fullName teamGroup isActive isDeleted reportActivity from until billingStart paymentAmount
                  firstBillingMonth paymentWorkflow paymentLogs paidFor paidAt amount currency paymentWaivers waivedFor""",
    "paid": "", "request": "months paidOn note expectedTotal",
    "details": """paymentId months paidOn total amount effectiveMonth oldAmount newAmount expectedTotal note
                   billingMode kind enabled cancelledAt before after previousMode previousTrialEndDate
                   previousFirstBillingMonth mode firstBillingMonth trialEndDate""",
    "cycle": "version format age season half number saturday sunday rows id cells",
    "layout": "version sport surface objects background src x y width height rotation",
    "document": """version session merge sections title organization coaching repetitions duration drawing sourceId
                    layout sport surface objects background src x y width height rotation season halfSeason period
                    microcycle sessionNumber gameMoment objective tasks date day time playerCount equipment
                    absences injuries coach group""",
}
TIMESTAMP = DAY + r"T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)"
JSON_FORMATS = {
    "from": MONTH, "until": MONTH, "months": MONTH, "effectiveMonth": MONTH,
    "firstBillingMonth": f"{MONTH}|{TIMESTAMP}", "previousFirstBillingMonth": MONTH,
    "trialEndDate": DAY, "previousTrialEndDate": DAY, "paidOn": DAY, "after": DAY,
    "excludedDates": DAY, "paidFor": TIMESTAMP, "paidAt": TIMESTAMP, "waivedFor": TIMESTAMP,
    "cancelledAt": TIMESTAMP, "trainingTime": CLOCK, "note": FORMATS["text"],
    "fullName": FORMATS["name"], "title": f"Документ [a-f0-9]{{12}}|{FORMATS['text']}",
    "src": f"/api/admin/clubs/{IDENTIFIER}/training-plans/images/{IDENTIFIER}",
    "paymentWorkflow": "calendar_month|rolling_30_days|training_credits|training_credits_30_days", "currency": "BGN|EUR",
    "billingMode": "monthly|yearly|lifetime", "before": f"monthly|yearly|lifetime|{DAY}",
    "kind": "trial|contract|free", "mode": "paid|trial|contract", "previousMode": "paid|trial|contract",
    "sport": "football", "surface": "full", "merge": "none",
}
for field in ("total", "amount", "oldAmount", "newAmount", "expectedTotal"):
    JSON_FORMATS[field] = r"-?[0-9]{1,12}\.[0-9]{2}"
for field in ("id", "paymentId", "trainingFieldId", "trainingFieldPieceIds", "sourceId"):
    JSON_FORMATS[field] = IDENTIFIER
SECTION_TITLES = {
    "Загрявка", "Фаза №1 (РФК)", "Фаза №2 · Технико-тактическо упражнение",
    "Фаза №3 · Игрова форма / Позиционна игра / Тактика", "Игрова форма / Игра с акцент / Свободна игра",
}


def json_valid(kind, old, new, key):
    source_ids = {mapped(key, v) for s in strings(old) for v in UUID.findall(s)}
    keys = set(JSON_KEYS[kind].split())

    def check(value, field="", parent=""):
        if isinstance(value, dict):
            return all((k in keys or kind in ("fields", "times") and re.fullmatch(DAY, k))
                       and check(v, k, field) for k, v in value.items())
        if isinstance(value, list):
            return (field != "objects" or not value) and all(check(x, field) for x in value)
        if value is None:
            return True
        if type(value) is bool:
            return field in ("isActive", "isDeleted", "billingStart", "enabled")
        if type(value) is int:
            bounds = {"teamGroup": (0, 9999), "weekday": (1, 7), "trainingDurationMinutes": (1, 1440)}
            if field in bounds:
                low, high = bounds[field]
                return low <= value <= high
            if field == "version":
                return value == (1 if kind == "document" and not parent else 2)
            return value == {"x": 50, "y": 50, "width": 80, "height": 80, "rotation": 0}.get(field)
        if not isinstance(value, str):
            return False
        if kind == "paid":
            return re.fullmatch(TIMESTAMP, value)
        if kind == "times":
            return re.fullmatch(CLOCK, value)
        if kind in ("document", "cycle") and value == "":
            return True
        if field == "title" and value in SECTION_TITLES:
            return True
        return (field in JSON_FORMATS and re.fullmatch(JSON_FORMATS[field], value)
                and all(v in source_ids for v in UUID.findall(value)))

    return check(new)


def read(sql, db):
    data = sql(db, """SET TIME ZONE 'UTC';
        SELECT json_build_array(c.relname, a.attname, t.typname)
        FROM pg_class c JOIN pg_attribute a ON c.oid=a.attrelid JOIN pg_type t ON t.oid=a.atttypid
        WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped;
        SELECT format('SELECT json_build_array(%L,t) FROM public.%I t%s',relname,relname,
            CASE WHEN relname IN ('cron_job_runs','club_match_registrations') THEN ' ORDER BY id' ELSE '' END)
        FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
        \\gexec
        SELECT (now() AT TIME ZONE 'Europe/Sofia')::date;""").removesuffix("\n").split("\n")
    types = {}
    rows = {}
    today = date.fromisoformat(data.pop())
    for line in data:
        item = json.loads(line, parse_float=Decimal)
        if len(item) == 3:
            table, field, ty = item
            types.setdefault(table, {})[field] = ty
            rows.setdefault(table, [])
        else:
            table, row = item
            rows[table].append(row)
    return types, rows, today


def identity(table, row, key=None):
    if "id" in row:
        value = row["id"]
        if key and isinstance(value, str):
            return actor(key, value)
        return value
    # Composite keys include the period or group where it distinguishes rows.
    parts = []
    for field, value in sorted(row.items()):
        if field.endswith("_id") or field in ("A", "B"):
            parts.append(mapped(key, value) if key else value)
        elif field in ("week", "key", "group_key"):
            parts.append(UUID.sub(lambda m: mapped(key, m[0]), value) if key else value)
    return tuple(parts)


def discount_positions(rows):
    positions = {}
    counts = Counter()
    for row in sorted(rows, key=lambda row: (row["order"], row["id"])):
        group = row["club_id"], row["team_group"]
        positions[row["id"]] = counts[group]
        counts[group] += 1
    return positions


def group_numbers(before):
    clubs = {table: {r["id"]: r.get("club_id") for r in before.get(table, [])}
             for table in ("players", "training_sessions")}
    groups = {}
    sources = {}
    for table, rows in before.items():
        for row in rows:
            club = row.get("club_id")
            if table == "attendance_memberships":
                club = clubs["players"][row["player_id"]]
            elif table == "training_session_players":
                club = clubs["training_sessions"][row["training_session_id"]]
            numbers = set(row.get("team_groups") or [])
            numbers.add(row.get("team_group"))
            if (row.get("scope_key") or "").startswith("team_group:"):
                numbers.add(int(row["scope_key"].split(":")[1]))
            if table == "player_report_archives" and row.get("report"):
                numbers.add(row["report"].get("teamGroup"))
            numbers.discard(None)
            if numbers:
                sources[id(row)] = club
                groups.setdefault(club, set()).update(numbers)
    mapping = {}
    for club, numbers in groups.items():
        free = (n for n in range(1, 10000) if n not in numbers)
        mapping[club] = {n: n if 0 <= n <= 9999 else next(free) for n in sorted(numbers)}
    return {row: mapping[club] for row, club in sources.items()}


def compare(schema, before, after, key, today, probe=False):
    errors = Counter()
    sources = Sources()
    groups = group_numbers(before)
    for table, rows in before.items():
        for row in rows:
            for field, value in row.items():
                sources.add(table + "." + field, value)
    tested = set()
    for table, fields in schema.items():
        if table in EMPTY:
            if after[table]:
                errors[table] += len(after[table])
            continue
        if table in ("users", "_prisma_migrations"):
            # The migration build supplies fresh metadata and the seed supplies two logins.
            if table == "users":
                passwords = {r["password"] for r in before[table]}
                if len(after[table]) != 2 or any(
                        r["password"] in passwords or not re.fullmatch(r"scrypt:[0-9a-f]{32}:[0-9a-f]{128}", r["password"])
                        for r in after[table]):
                    errors["users.password"] += 1
            elif any(r["logs"] is not None for r in after[table]):
                errors["_prisma_migrations.logs"] += 1
            for row in after[table]:
                if sources.leaks({k: v for k, v in row.items() if k != "checksum"}, words=False):
                    errors[table] += 1
            continue
        if table == "team_discount_configs":
            positions = discount_positions(before[table])
        if table.endswith("_price_revisions"):
            revisions = {n: i for i, n in enumerate(sorted(r["revision"] for r in before[table]), 1)}
        output = {identity(table, row): row for row in after[table]}
        if len(output) != len(after[table]) or len(output) != len(before[table]):
            errors[table] += 1
        for position, old in enumerate(before[table], 1):
            queue = table in ("club_match_registrations", "cron_job_runs")
            new = output.pop(position if queue else identity(table, old, key), None)
            if new is None:
                errors[table] += 1
                continue
            for field, ty in fields.items():
                path = table + "." + field
                value, result = old[field], new[field]
                if value is not None and field == "team_group":
                    value = groups[id(old)][value]
                elif value and field == "team_groups":
                    value = [groups[id(old)][n] for n in value]
                elif field == "scope_key" and value and value.startswith("team_group:"):
                    value = "team_group:" + str(groups[id(old)][int(value.split(":")[1])])

                def accepted(candidate):
                    if ty == "uuid":
                        return candidate == mapped(key, value)
                    if ty == "_uuid":
                        return candidate == ([mapped(key, x) for x in value] if value is not None else None)
                    if ty == "date" and path != "players.birth_date":
                        return value == candidate
                    if ty in ("bool", "timestamp", "timestamptz", "player_status", "billing_status",
                              "payment_workflow", "iris_payment_status", "sent_message_audience"):
                        return value == candidate
                    kind = COLUMNS.get(path)
                    if path == "team_discount_configs.order":
                        return candidate == positions[old["id"]] and not sources.numeric_leak(candidate)
                    if field == "revision" and table.endswith("_price_revisions"):
                        return candidate == revisions[value] and not sources.numeric_leak(candidate)
                    if not valid(path, value, candidate, new, key, today, old.get("id")):
                        return False
                    if kind in ("amount", "counter") or ty == "jsonb":
                        if sources.numeric_leak(candidate):
                            return False
                    if kind == "json:report" and candidate is not None:
                        number = value.get("teamGroup")
                        expected = groups[id(old)][number] if number is not None else None
                        return candidate.get("teamGroup") == expected and not sources.leaks(candidate.get("fullName"))
                    if kind == "name":
                        return not sources.leaks(candidate)
                    return ty == "bytea" or path == "training_images.sha256" or not sources.leaks(candidate, words=False)

                if not accepted(result):
                    errors[path] += 1
                if probe and value is not None and value != result:
                    if accepted(value):
                        errors[path + " omitted transform"] += 1
                    tested.add(path)
        if output:
            errors[table] += len(output)
    if probe:
        # A missing marker must fail the rehearsal, even if the remaining markers pass.
        retained = set(VOCABULARY) | {"counter", "amount", "action", "color", "date", "dates",
                                      "month", "time", "reminder"}
        for table, fields in schema.items():
            if table in EMPTY or table in ("users", "_prisma_migrations"):
                continue
            for field, ty in fields.items():
                path = table + "." + field
                kind = COLUMNS.get(path)
                if ty not in ("uuid", "_uuid", "jsonb", "bytea", "text", "varchar", "_text",
                              "int4", "int8", "float8", "date"):
                    continue
                if ty == "date" and kind != "birthdate":
                    continue
                if kind in retained and path not in ("page_clicks.action", "partner_discounts.theme_color",
                                                     "team_discount_configs.order"):
                    continue
                if path not in tested:
                    errors[path + " missing probe"] += 1
        print("Omitted transforms detected", len(tested), flush=True)
    return errors


def audit(sql, source, restored, key, probe=False):
    schema, before, _ = read(sql, source)
    actual, after, today = read(sql, restored)
    if schema != actual:
        raise ValueError("Column mismatch")
    return compare(schema, before, after, key, today, probe)
