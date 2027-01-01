# MyTeam staging on the shared VPS

Staging at `https://staging.myteam7.com` uses its own user, database and service. It has no scheduled jobs or provider credentials. External delivery requires `APP_ENV=production`. Treat staging as private.

| Item | Purpose |
| --- | --- |
| `/srv/myteam/staging/releases/<id>` | Root-owned, read-only application files |
| `current`, `previous` | Links to releases in the staging directory |
| `uploads/`, `healthy/`, `contracts.json`, `maintenance` | Root-only upload and release records |
| `shared/.env`, `shared/cache/<id>` | Root-only configuration, service-owned image cache |
| `/etc/myteam/production-secret-hashes` | Root-only production value hashes |
| `myteam-staging.service` | Next.js on 127.0.0.1:3003 |
| `myteam-staging-migrate@<id>.service`, `myteam-staging-seed.service`, `myteam-staging-load.service`, `myteam-staging-clean.service` | Restricted migration, seed, data load and cleanup operations |

Each unit is limited to 768 MiB and 256 tasks. The slice is limited to 1 GiB and 384 tasks. Task use depends on CPU cores. CPU weight 25 is relative to the default of 100. Systemd permits loopback traffic, private temporary files and cache writes. It hides production paths and home directories. Node JIT needs executable memory.

Python handles release checks and locks. Bash handles the gate, installer and builder. Only trusted installed commands run as root. SSH permits `upload`, `deploy`, `rollback` and `status`. The root-only spool holds one upload. The manager checks and extracts the same open file under a lock. Limits are 512 MiB compressed, 3 GiB expanded and 150,000 entries. Reserve 10 GiB and 100,000 free inodes after extraction. Skip the inode check if the file system reports zero total inodes. Keep the last three healthy releases, current and previous. Remove failed releases after successful restoration. Keep the maintenance release until recovery.

## Show a version on staging

Each push to `master` starts **Show on staging**. New migrations on master can run on staging. Wait for the staging and CI results before you release to production.

To show an open pull request or to build master again:

1. Open **Actions** in GitHub. Select **Show on staging** and then **Run workflow**.
2. Select the `master` branch. In `pr`, enter the number of an open pull request to `master` in this repository. Leave `pr` empty to show current `master`.
3. For a pull request, select `allow_database_changes` only if you accept new database migrations. A migration can make database recovery necessary (step 13). Changes to existing migrations always cause a refusal.
4. Click **Run workflow**. Wait for the jobs to finish. Read the staging summary and open `https://staging.myteam7.com` with the staging password.

The workflow reads the current master and pull request commit SHAs. It uses Git to merge these two commits. The build job makes the same merge and checks its SHA before the build. Later changes to master or the pull request do not change the selected commits. Resolve merge conflicts before you run the workflow again. Forks and closed pull requests cause a refusal. A successful summary shows the selected version, commit and release ID. When staging and CI are ready, find the release comment on the merged pull request. Use the ID for current master if you use the manual button. See [Release to production](release.md). For an open pull request, merge it first and wait for the new master release. Production does not change.

If a run fails, find the job that failed.

- If only **cleanup** failed, staging already shows the selected version. Do not start a new run. Delete the remaining artifact on the run page.
- If a different job failed, read the log of that job. The deploy log shows the staging status. Then select **Run workflow** again to build the current version. Do not use **Re-run failed jobs**: the cleanup job deletes the release archive. If cleanup also failed, delete the remaining artifact.
- If the status shows `Maintenance operation: deploy.` and the pending upload has the maintenance release ID, a newer release can replace it without manual removal. The same ID resumes the deploy.
- If the status shows a different pending upload, the owner must deploy or remove it first (step 13).

To return to master, run the workflow with `pr` empty. Prisma leaves previously applied migrations in the database even when their files are missing from the new release. A release with a contract migration blocks each release that does not include this migration. The manager then refuses the older version and keeps its upload pending. Check the status:

- If the status shows `Maintenance active: no.` and `Service active: yes.`, the current release stays active. The owner must remove the refused upload (step 13). Show a version that includes the contract migration, or wait until master includes it.
- In all other cases, staging is stopped. The owner must remove the refused upload and recover staging with a compatible release (step 13).

