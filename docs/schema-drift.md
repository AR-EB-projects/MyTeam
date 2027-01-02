# Schema drift between the migrations and `schema.prisma`

Status: 15 Dec 2026, `master` at `70dd56eb`. This document describes the differences. It changes nothing. The CI drift check (`scripts/ci/check-migration-drift.mjs`) accepts these 61 known statements and fails on new ones.

## How the drift was measured

1. Apply all 147 migrations to an empty PostgreSQL 18 database (`prisma migrate deploy`).
2. Run `prisma migrate diff --from-url <that database> --to-schema-datamodel prisma/schema.prisma --script`.

The output has 61 statements. Each statement is a change that Prisma would make to the database so that it matches `schema.prisma`. **Nobody applies these statements.** They only show where the two descriptions differ.

This compares the migrations with the schema. It does not compare the production database. Production can have more differences: migration `20261130120000_restore_untracked_schema` says that some objects were made outside the migrations. Remediation step 0 checks production.

## Summary

| Group | Statements | Runtime risk | Tooling risk |
| --- | --- | --- | --- |
| 1. Foreign key `ON UPDATE` and `ON DELETE` details | 36 | None | Low |
| 2. Foreign keys and indexes to `fields` that the schema does not model | 10 | None | Medium |
| 3. Legacy columns `players.avatar_url` and `players.nfc_tag_id` | 2 | None | High |
| 4. Backup table `player_fee_migration_backup` | 1 | None | High |
| 5. Column defaults that only the database has | 9 | None | Medium |
| 6. `training_date_times` is `NOT NULL` in the database, optional in the schema | 3 | Low | Low |

- **Runtime risk:** the running application can fail or store wrong data because of the difference.
- **Tooling risk:** someone runs `prisma migrate dev` or `prisma db push`, and Prisma makes a migration that contains these statements. If that migration reaches production, it removes data or protection. The CI migration safety check refuses most of these statements (`DROP COLUMN`, `DROP TABLE`) in new migrations, but not dropped foreign keys, indexes or defaults.

## 1. Foreign key details (36 statements, runtime risk none, tooling risk low)

18 foreign keys are dropped and added again with other actions:

- `attendance_memberships_player_id_fkey`, `player_report_archives_club_id_fkey`, `players_billing_coach_group_id_fkey`
- `club_finance_categories_club_id_fkey`, `club_finance_entries_club_id_fkey`, `club_finance_entries_category_id_club_id_fkey`
- `club_calculator_subscriptions_club_id_fkey`, `club_calculator_prices_club_id_fkey`, `club_calculator_payments_club_id_fkey`, `club_calculator_grants_club_id_fkey`, `club_calculator_grants_payment_id_fkey`, `club_calculator_changes_club_id_fkey`
- `club_training_plan_subscriptions_club_id_fkey`, `club_training_plan_prices_club_id_fkey`, `club_training_plan_payments_club_id_fkey`, `club_training_plan_grants_club_id_fkey`, `club_training_plan_grants_payment_id_fkey`, `club_training_plan_changes_club_id_fkey`

Difference: in the database, the `ON UPDATE` action is the default `NO ACTION`. The schema uses the Prisma default `ON UPDATE CASCADE`. The `ON DELETE` actions are the same, with one exception: `club_finance_entries_category_id_club_id_fkey` is `NO ACTION` in the database and `RESTRICT` in the schema.

Why there is no runtime risk: all referenced keys are UUID primary keys (or `club_id` keys). The application never changes them, so `ON UPDATE` never runs. `NO ACTION` and `RESTRICT` are different only for deferred constraints, and the project has none.

Cause: the migrations were written by hand, without `ON UPDATE CASCADE`.

## 2. Foreign keys to `fields` (10 statements, runtime risk none, tooling risk medium)

- Foreign keys `clubs_training_field_id_fkey`, `coach_groups_training_field_id_fkey`, `club_training_group_schedules_training_field_id_fkey`, `club_training_schedule_groups_training_field_id_fkey`, `club_custom_training_groups_training_field_id_fkey` (`ON DELETE SET NULL ON UPDATE CASCADE`).
- Their indexes `*_training_field_id_idx` (5).

