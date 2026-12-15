# Push delivery report (Phase 2a)

The Node server writes one private UTC startup report. It reads the effective process environment after Next.js loads the configuration. The report does not control delivery. In this release, even `off` does **not** stop messages. Do not start a staging instance with real credentials or subscriptions. The public health route reports database availability only.

| APP_ENV | PUSH_DELIVERY | Report |
| --- | --- | --- |
| production | absent | on |
| production | off | off |
| production | other value | on with a separate error |
| staging | staging-test with a valid expiry | staging-test |
| any other combination | any | off |

Use UTC for `PUSH_TEST_EXPIRES_AT`. Use the format `YYYY-MM-DDTHH:mm:ssZ` or include three digits for milliseconds. At startup, the expiry must be in the future and at most seven days away. The report describes the requested mode only. It cannot authorize a device or confirm delivery. A later enforcement release must check expiry at send time.

## Subscription records

One PostgreSQL transaction adds nullable text columns to the three subscription tables. Each lock acquisition can wait up to 500 ms. Earlier tables can remain locked while later statements wait. Schedule the migration during low activity. A timeout aborts the transaction. Stop the deployment on any migration error. Check the migration record and actual columns before any separately approved recovery. Do not automatically retry.

On insert, the server validates the configured uncompressed P-256 public point. It stores the first 16 bytes of SHA-256 of that point as 32 lowercase hexadecimal characters. Missing or invalid keys give `NULL`. The client cannot supply the value. Updates preserve the original value even when the device becomes active again. No backfill or key rotation is necessary.

A new row can refer to an existing endpoint. A copied record can include a matching key ID. The ID records server configuration only. Future staging tests require separate verified credentials, a dedicated synthetic scope and independent approval of each device registered on staging. Exclude all copied and unknown devices. Keep live staging delivery unavailable until isolation passes verification.

## Release checks

1. Obtain separate approval for an isolated backup restore rehearsal. Complete it before the production migration.
2. Obtain separate approval for the production configuration change. Protect the backup with a root-only directory and a root-owned file with mode 0600. Verify the copy. Check configuration sources for conflicts. Keep the existing VAPID keys.
3. Require a reviewed commit, successful CI, a fresh completed database backup and explicit merge approval. A merge still deploys automatically.
4. Match the new server start time to the deployment. Require a new UTC log entry with this content.

```text
[push] delivery mode: on (report only) production=true deliveryUnset=true baseUrlMatches=true vapidPresent=true
```

The flags check the production environment, absence of the override, the expected base URL, a valid public point and nonempty private key and subject. They do not prove that the keys match or that a provider accepted a request. Stop on a missing or unexpected report.

5. Check the revision, migration status, process status, login page, assets and health. Compare errors and normal activity with the baseline. Do not trigger jobs, payments or test messages.
6. Observe for at least 24 hours. Record subscription changes, normal pushes, history, payment settlement, reminder jobs and other integrations. Mark each unobserved operation as unverified. Include weekly jobs. Obtain explicit operational acceptance before planning enforcement work.
7. On failure, stop and report. Any application rollback requires separate approval. Revert the affected application changes in a reviewed PR. Keep the applied migration, columns and Prisma mappings. Do not restore the database automatically.