Only one run of this workflow can deploy at a time. Do not start a manual staging operation during a run. The build job has no secrets and uses no dependency cache. The deploy job uses the trusted workflow commit and checks the archive files before it connects to staging. For a local rehearsal, set `STAGING_SSH_HOST`, `STAGING_SSH_PORT` and `STAGING_KNOWN_HOSTS` in the sender environment.

## Owner procedure

Get separate owner approval for each step. Work from trusted `deploy/vps` files unless instructed otherwise. Stop on unexpected output or a failed check. Keep the owner SSH session open. Never copy production secrets or raw data to staging. Use synthetic data or only the checked pseudonymized output of `deploy/staging-data/make-copy`. Follow the [owner data procedure](staging-data.md).

After each change to SSH, Nginx, PostgreSQL or systemd, check production health, PM2 process ID and start time, and database connection count against step 1. After each Nginx reload, also compare the unknown-host responses and certificates. Save protected copies before you change existing files.

### 1. Record the host baseline (read only)

```sh
cat /etc/os-release
/usr/bin/node --version
systemd --version
sudo ss -ltnp
sudo pm2 describe my-team
sudo -u postgres psql -X -c 'SHOW server_version; SHOW max_connections; SHOW hba_file; SHOW password_encryption;'
sudo -u postgres psql -X -c 'SELECT datname, count(*) FROM pg_stat_activity GROUP BY datname;'
sudo nginx -t
curl --fail --silent https://myteam7.com/api/health
sudo df -h /srv /var/lib/postgresql
sudo df -i /srv
```

- Ubuntu 24.04, Node 22, PostgreSQL 18, matching build architecture and required tools (`node`, `python3`, `curl`, `sudo`, Nginx, Certbot).
- PostgreSQL on loopback port 5432, `my-team` on 3000, two apps on 3001 and 3002, and port 3003 free.
- Health `{"status":"ok"}` and sufficient memory, disk, inodes and eight additional database connections with a production reserve.
- Check DNS and firewall rules, existing `deploy` account use and authorization on other local services.

Record the Nginx listener and default site order.

```sh
sudo nginx -T 2>&1 | grep -E '^# configuration file|^[[:space:]]*(listen|server_name)[[:space:]]'
```

For each listening address (IPv4 and IPv6 if present), record the status, redirect and response for an unknown host name and `myteam7.com` on ports 80 and 443. Use local requests with `curl --resolve`, and record the served certificate with `openssl s_client` for HTTPS. For example, on IPv4:

```sh
curl -sS -D - --resolve unknown.invalid:80:127.0.0.1 http://unknown.invalid/
curl -ksS -D - --resolve unknown.invalid:443:127.0.0.1 https://unknown.invalid/
curl -sS -D - --resolve myteam7.com:80:127.0.0.1 http://myteam7.com/
curl -sS -D - --resolve myteam7.com:443:127.0.0.1 https://myteam7.com/
```

Record the certificates too, for example:

```sh
openssl s_client -connect 127.0.0.1:443 -servername unknown.invalid </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256
```

Repeat for `myteam7.com` and the other listening addresses. Save the baseline for steps 9, 10 and 14.

### 2. Create the staging users and directories

```sh
sudo ./install-staging && sudo ./install-staging --check
```

Expect `Staging users and folders present.` twice. New accounts use the IDs 2001 (`myteam-staging`) and 2002 (`deploy`). The installer stops if an account, a process or a file on the root file system already uses the ID. Check other mounted file systems manually. If the installer stops after it creates only a group, check that the group is unused. Then remove it with `groupdel` and try again. A warning about `SYS_UID_MAX` is normal. Existing accounts must have no other use, extra groups, jobs, keys or sudo rules. Undo in step 14.

### 3. Install commands and SSH restrictions

```sh
sudo install -o root -g root -m 0755 myteam-gate myteam-release myteam-secret-hashes myteam-staging-load /usr/local/sbin/ &&
sudo install -o root -g root -m 0440 myteam-staging.sudoers /etc/sudoers.d/myteam-staging &&
sudo visudo -c
```

Continue only if `visudo` succeeds.

```sh
sudo install -o root -g root -m 0644 myteam-deploy.sshd /etc/ssh/sshd_config.d/myteam-deploy.conf &&
sudo sshd -t &&
sudo sshd -T -C user=deploy,host=localhost,addr=127.0.0.1
```

Check the forced command, public key authentication, no forwarding, no user RC and no PTY. Keep the owner session open. If a check fails, immediately remove the new SSH file or restore the saved file. Check syntax again. If SSH was reloaded, reload the restored files and check owner access. If all checks pass:

