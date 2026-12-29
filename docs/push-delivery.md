# Push delivery policy and report (Phase 2b)

The Node server writes one private UTC startup report. It reads the effective process environment after Next.js loads the configuration. The server checks the runtime value of `APP_ENV` before each dispatch. It permits delivery only when this value is exactly production. The configured `PUSH_DELIVERY` mode is for the report. In production, all values retain the existing delivery behavior. Do not start a staging instance with real credentials or subscriptions. The public health route reports database availability only.

| APP_ENV | PUSH_DELIVERY | Report |
| --- | --- | --- |
| production | absent | on |
| production | off | off |
| production | other value | on with a separate error |
| staging | staging-test with a valid expiry | staging-test |
| any other combination | any | off |

Use UTC for `PUSH_TEST_EXPIRES_AT`. Use the format `YYYY-MM-DDTHH:mm:ssZ` or include three digits for milliseconds. At startup, the expiry must be in the future and at most seven days away. The report describes the requested mode only. It cannot authorize a device or confirm delivery. Outside production, the effective decision is always disabled, including during a valid staging test window. The startup report includes the effective decision.

## Subscription records

One PostgreSQL transaction adds nullable text columns to the three subscription tables. Each lock acquisition can wait up to 500 ms. Earlier tables can remain locked while later statements wait. Schedule the migration during low activity. A timeout aborts the transaction. Stop the deployment on any migration error. Check the migration record and actual columns before any separately approved recovery. Do not automatically retry.

On insert, the server validates the configured uncompressed P-256 public point. It stores the first 16 bytes of SHA-256 of that point as 32 lowercase hexadecimal characters. Missing or invalid keys give `NULL`. The client cannot supply the value. Updates preserve the original value even when the device becomes active again. No backfill or key rotation is necessary.

A new row can refer to an existing endpoint. A copied record can include a matching key ID. The ID records server configuration only. Future staging tests require separate verified credentials, a dedicated synthetic scope and independent approval of each device registered on staging. Exclude all copied and unknown devices. Keep live staging delivery unavailable until isolation passes verification.

## Release checks

1. Obtain separate approval for an isolated backup restore rehearsal. Complete it before the production migration.
2. Obtain separate approval for the production configuration change. Protect the backup with a root-only directory and a root-owned file with mode 0600. Verify the copy. Check configuration sources for conflicts. Keep the existing VAPID keys.
3. Require a reviewed commit, successful CI, a fresh completed database backup and explicit merge approval. A merge to `master` updates staging only. A production release needs a separate approval. See [releases](release.md).
4. Match the new server start time to the deployment. Require a new UTC log entry with this content.

```text
[push] delivery mode: on (report only) production=true deliveryUnset=true baseUrlMatches=true vapidPresent=true effectiveAllowed=true
```

The flags check the production environment, absence of the override, the expected base URL, a valid public point and nonempty private key and subject. They do not prove that the keys match or that a provider accepted a request. Stop on a missing or unexpected report.

5. Check the revision, migration status, process status, login page, assets and health. Compare errors and normal activity with the baseline. Do not trigger jobs, payments or test messages.
6. Observe for at least 24 hours. Record subscription changes, normal pushes, history, payment settlement, reminder jobs and other integrations. Mark each unobserved operation as unverified. Include weekly jobs. Obtain explicit operational acceptance for the release.
7. On failure, stop and report. Any application rollback requires separate approval. Revert the affected application changes in a reviewed PR. Keep the applied migration, columns and Prisma mappings. Do not restore the database automatically.

## Disabled delivery

The public key and registration APIs give HTTP 503. Authorized subscription reads and deletions remain available. Existing device keys and activity records are preserved during suppression. Do not create a retry or a replay job.

A text notice can save in the local inbox. The API counts confirmed inbox saves and skipped or failed local writes separately from device failures. A blocked device count is obtained without selecting its credentials. A count error gives an unknown total. The six automatic jobs skip all work, including local rollover and age updates.