Difference: migration `20260503010000_add_training_fields` made these foreign keys and indexes. The schema has the `trainingFieldId` columns but no `@relation`, so Prisma does not know them.

Tooling risk: a generated migration would drop the foreign keys. Then deleting a field would leave IDs that point to nothing, and the queries would get slower without the indexes.

## 3. Legacy columns (2 statements, runtime risk none, tooling risk high)

- `players.avatar_url` and `players.nfc_tag_id` (both `TEXT`, nullable), and the unique index `players_nfc_tag_id_key`.

Difference: migration `20260314120000_replace_schema_with_clubs_players_payment_logs` made the columns. The schema no longer has them. Migration `20261130120000_restore_untracked_schema` removes the `NOT NULL` constraint from `nfc_tag_id` only if the column exists and has this constraint.

The production backup of 2027-01-02 shows that production has neither column. A generated migration could remove the columns and their data from other databases.

## 4. Backup table (1 statement, runtime risk none, tooling risk high)

- `player_fee_migration_backup` (3 columns).

Difference: migration `20261016160000_coach_group_fees` made it to keep the previous player fees "for audit and rollback". The schema does not model it.

Tooling risk: a generated migration would drop the table and the only copy of the previous fees.

## 5. Defaults that only the database has (9 statements, runtime risk none, tooling risk medium)

- `id DEFAULT gen_random_uuid()` on `club_calculator_grants`, `club_training_plan_grants`, `partner_discounts`, `team_discount_configs`.
- `updated_at` defaults on `iris_payments`, `limited_training_events`, `training_sessions`, `training_session_players`.
- `partner_discounts.terms`, `player_report_archives.coach_group_ids` and `custom_group_ids` defaults.

Why there is no runtime risk: Prisma always sends these values. The database defaults are used only by raw SQL inserts (in migrations and raw queries).

Tooling risk: a generated migration would drop the defaults. Then a raw SQL insert that does not give these columns would fail.

## 6. `training_date_times` (3 statements, runtime risk low, tooling risk low)

- `clubs`, `club_training_group_schedules` and `club_training_schedule_groups`: the database has `jsonb NOT NULL DEFAULT '{}'`. The schema has `Json?`.

Runtime risk: the Prisma types allow `null`. A server write of `null` (`Prisma.DbNull`) would fail with a database error. No such write was found. (`AttendanceDashboard.tsx` sets `trainingDateTimes: null` only in a browser object, not in a database write.)

Cause: the migrations made the columns `NOT NULL`, and the schema kept them optional.

## Remediation plan (proposal, needs approval for each step)

Step 0 (read-only check of production, needs approval): on the VPS, compare the production structure with a database that the migrations build, for example `pg_dump --schema-only` of both and `diff`. This changes nothing. It shows objects that exist only in production.

Step 1 (schema only, no migration, no database change): change `schema.prisma` so that it describes the database. After each change, `prisma migrate diff` must show fewer statements and no new ones, and `prisma generate` and the type check must pass.

- Group 1: add `onUpdate: NoAction` to the 18 relations, and `onDelete: NoAction` to the finance category relation.
- Group 2: add the `fields` relations with `onDelete: SetNull` and `@@index([trainingFieldId])`.
- Group 5: add `@default(dbgenerated("gen_random_uuid()"))` and the other defaults.
- Group 6: change the three fields to `Json @default("{}")`. This changes the TypeScript types, so the code that reads them must be checked.

Step 2 (legacy objects, needs a decision and a production check):

- Group 3: decide whether to add `avatar_url` and `nfc_tag_id` to the schema as legacy fields or to remove them with a reviewed contract migration after a backup.
- Group 4: decide how long to keep `player_fee_migration_backup`. Describe it in the schema, or export it and remove it with a reviewed contract migration.

Until the drift is zero: do not run `prisma migrate dev` or `prisma db push` against a shared or production database, and read each generated migration for the statements above before you commit it.