```sh
sudo systemctl reload ssh.service
```

Check a new owner SSH session. If reload or the new session fails, immediately restore the saved SSH file or remove the new file. Check syntax, reload SSH and check owner access again. Undo by removing the new files, checking SSH and sudo syntax, then reloading SSH.

### 4. Add the build runner public key

```sh
sudo install -d -o deploy -g deploy -m 0700 /home/deploy/.ssh &&
sudoedit /home/deploy/.ssh/authorized_keys &&
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys &&
sudo chmod 0600 /home/deploy/.ssh/authorized_keys
```

Add the public key with `restrict`. Preserve approved keys. Keep the private key in build runner credentials. Run `ssh deploy@staging.myteam7.com status` from the runner. Expect current and previous `none`. Other SSH commands must fail. Undo by removing the new key.

For **Show on staging**, use a separate Ed25519 key. Add one more line to `authorized_keys` with `restrict` before the public key. Preserve the existing key for manual uploads. Add the private key as the GitHub Actions repository secret `STAGING_SSH_KEY`. `deploy/vps/staging-known-hosts` contains the verified Ed25519 public host key of the server. If the server key changes, compare the new fingerprint in an owner session before you update this file. The workflows connect to the fixed IP address in `deploy/vps/server-address`, because GitHub runners cannot always resolve the name. They still verify the public host key. If the server moves to a different address, update this file at the same time as the DNS records. Install the updated `myteam-release` from reviewed files (step 3) before the first workflow run.

Anyone with write access to the repository can read repository secrets through a workflow. Thus the staging key permits only the four staging commands (`status`, `upload`, `deploy`, `rollback`). Remove the new public key line and delete the repository secret to remove workflow access.

GitHub Free permits required environment reviewers and environment secrets for public repositories. These features are unavailable for private repositories on Free. The workflow uses a repository secret in both cases. Free private repositories have 500 MB of artifact storage. One release archive is approximately 350 MB. The cleanup job deletes the artifact at the end of each run. A forced cancellation can stop this job. Then delete the artifact on the run page or wait for the one-day retention period to end.

### 5. Add PostgreSQL access rules

Before you change any PostgreSQL file, check the cluster and port.

```sh
sudo -u postgres psql -X -p 5432 -c "SHOW port; SHOW hba_file; SELECT rolname FROM pg_roles WHERE rolname = 'myteam_staging'; SELECT datname FROM pg_database WHERE datname = 'myteam_staging';"
```

Require port 5432, the HBA path from step 1 and zero rows from both SELECT queries. Stop if the role or database already exists. Save the HBA file from step 1. Use `sudoedit` to insert `staging.pg_hba.conf` above the first access rule.

```sh
sudo -u postgres psql -X -p 5432 -c 'SELECT rule_number, file_name, line_number, type, database, user_name, address, auth_method, error FROM pg_hba_file_rules ORDER BY rule_number;'
```

Expect zero errors and staging rules before all other rules, including included files. Stop if another role can connect without authentication. Staging permits IPv4 loopback SCRAM access to its own database. HBA rejects other databases and replication even where `PUBLIC` has CONNECT, TEMP, schema or function privileges.

```sh
sudo -u postgres psql -X -p 5432 -c 'SELECT pg_reload_conf();'
```

Expect `t` and no reload errors in the PostgreSQL log. Test a new authorized connection to an existing database. Test staging in step 6. Undo by restoring the saved file, checking rules, reloading and testing connections.

### 6. Create the staging database

```sh
sudo -u postgres psql -X -p 5432 -c 'SHOW password_encryption;'
```

Require `scram-sha-256` before you run the SQL.

```sh
sudo -u postgres psql -X -p 5432 -f staging.sql
```

At `\password`, enter a new random password of 24 to 128 characters from `A-Z`, `a-z`, `0-9`, `_`, `-`. Repeat it. Expect a role and database limited to eight connections. The role has no superuser, database creation, role creation, replication or bypass-RLS privilege.

If creation stopped after the role was made, inspect the role and database with `\du myteam_staging` and `\l myteam_staging` in `psql`. If the staging database is absent and the role has no other use, approve `DROP ROLE myteam_staging;` and repeat this step. If the database exists, stop until the owner confirms this installation created it. Then use step 13 for recovery.

