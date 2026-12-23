# Continuous integration

GitHub Actions runs `.github/workflows/ci.yml`. The workflow has no secrets and only read access to the repository. It does not connect to the VPS.

## Show on staging

Each push to `master` starts **Show on staging**. You can also start this workflow manually from `master`. It builds current `master` or merges the selected master and open pull request commits with Git. The resolve and build jobs fetch the exact commits into new Git repositories. The merge uses a fixed commit message, identity and dates. The resolve job checks migration changes in the merge result. The build job checks the merge SHA before it checks out the files. Each fetch uses a read-only token in its environment, also for a private repository. The build has no secrets or dependency cache. The deploy job sends the checked archive to staging only. The cleanup job deletes the artifact. See [Show a version on staging](staging.md#show-a-version-on-staging) for use and database recovery.

## Jobs

| Job | When | What it checks |
| --- | --- | --- |
| `basic` | Each branch push and each pull request to `master` | `npm ci`, `prisma generate`, lint, type check, unit tests, site URL check of the source |
| `build` | Push to master or pull request | `npm run build` without a database or secrets, setting marker check, integration boundary check and site URL check |
| `migrations` | Push to master or pull request | All migrations on an empty PostgreSQL 18 database. On pull requests, also check new schema drift and contract statements in new migrations. |
| `db-tests` | Push to master or pull request | The database tests, `test:finance-concurrency` and `test:training-migration` on PostgreSQL 18 |
| `e2e` | Push to master or pull request | Playwright tests of the production build on PostgreSQL 18 with synthetic data, at 375 px and 1440 px |

CI tests each commit pushed to master. A later master push does not cancel the CI run for an earlier commit. The [production release](release.md) requires all five jobs of the CI push run for current master to finish with success. **Offer release** checks staging and CI when either workflow ends. It adds a release comment to the last merged pull request when the release is ready. **Approve release** checks the checkbox edit and calls the release workflow. **Roll back production** uses the same production lock. It changes production to its previous healthy release.

Each database is a temporary `postgres:18` service container on the GitHub runner. The connection uses `sslmode=disable`, because `src/lib/db.ts` adds `sslmode=require` when the URL has no `sslmode`.

## Safety rules for tests

Vitest checks the destination after it applies HTTP and HTTPS request options. It disables automatic redirects for `fetch`. Mock redirect responses in tests that need them.

- `vitest.setup.ts` runs before each test file. It blocks `fetch`, `http` and `https` requests to hosts other than `localhost`, `127.0.0.1` and `::1`. It also replaces `web-push.sendNotification` with a function that fails. A test that sends push messages must mock `web-push` itself.
- Database tests and scripts call `assertDisposableTestDatabase` from `scripts/ci/testDatabaseGuard.mjs`. They refuse `myteam_db` and `checkin_db` on any host. On a local host, the database name must start with `myteam_ci` (or be the existing `delivery1`). Only outside CI can selected tests use the Neon development database `neondb`. The guard rejects URL parameters that change the database destination (`host`, `hostaddr`, `dbname`, `service`).

## Migration checks

Each new migration with a PostgreSQL `DO` block needs the contract approval marker after review. The block runs during migration and can generate SQL at run time. This rule also applies to blocks that only add data or columns.

Keep a usable default on a new `NOT NULL` column while the previous release can still insert rows. The checker tracks the table and column within one migration file. It requires review if the migration removes the default or sets it to a literal `NULL` and leaves the column required without a usable default. Use the same schema qualification throughout the file. The checker cannot resolve the database search path or evaluate arbitrary expressions. Review changes across migration files together.

Put `-- myteam: contract-approved` on a separate line outside quoted text and block comments. The checker reads SQL comments, strings, quoted identifiers and dollar-quoted bodies in order. It checks common contract statements. In an `ALTER TABLE` statement, it checks column removal, type changes and `SET NOT NULL` with or without the optional `COLUMN` keyword. Review the complete migration for rollback compatibility.

- `scripts/ci/check-migration-drift.mjs` compares `prisma/schema.prisma` with the database that the migrations build. The base branch already has known differences. The check builds a second database from the base branch and fails only on new differences. `docs/schema-drift.md` lists the 61 known differences, their risk and a remediation plan.
- `scripts/ci/check-migration-safety.mjs` fails when a pull request changes or deletes an existing migration. It also fails when a new migration contains a contract statement: `DROP TABLE`, `DROP COLUMN`, `DROP TYPE`, `DROP SCHEMA`, a rename of a table, column, type or enum value, a column type change, `SET NOT NULL`, `TRUNCATE`, or `ADD COLUMN ... NOT NULL` without a default. After the previous release, such a statement can break a rollback. Split the change into expand and contract releases. When a reviewer approves a contract migration, add this line to the migration file: `-- myteam: contract-approved`. A release with such a migration contains no other application change.
- Migration `20261019140000_scope_training_attendance_defaults` reads `_prisma_migrations`. A shadow database does not have that table, so commands that use a shadow database (for example `prisma migrate diff --from-migrations`) fail. The CI checks use real databases instead.

## Site URL check

Staging and production use the same release files. `deploy/vps/build-release` builds the staging release from the Git archive. It checks that the archive has the same files as the Git tree and refuses `export-subst`. Production copies this release on the VPS. The CI build supplies a marker for each runtime setting without a fixed build value. It checks all files in `.next` for these markers after the build. Next.js puts `NEXT_PUBLIC_*` values into the build. `scripts/ci/check-site-urls.mjs` allows these values only in the metadata files `src/app/layout.tsx`, `src/app/robots.ts` and `src/app/sitemap.ts`. It refuses fixed `https://myteam7.com` URLs in the source and in the browser code. Server code that writes links reads `APP_BASE_URL` at runtime (`src/lib/appBaseUrl.ts`).

## Run the checks locally

Use a disposable local PostgreSQL database whose name starts with `myteam_ci`. Never use a shared or production database.

```bash
export DATABASE_URL="postgresql://<user>:<password>@127.0.0.1:5432/myteam_ci?sslmode=disable"
npx prisma migrate deploy
TRAINING_SESSION_DB_TEST=1 RUN_DATABASE_CONCURRENCY_TESTS=1 TRAINING_IMAGE_DB_TEST=1 \
  npx vitest run src/lib/exercise/trainingSession.database.test.ts \
  src/lib/coachTrainingCheckIn.database.test.ts src/lib/exercise/imageStorage.database.test.ts
HEAD_DATABASE_URL="$DATABASE_URL" \
BASE_DATABASE_URL="postgresql://<user>:<password>@127.0.0.1:5432/myteam_ci_base?sslmode=disable" \
  node scripts/ci/check-migration-drift.mjs origin/master
node scripts/ci/check-migration-safety.mjs origin/master
node scripts/ci/check-site-urls.mjs --source
```

## End-to-end tests

Playwright (`playwright.config.ts`, tests in `e2e/`) starts the production build with `next start` on `http://localhost:3100`. Each test runs in two browser projects: a phone (375 × 667) and a desktop (1440 × 900).

- **Data:** `scripts/seed-synthetic.mjs` writes 2 clubs, 3 coach groups, 3 players with cards, 3 trainings and 2 users (`e2e/fixtures.mjs`). All values are invented. The seed first deletes all clubs, players and users. Playwright rejects staging before setup, even with `APP_ENV=staging`. Use a disposable local `myteam_ci*` database for E2E tests. Outside CI, the standalone seed command also accepts a local `myteam_staging` with `APP_ENV=staging`. The seed clears tables linked by foreign keys to clubs or users. Other tables, including platform push subscriptions and cron history, can retain data. Start with an empty database. Never use the seed to sanitize a copy of another database. Do not run that command on staging without explicit approval. Tests that change data write the data again first.
- **No real services:** the server gets only synthetic configuration (generated VAPID keys, `IRISPAY_ENABLED=false`, no Brevo, n8n, Cloudinary, Facebook or Google values). The configuration refuses to start when a `.env` file is in the working folder, because `next start` would load it. Playwright merges server settings with the parent environment. The Node preload script `e2e/server-setup.mjs` keeps only the listed server settings and mocks the installed Web Push client. Vitest and the server use `scripts/ci/testNetwork.mts` to block external fetch, HTTP and HTTPS calls, including HTTPS calls from bundled Web Push code. Browser page requests are restricted to loopback hosts. Service workers are disabled. The server records each attempt to contact an external host and each call to the installed Web Push mock. The test teardown fails if it finds an attempt. This control does not isolate arbitrary processes or network protocols.
- **Coverage:** login and logout states, coach and admin pages, coach write access by coach page, club isolation of trainings and attendance, attendance changes, monthly payments (once per month), the member card page, and `/api/health`.

Use Node 22.22.2 or a compatible version that supports TypeScript type stripping. Run the tests in a clean checkout without `.env`.

```bash
export E2E_DATABASE_URL="postgresql://<user>:<password>@127.0.0.1:5432/myteam_ci_e2e?sslmode=disable"
DATABASE_URL="$E2E_DATABASE_URL" npx prisma migrate deploy
DATABASE_URL="postgresql://build:build@127.0.0.1:1/build?sslmode=disable" NEXT_PUBLIC_SITE_URL=https://myteam7.com npm run build
npx playwright install chromium
npm run test:e2e
```

## Health endpoint

If a query times out, the endpoint continues to return `503` until the query finishes and the cache expires. The next request starts a new check. A late result cannot change the cached status.

`GET /api/health` is public. It returns `200` with `{"status":"ok"}` when the database answers in 2 seconds, and `503` with `{"status":"unavailable"}` otherwise. It shows no versions, configuration, database details or errors. It keeps the result for 5 seconds and sends one database query for parallel requests.

## External delivery policy (Phase 2b)

Run the source import check with `node scripts/ci/check-integration-boundary.mjs --source`. Run the two negative builds with `node scripts/ci/check-integration-boundary.mjs --negative`. After a normal build, run `node scripts/ci/check-integration-boundary.mjs --build .next`. The CLI test is `npm test -- scripts/ci/irisReportIsolation.test.mjs`.

Only an exact server value of production for `APP_ENV` permits external requests. All test environments must use synthetic data and mocked providers. The policy also checks the runtime value before each dispatch. The report CLI and background jobs use the same policy. Test each runtime independently.

Outside production, external actions give a disabled result. Text notices can save local inbox records. The API reports confirmed saves, skips, local failures, and the number of suppressed devices. An unknown device count is null. Automatic jobs skip all work.

Before a release, verify the revision, effective runtime decision, settings presence, and separate process and database isolation. Keep nonproduction provider access blocked. Do not start a previous unguarded revision in a nonproduction runtime with external access.