```sh
PGSSLMODE=disable psql -h 127.0.0.1 -p 5432 -U myteam_staging -d myteam_staging -W -c 'SELECT current_database(), current_user;'
```

Expect `myteam_staging` for both. Repeat with `-d myteam_db` and expect refusal. Enter passwords only at prompts. Undo in step 14.

### 7. Make the hash file and configuration

```sh
sudo /usr/local/sbin/myteam-secret-hashes
```

Expect names and a nonzero hash count. Check all effective production secret names. The helper hashes plausible duplicate, quoted, escaped and multiline values and URL passwords. Missing required secrets cause failure. Refresh after secret rotation. Never show hashes, values or process environments.

For a new configuration file only:

```sh
sudo install -o root -g root -m 0600 /dev/null /srv/myteam/staging/shared/.env
```

Edit with `sudoedit /srv/myteam/staging/shared/.env`. Enter exactly these seven names.

| Name | Value |
| --- | --- |
| `APP_ENV` | `staging` |
| `APP_BASE_URL` | `https://staging.myteam7.com` |
| `IRISPAY_ENABLED` | `false` |
| `DATABASE_URL` | `postgresql://myteam_staging:PASSWORD@127.0.0.1:5432/myteam_staging?sslmode=disable&connection_limit=4` |
| `DIRECT_URL` | `postgresql://myteam_staging:PASSWORD@127.0.0.1:5432/myteam_staging?sslmode=disable` |
| `ADMIN_SESSION_SECRET`, `CRON_SECRET` | Different random values, at least 32 characters each |

Replace `PASSWORD` with the staging role password. Use ASCII `NAME=value`, blank lines and full-line comments. Systemd and dotenv parse quotes and escapes differently. The checker refuses spaces in values, quotes, duplicates, `export`, substitutions, continuations and unknown names. Systemd reads the file directly. Loopback database connections use no TLS. The web pool has four connections.

```sh
sudo /usr/local/sbin/myteam-release check
```

Expect `Staging configuration accepted.`. Undo by restoring protected copies or removing the new files. Do not change production configuration.

### 8. Install systemd units

```sh
sudo install -o root -g root -m 0644 myteam-staging.service myteam-staging-migrate@.service myteam-staging-seed.service myteam-staging-load.service myteam-staging-clean.service myteam-staging.slice /etc/systemd/system/ &&
sudo systemd-analyze verify /etc/systemd/system/myteam-staging.service /etc/systemd/system/myteam-staging-migrate@.service /etc/systemd/system/myteam-staging-seed.service /etc/systemd/system/myteam-staging-load.service /etc/systemd/system/myteam-staging-clean.service /etc/systemd/system/myteam-staging.slice
```

Continue only if verification succeeds.

```sh
sudo systemctl daemon-reload &&
sudo systemctl cat myteam-staging.service
```

Check the user, limits and paths. Confirm an approved outside TCP address and port are reachable from the owner session. Substitute `OUTSIDE_IP` and `PORT` below.

```sh
sudo systemd-run --wait --collect --pipe -p User=myteam-staging -p IPAddressDeny=any -p IPAddressAllow=localhost /usr/bin/timeout 5 /bin/bash -c ': > /dev/tcp/127.0.0.1/5432'
```

Expect success. Then run:

```sh
sudo systemd-run --wait --collect --pipe -p User=myteam-staging -p IPAddressDeny=any -p IPAddressAllow=localhost /usr/bin/timeout 5 /bin/bash -c ': > /dev/tcp/OUTSIDE_IP/PORT'
```

Expect failure. A reachable outside address, unavailable BPF enforcement or unreachable baseline is a blocker. Undo by removing the new units and reloading systemd.

#### Update an existing installation

Pause deployments. Check `myteam-release status` as root. Wait for all jobs to finish. Require a healthy release with no maintenance. Save the current manager in a private owner folder. From the reviewed `deploy/vps` folder, run these commands.

```sh
sudo install -o root -g root -m 0755 myteam-staging-load /usr/local/sbin/ &&
sudo install -o root -g root -m 0644 myteam-staging-load.service myteam-staging-clean.service /etc/systemd/system/ &&
sudo systemd-analyze verify /etc/systemd/system/myteam-staging-load.service /etc/systemd/system/myteam-staging-clean.service &&
sudo systemctl daemon-reload &&
sudo install -o root -g root -m 0755 myteam-release /usr/local/sbin/ &&
sudo /usr/local/sbin/myteam-release check &&
sudo /usr/local/sbin/myteam-release status
```

Only root can run `myteam-release load-data FILE`. Keep the load and cleanup units disabled. The manager starts them on demand. Use `sudo /usr/local/sbin/myteam-release data-status` to check the marker. `yes` means cleanup is due, `cleaned, seed needed` means cleanup committed and `no` means the marker is absent.

### 9. Install the HTTP site and certificate

```sh
sudo install -o root -g root -m 0644 robots.txt /srv/myteam/staging/robots.txt &&
sudo install -o root -g root -m 0644 staging-bootstrap.nginx.conf /etc/nginx/sites-available/myteam-staging &&
sudo ln -s /etc/nginx/sites-available/myteam-staging /etc/nginx/sites-enabled/myteam-staging &&
sudo nginx -t &&
sudo nginx -T 2>&1 | grep -E '^# configuration file|^[[:space:]]*(listen|server_name)[[:space:]]'
```

Compare the listen, server name and `default_server` lines and effective defaults with step 1. On a failed test or a change to the defaults, immediately unlink the new enabled site. Check syntax and defaults again. If Nginx was reloaded, reload the restored configuration and repeat the baseline checks. Do not add `default_server`.

```sh
sudo systemctl reload nginx
```

Repeat the unknown-host and production HTTP/HTTPS checks from step 1 immediately. Compare responses and certificates. On failure, unlink the new enabled site, check syntax and defaults, reload and repeat the baseline checks. Continue only after all checks pass.

```sh
sudo certbot certonly --webroot -w /srv/myteam/staging/acme -d staging.myteam7.com --cert-name staging.myteam7.com --deploy-hook 'nginx -t && systemctl reload nginx'
```

Expect a staging-only certificate. Check name and paths with `sudo certbot certificates`. Verify the renewal timer. Undo by removing the staging site, checking and reloading Nginx, then `sudo certbot delete --cert-name staging.myteam7.com`.

### 10. Activate HTTPS and Basic authentication

Save a protected copy of the bootstrap site file before you replace it.

```sh
sudo htpasswd -cB /etc/nginx/myteam-staging.htpasswd staging-owner &&
sudo chown root:www-data /etc/nginx/myteam-staging.htpasswd &&
sudo chmod 0640 /etc/nginx/myteam-staging.htpasswd &&
sudo install -o root -g root -m 0644 staging.nginx.conf /etc/nginx/sites-available/myteam-staging &&
sudo nginx -t &&
sudo nginx -T 2>&1 | grep -E '^# configuration file|^[[:space:]]*(listen|server_name)[[:space:]]'
```

Enter a new random Basic authentication password at the prompt. Use `-c` only the first time. Compare effective defaults as in step 9. On any failed test or comparison, immediately restore the saved bootstrap file and check syntax and defaults again. If Nginx was reloaded, reload the restored configuration and repeat the baseline checks.

```sh
sudo systemctl reload nginx
```

Repeat the unknown-host and production checks on ports 80 and 443 and compare certificates before any further Certbot operation. Check the production baseline. On failure, restore the bootstrap file, check syntax and defaults, reload and repeat the baseline checks.

```sh
curl -I https://staging.myteam7.com/robots.txt
```

Expect `401 Unauthorized` and `X-Robots-Tag: noindex, nofollow`. Use `curl -u staging-owner https://staging.myteam7.com/robots.txt` with the password prompt. Expect `Disallow: /`. All HTTPS resources require Basic authentication. HTTP redirects except for the ACME challenge. Verify renewal for this certificate with `sudo certbot renew --cert-name staging.myteam7.com --dry-run --run-deploy-hooks`. Repeat the Nginx and production checks after the reload. On failure, restore the bootstrap file as above. Undo by restoring the bootstrap site and removing the password file after approval. Check syntax before reload.

### 11. Build and deploy a release

On the Ubuntu 24.04 build machine, use Node 22 and an ordinary build user. Go to the **repository root** of the clean reviewed commit with no `.env*` files. Create an empty output directory outside the checkout.

```sh
deploy/vps/build-release /path/to/empty/output
```

Expect `Built release <id>`. Promote the same archive to production later. `RELEASE.json` records commit, platform and build values. The public URL `https://myteam7.com` affects metadata, sitemap and robots output. Runtime `APP_BASE_URL` controls staging application URLs and origins. Basic authentication and noindex protect static pages. The checksum detects damage. Use reviewed commits and trusted runners.

```sh
cd /path/to/empty/output &&
cat RELEASE.json &&
cat *.sha256 &&
sha256sum -c *.sha256
```

Read the ID from `RELEASE.json` and the digest from the first field of the checksum line. Continue only if the checksum is OK. Substitute the two values in the commands below.

```sh
ssh deploy@staging.myteam7.com "upload <id> <sha256>" < <id>.tar.gz
```

Expect `Uploaded <id>.`. Then:

```sh
ssh deploy@staging.myteam7.com "deploy <id>"
```

Expect `Staging active: <id>.`. Check `ssh deploy@staging.myteam7.com status`. Expect no maintenance, the new current release and active service. The manager flushes release files, records maintenance, stops web, migrates, and checks health, HTTP 200 on `/` and `/admin/login`, and the process working directory. It clears maintenance only after health succeeds. On failure it restores both links and tries the old release if contract rules permit. Failed restoration leaves maintenance active. Undo with separate approval for `ssh deploy@staging.myteam7.com "rollback <previous-id>"`. Rollback changes code only. Contract records block incompatible releases.

### 12. Check and seed staging

Switch from the build machine to the VPS owner session.

```sh
sudo systemctl status myteam-staging.service --no-pager &&
sudo systemctl show myteam-staging.service -p User -p MainPID -p MemoryMax -p TasksMax -p CPUWeight &&
curl --fail --silent http://127.0.0.1:3003/api/health &&
sudo /usr/local/sbin/myteam-release check
```

Expect active service, correct user and limits, health and accepted configuration. Check the PID working directory, hidden paths, read-only releases and network filter. Make an image request and check that only `shared/cache/<id>` changes. Check the login page, assets, health, robots headers on all responses, staging URLs and concurrent requests. Use Basic authentication prompts.

**Separate destructive seed approval.** Pause deployments. Seed replaces all staging data with synthetic data. It accepts `myteam_staging` on localhost with `APP_ENV=staging` and `CI` unset. Repository fixture logins are fixed. Basic authentication is the only real barrier to users with those logins. Use strong separate credentials. Never use `seed-users.mjs`.

```sh
sudo /usr/local/sbin/myteam-release seed
```

Expect `Staging active after seed: <id>.`. The owner command uses the release lock and maintenance flag. After a load, the installed cleanup service commits the removal of public data first. The current release seeds in a separate transaction. The manager clears the loaded-data marker after seed and web health succeed. Check the seed log separately.

```sh
sudo journalctl -u myteam-staging-seed.service -n 10 --no-pager
```

Expect `Synthetic data written: 2 clubs, 3 coach groups, 3 players, 3 trainings, 2 users.`. Check health, fixture login and authenticated SSE. Undo by replacing the synthetic database or restoring an approved staging backup. Obtain separate approval for boot startup after all checks pass:

```sh
sudo systemctl enable myteam-staging.service
```

Undo with `sudo systemctl disable myteam-staging.service`. Check production again.

### 13. Recover an interruption or failure

Check `ssh deploy@staging.myteam7.com status`. The persistent maintenance record blocks boot startup and saves the earlier link pair. Only a temporary `/run` authorization permits a health trial. A separate systemd watcher unit stops web under the lock if maintenance remains. After reboot, `/run` is empty. If the watcher fails, pause deployments, hold the release lock, stop `myteam-staging.service` and remove `/run/myteam-staging-trial`. Release the lock. The four SSH commands wait up to 30 seconds for the lock. If the lock is busy, wait and repeat status before recovery.

- If status shows `Maintenance operation: reset.`, repeat `reset`. Keep deployments paused until reset succeeds.
- If status shows `Maintenance operation: load-data.`, wait for the load and migration units to finish. Follow the [data recovery steps](staging-data.md). Check the data after recovery.
- If status shows `Maintenance operation: seed.`, wait for cleanup and seed to finish, then check `data-status`. With `Loaded data: yes`, cleanup is unconfirmed. Web stays stopped and the manager refuses deploy, rollback and new loads. Retry `seed` or follow the approved reset procedure below.
- During seed maintenance with `Loaded data: cleaned, seed needed` or `Loaded data: no`, retry `seed` or deploy the displayed ID or a newer release. With `cleaned, seed needed`, deploy runs migrations and seeds the selected release before starting web. Seed or health failure keeps maintenance active and preserves the marker.
- Retry the pending upload or `deploy <id>`. If upload says the ID exists, deploy that ID. For a rejected archive or a refused release, obtain separate approval to remove that pending ID only. Use `sudo flock -n /srv/myteam/staging/lock rm -r -- /srv/myteam/staging/uploads/<id>` (substitute the actual ID).
- During deploy maintenance, wait for the migration or seed unit to finish. Deploy the displayed maintenance ID or upload and deploy a newer ID. Prisma runs `migrate deploy` again. It skips applied migrations and refuses after a failed migration.
- If retry fails, use the standard synthetic-data recovery below. Never remove the maintenance flag to force a start.

**Separate destructive approval.** Pause deployments until reset succeeds. Confirm from the installation records that this installation owns the disposable database. Check that the release manager reports maintenance active or no current release. Confirm that the web, migration, seed, load and cleanup units are inactive. Keep the existing maintenance record during database replacement. Recreate only the staging database. Keep the staging role and password.

```sh
sudo -u postgres psql -X -p 5432 -v ON_ERROR_STOP=1 -c 'DROP DATABASE IF EXISTS myteam_staging;'
```

Continue only on success.

```sh
sudo -u postgres psql -X -p 5432 -v ON_ERROR_STOP=1 -c 'CREATE DATABASE myteam_staging OWNER myteam_staging CONNECTION LIMIT 8;'
```

Continue only on success.

```sh
sudo -u postgres psql -X -p 5432 -v ON_ERROR_STOP=1 -c 'REVOKE ALL ON DATABASE myteam_staging FROM PUBLIC;'
```

Check new connections as in step 6 and the production baseline. Only after the database replacement succeeds, run:

```sh
sudo /usr/local/sbin/myteam-release reset
```

Expect `Staging reset. Upload and deploy a reviewed release.`. The owner command records reset in progress, clears old release records, uploads and the loaded-data marker, then records the empty state. If interrupted, repeat reset before any other operation. Maintenance stays active. Upload and deploy a reviewed release, then seed again. Recovery deletes synthetic data. An approved staging-only backup is the only undo.

### 14. Remove staging

Approve each operation separately. Pause deployments. Save protected copies for undo. Remove the staging SSH key and sudo rule. Check `visudo -c` and `sshd -t` before reloading SSH. Verify owner SSH. Confirm the migration and seed units ended. Hold the lock for subsequent removal. In an owner terminal enter:

```sh
sudo flock -n /srv/myteam/staging/lock /bin/bash
```

Expect a root shell. If the lock is busy, stop and wait. Run these operations in that shell, with separate approval and checks between each.

1. `systemctl disable --now myteam-staging.service`. Check inactive service. Undo by enabling and starting only after approval and health checks.
2. Save and unlink the staging site files. Run `nginx -t`. Only if accepted, reload Nginx. Repeat the unknown-host and production checks from step 1. Remove only the staging certificate with `certbot delete --cert-name staging.myteam7.com`, its renewal configuration and staging DNS record. Remove the staging password file. Undo by restoring protected files and obtaining a new certificate if necessary.
3. Approve destructive removal of the staging database and role. Run `sudo -u postgres psql -X -v ON_ERROR_STOP=1 -c 'DROP DATABASE myteam_staging;'`. On success, run the same command with `DROP ROLE myteam_staging;`. Undo only from an approved staging backup. Remove the staging HBA rules, check and reload as in step 5. Check new connections.
4. Remove the six staging systemd files and run `systemctl daemon-reload`. Undo by reinstalling the reviewed units. Remove `/run/myteam-staging-trial` if present.
5. Remove `/etc/ssh/sshd_config.d/myteam-deploy.conf`. Check `sshd -t` before reload. Undo by reinstalling the reviewed SSH and sudo files and key.
6. Remove `/usr/local/sbin/myteam-gate`, `/usr/local/sbin/myteam-release`, `/usr/local/sbin/myteam-staging-load`, `/usr/local/sbin/myteam-secret-hashes` and `/etc/myteam/production-secret-hashes`. Inspect `/srv/myteam/staging` with `ls -ld`. Approve destructive removal of this directory only, then use `rm -r -- /srv/myteam/staging`. Remove the two accounts only if created for staging and unused elsewhere. Keep shared parent directories. Exit the locked shell. Check the full baseline in step 1. Undo by reinstalling and restoring staging-only backups.
