# MyTeam staging on the shared VPS

Staging uses synthetic data at `https://staging.myteam7.com`. It uses a separate systemd service, database, role, OS user and release directory. Production continues to use its existing deployment. Staging has no scheduled jobs and no provider credentials. The application permits external delivery only in production.

## Layout and limits

| Path or name | Purpose |
| --- | --- |
| `/srv/myteam/staging/releases/<id>` | Root-owned application files. The service has read access. |
| `/srv/myteam/staging/current`, `previous` | Root-owned symbolic links to release directories. |
| `/srv/myteam/staging/uploads` | Root-only upload spool. One pending upload at a time. |
| `/srv/myteam/staging/shared/.env` | Root-owned configuration, mode `0600`. |
| `/srv/myteam/staging/shared/cache/<id>` | Writable cache for one release. The manager adds a link at `.next/cache`. |
| `/srv/myteam/staging/contracts.json`, `migrated/` | Root-owned migration records. Keep them with the staging database. |
| `/etc/myteam/production-secret-hashes` | Root-only list of hashes, mode `0600`. |
| `myteam-staging.service` | One Next.js process on loopback port 3003. |
| `myteam-staging-migrate@<id>.service` | One migration process under the staging user. |
| `myteam-staging-seed.service` | One synthetic seed operation under the staging user. |

Each service has a 768 MiB memory limit and a limit of 64 tasks. The staging slice has a total limit of 1 GiB and 96 tasks. CPU weight 25 gives staging a quarter of the default weight of 100 when processes compete for CPU. This is a relative weight. It does not set a maximum CPU utilization. Confirm that the VPS has sufficient free memory, disk space and database connections. The service can use private `/tmp` and its cache. Systemd makes the system read-only, hides home directories and prevents access to `/root`, `/var/www`, `/var/backups` and `/etc/myteam`. Systemd permits localhost network traffic only. Node needs executable memory for JIT compilation. The units do not set `MemoryDenyWriteExecute`.

Bash handles the system commands and Python handles file checks and release state. Python uses its standard library for hashes, archives, JSON, locks and atomic link changes. No npm dependencies are necessary. The archive manager runs as root from `/usr/local/sbin`. It never uses an executable from a release. The web server, seed and migration processes run as `myteam-staging`. The gate runs as `deploy`. The gate permits only four commands. A separate local owner command checks the configuration. The manager has fixed paths and uses Python's isolated mode. The local tests directly construct a manager with temporary paths and stub service commands. The installed entry point has no path or command override.

The manager limits compressed uploads to 512 MiB and expanded files to 3 GiB. It checks paths, links, types, permissions, the checksum and the manifest before it installs application files. It copies the upload into a private directory before the checks. Only root can write to the spool. The checksum detects damage. It does not authenticate the build. Use a reviewed commit and trusted build runner. Keep the last five releases, plus the active and previous releases if they are older. Monitor storage used by releases, caches, logs and the staging database. A shared VPS still has shared resources. Set a suitable storage allocation and check all local services before installation.

## Owner procedure

Run each numbered step only after **separate owner approval**. Use a trusted copy of `deploy/vps` from the reviewed commit. The commands in this document use that directory as the working directory. Keep an existing owner SSH session open during SSH changes. Stop on any unexpected output. Do not copy production data or secrets to staging.

### 1. Check the host and record the production baseline (read only)

```sh
cat /etc/os-release
/usr/bin/node --version
systemd --version
sudo ss -ltnp
sudo pm2 describe my-team
sudo -u postgres psql -X -c 'SHOW server_version; SHOW max_connections; SHOW hba_file;'
sudo -u postgres psql -X -c 'SELECT datname, count(*) FROM pg_stat_activity GROUP BY datname;'
sudo nginx -t
curl --fail --silent https://myteam7.com/api/health
sudo df -h /srv /var/lib/postgresql
```

Expected. Ubuntu 24.04, Node 22, PostgreSQL 18 on loopback port 5432, production PM2 process `my-team` on port 3000, two other apps on ports 3001 and 3002, and port 3003 free. The health response is `{"status":"ok"}`. Record the production process ID, start time, health, PostgreSQL connection count and service states. Check that the eight staging connections fit within `max_connections` with a safe reserve for production. Confirm that the kernel and systemd can enforce the IP address filters. Confirm that `/usr/bin/node`, `/usr/bin/python3`, `/usr/bin/curl`, `/usr/bin/sudo` and the staging dependencies exist. Check the server architecture against the build runner. Check that localhost services require their own authorization. Check the privileges and use of any existing `deploy` account. Check DNS and firewall rules for the staging name.

Changes. None. Undo. None.

### 2. Make the staging users and directories

```sh
sudo ./install-staging
sudo ./install-staging --check
```

Expected. `Staging users and folders present.` twice. Changes. Creates the dedicated OS users and missing directories. Refuses an existing directory with an unexpected owner or mode. Does not start or enable a service. Undo. Remove only the new accounts and directories after step 13, if they were absent before installation. If an account already exists, confirm that it has no other use, extra sudo rules, SSH keys, groups or jobs before continuing.

### 3. Install the trusted commands and SSH restrictions

```sh
sudo install -o root -g root -m 0755 myteam-gate myteam-release myteam-secret-hashes /usr/local/sbin/
sudo install -o root -g root -m 0440 myteam-staging.sudoers /etc/sudoers.d/myteam-staging
sudo visudo -c
sudo install -o root -g root -m 0644 myteam-deploy.sshd /etc/ssh/sshd_config.d/myteam-deploy.conf
sudo sshd -t
sudo sshd -T -C user=deploy,host=localhost,addr=127.0.0.1
sudo systemctl reload ssh.service
```

Expected. `visudo` and `sshd -t` accept the files. The effective SSH configuration has the forced command, public key authentication, no forwarding, no user RC and no PTY. Changes. Installs the root-owned tools and limits the dedicated SSH account. Keep the owner session open. Undo. Remove the new SSH and sudo files and commands. Check `sshd -t` again before reloading SSH. Check a new owner SSH session before closing the original session. Check production health and compare the process ID and start time with step 1.

### 4. Add the staging SSH public key

Install only the trusted build runner's public key.

```sh
sudo install -d -o deploy -g deploy -m 0700 /home/deploy/.ssh
sudoedit /home/deploy/.ssh/authorized_keys
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 0600 /home/deploy/.ssh/authorized_keys
```

Enter the public key line with the `restrict` option. Preserve any approved existing key lines. Keep the private key in the build runner's credentials. Never put it in a release or repository. From the build runner, run `ssh deploy@staging.myteam7.com status`.

Expected. `Staging current: none; previous: none.` An SSH command outside the four commands fails. Changes. Authorizes this key for staging releases. Undo. Remove only the new public key line. GitHub Free private repositories cannot supply required environment reviewers or environment secrets. Phase 4 must use the separately approved staging release process and repository-level credentials if applicable.

### 5. Add the PostgreSQL access rules

Obtain the path from `SHOW hba_file` in step 1. Save a protected copy of the current file. Use `sudoedit` to insert `staging.pg_hba.conf` above the first access rule. Check the file before reload.

```sh
sudo -u postgres psql -X -c 'SELECT line_number, error FROM pg_hba_file_rules WHERE error IS NOT NULL;'
sudo -u postgres psql -X -c 'SELECT pg_reload_conf();'
sudo -u postgres psql -X -c "SELECT line_number, type, database, user_name, address, auth_method FROM pg_hba_file_rules WHERE user_name = ARRAY['myteam_staging'];"
```

Expected. Zero errors, reload returns `t` and staging rules precede other rules. Changes. The local staging role can connect only over IPv4 loopback to its own database with SCRAM authentication. By default, `PUBLIC` has CONNECT and TEMP privileges on many databases, USAGE on the public schema and EXECUTE on many functions. Object privileges can also be granted to PUBLIC. The HBA rules reject connections as the staging role to every other database, including replication connections. The rules do not change production object privileges. Check that other roles require authentication and that no trust rule permits unintended access. Undo. Restore the saved HBA file, check it and reload. Check the production health route, PM2 process ID and PostgreSQL connection count after each reload.

### 6. Create the staging database

```sh
sudo -u postgres psql -X -f staging.sql
```

When `\password` prompts, enter a new random password of 24 to 128 characters from `A-Z`, `a-z`, `0-9`, `_`, `-`. Enter the same password again. Check the password encryption setting is `scram-sha-256` before this operation. Use `psql -h 127.0.0.1 -U myteam_staging -d myteam_staging -W -c 'SELECT current_database(), current_user;'` and enter the password at the prompt. Repeat with `-d myteam_db` and expect an access refusal. Never supply the password as a command argument.

Expected. Role and database creation succeed. The role has a connection limit of eight, no superuser, database creation, role creation, replication or bypass-RLS privilege. The staging database has the same connection limit. Changes. Creates an empty staging database owned by the staging role. Undo. Use the database removal step in step 13 after separate approval. Check production health, process ID and connection count. Do not change production database permissions.

### 7. Make the production hash file and staging configuration

```sh
sudo /usr/local/sbin/myteam-secret-hashes
sudo install -o root -g root -m 0600 /dev/null /srv/myteam/staging/shared/.env
sudoedit /srv/myteam/staging/shared/.env
sudo /usr/local/sbin/myteam-release check
```

Run `install` only to create a new configuration file. For a configuration change, use `sudoedit` on the existing file. Enter the following names with new staging values. The `DATABASE_URL` and `DIRECT_URL` use `postgresql://myteam_staging:` followed by the new random database password and `@127.0.0.1:5432/myteam_staging`. An optional suffix `?sslmode=disable` is permitted. Enter different random values of at least 32 characters for `ADMIN_SESSION_SECRET` and `CRON_SECRET`. Set the other names as follows.

```text
APP_ENV=staging
APP_BASE_URL=https://staging.myteam7.com
IRISPAY_ENABLED=false
PUSH_DELIVERY=off
```

Systemd loads the file as `EnvironmentFile` before it starts a service. Dotenv parses quotes, escapes, inline comments and some multiline values differently from systemd. The staging checker accepts only simple ASCII `NAME=value` assignments, blank lines and full-line comments. It rejects duplicates, `export`, quotes, spaces in values, backslashes, continuations, substitution characters and names outside the allowlist. It does not execute the file. The units set `NODE_ENV` and disable Next telemetry separately. No release contains an environment file or a link to one.

The hash helper reads the production file without executing or changing it. It hashes non-public values and database URL passwords. It prints names and a count. It rejects ambiguous production syntax. If it refuses the file, stop. The owner must review the effective production configuration and arrange a separately reviewed conversion to a complete list of secret hashes. Do not change production configuration to satisfy this helper. Verify the names include all production secrets, including secrets obtained from other configuration sources. Refresh the complete hash list after any production secret rotation. A missing, empty or invalid list prevents a staging configuration check.

Expected. Names and a nonzero hash count, then `Staging configuration accepted.` Changes. Creates the root-only hash and configuration files. Undo. Remove the two newly created files or restore protected copies of their prior versions. Do not change the production file. Never show values, hash contents or process environments.

### 8. Install systemd units

```sh
sudo install -o root -g root -m 0644 myteam-staging.service myteam-staging-migrate@.service myteam-staging-seed.service myteam-staging.slice /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/myteam-staging.service /etc/systemd/system/myteam-staging-migrate@.service /etc/systemd/system/myteam-staging-seed.service /etc/systemd/system/myteam-staging.slice
sudo systemctl daemon-reload
sudo systemctl cat myteam-staging.service
```

Expected. Verification succeeds and the listed unit has the specified user, limits and paths. Changes. Installs unit files; no service starts. Undo. Remove only the new units and run `daemon-reload`. Check production health and PM2 process ID and start time. Check that the kernel supports the address filters. A systemd warning about unavailable BPF enforcement is a blocker.

### 9. Install the HTTP staging site and obtain a certificate

```sh
sudo install -o root -g root -m 0644 robots.txt /srv/myteam/staging/robots.txt
sudo install -o root -g root -m 0644 staging-bootstrap.nginx.conf /etc/nginx/sites-available/myteam-staging
sudo ln -s /etc/nginx/sites-available/myteam-staging /etc/nginx/sites-enabled/myteam-staging
sudo nginx -t
sudo systemctl reload nginx
sudo certbot certonly --webroot -w /srv/myteam/staging/acme -d staging.myteam7.com
```

Expected. Nginx accepts the new site and certbot issues a certificate only for the staging name. HTTP redirects to HTTPS; the ACME challenge path serves only the challenge files. Changes. Adds the HTTP site and separate certificate. Undo. Remove the staging site symlink and file, check Nginx and reload it; remove the new staging certificate with `certbot delete --cert-name staging.myteam7.com` after the site stops using it. Check production health and compare PM2 process ID and start time after each Nginx reload. Confirm that the production certificate and configuration are unchanged.

### 10. Activate HTTPS and basic authentication

```sh
sudo htpasswd -cB /etc/nginx/myteam-staging.htpasswd staging-owner
sudo chown root:www-data /etc/nginx/myteam-staging.htpasswd
sudo chmod 0640 /etc/nginx/myteam-staging.htpasswd
sudo install -o root -g root -m 0644 staging.nginx.conf /etc/nginx/sites-available/myteam-staging
sudo nginx -t
sudo systemctl reload nginx
curl -I https://staging.myteam7.com/robots.txt
```

Enter a new random basic authentication password at the prompt. Use `-c` only the first time. Expected. `401 Unauthorized` and `X-Robots-Tag: noindex, nofollow` without authentication. Use `curl -u staging-owner https://staging.myteam7.com/robots.txt` to enter the password at the prompt. Expect `Disallow: /`. The proxy has a 100M request limit, no response buffering and a 90-second read timeout for SSE. Check certificate renewal with the owner's staging certbot procedure. Changes. Enables the TLS site and authentication. The HTTP redirect and ACME challenge remain public. All HTTPS resources, including robots.txt, require Basic authentication. Undo. Restore the bootstrap site and remove the private password file; check Nginx and reload it. Check production health, process ID, start time and certificate.

### 11. Build and deploy the first staging release

On an Ubuntu 24.04 build machine with Node 22, use an ordinary, non-root build user. Use a clean reviewed commit with no `.env*` files. Use an existing empty output directory outside the checkout.

```sh
deploy/vps/build-release /path/to/empty/output
cd /path/to/empty/output
sha256sum -c <id>.sha256
ssh deploy@staging.myteam7.com "upload <id> <sha256>" < <id>.tar.gz
ssh deploy@staging.myteam7.com "deploy <id>"
ssh deploy@staging.myteam7.com status
```

Replace `<id>` and `<sha256>` with the generated ID and checksum. Expected. The checksum is OK, upload succeeds, migrations complete and the status shows the new current release. The manager holds a lock for the operation. It stops staging before migrations. It runs migrations with the staging user and unit limits. It changes `current` with an atomic link replacement, starts the service and checks health up to 30 times, two seconds apart. It also checks the actual working directory of the systemd main process. It restores the previous link and starts the previous release on a health failure if the contract rules permit it. On a first-release failure, it stops staging. Migration failure leaves staging stopped for owner review.

After an approved contract migration marker appears, the manager records it before Prisma starts. This conservative record blocks switching to a release that lacks the same marked migration, even if Prisma fails partway. Successful migration records permit rollback only to retained releases that completed migration. Never remove the contract record to force a rollback. A failed upload remains for owner review; clear only the specific rejected upload after separate approval. To undo a successful deployment, approve `ssh deploy@staging.myteam7.com "rollback <previous-id>"` separately. The rollback changes application code only, never the database. If the contract rule refuses, stop and review the staging database and release. Check production health and PM2 process ID and start time.

### 12. Check the service and seed synthetic data

First check the service and the runtime cache. These commands do not show configuration values.

```sh
sudo systemctl status myteam-staging.service --no-pager
sudo systemctl show myteam-staging.service -p User -p MainPID -p MemoryMax -p TasksMax -p CPUWeight
curl --fail --silent http://127.0.0.1:3003/api/health
sudo /usr/local/sbin/myteam-release check
```

Expected. Active service, user `myteam-staging`, health `{"status":"ok"}` and accepted configuration. Verify the PID's working directory matches `current`. Verify that the service cannot write release files, access the hidden paths or connect to non-local addresses. Verify that the runtime cache is writable and the application files are read-only. In a local Node 26 test, an image request returned HTTP 200 and created one file under `cache/images`. The release file list, sizes and modification times were unchanged. Repeat the test on Ubuntu 24.04 with Node 22. Make a normal image optimization request and inspect the cache directory. Compare release file names, sizes and modification times before and after the request. Exercise the login page, assets, health and SSE using the basic authentication prompt. Include authenticated and unauthenticated error responses when checking the robots header. Never expose the staging instance without authentication.

The seed accepts `myteam_staging` on localhost when `APP_ENV=staging` and `CI` is unset. It truncates the club and user tables with cascades. Use it only with explicit approval for that staging database. It creates fixed test logins from `e2e/fixtures.mjs`. Basic authentication is then the only real barrier to users who know those fixture logins. Use strong, separate basic authentication credentials. Do not distribute them with the fixture logins.

**Separate destructive seed approval.** Pause release operations during the seed. Stop staging, check the configuration again, run the seed through its restricted unit, and start staging only if it succeeds.

```sh
sudo systemctl stop myteam-staging.service
sudo /usr/local/sbin/myteam-release check
sudo systemctl start myteam-staging-seed.service
sudo journalctl -u myteam-staging-seed.service -n 10 --no-pager
sudo systemctl start myteam-staging.service
```

Expected. `Synthetic data written: 2 clubs, 3 coach groups, 3 players, 3 trainings, 2 users.` Changes. Replaces staging synthetic data. Undo. Restore a separately approved staging-only backup, or remove and recreate the staging database after approval. Seed data cannot be recovered automatically. Use `seed-synthetic.mjs` only. `seed-users.mjs` deletes users and is excluded from this procedure. Check production health, the PM2 process ID, start time and PostgreSQL connection count after the seed. Compare with step 1. If all checks pass and the owner separately approves boot startup, run `sudo systemctl enable myteam-staging.service`. Undo with `sudo systemctl disable myteam-staging.service`. Check production health again.

### 13. Remove staging (separate approval for each operation)

1. `sudo systemctl disable --now myteam-staging.service`. Expected. The staging service is inactive. This stops staging. Undo by starting and enabling it after approval. Check production health and PM2 process ID.
2. Run `sudo unlink /etc/nginx/sites-enabled/myteam-staging` and `sudo unlink /etc/nginx/sites-available/myteam-staging`. Run `sudo nginx -t` and `sudo systemctl reload nginx`. Expected. The staging site is absent. Undo with the saved site files. Check production health, process ID and certificate. After separate approval, run `sudo certbot delete --cert-name staging.myteam7.com`. Remove the staging DNS record and run `sudo unlink /etc/nginx/myteam-staging.htpasswd`. Undo by recreating only these staging items.
3. Obtain destructive database removal approval. Run `sudo -u postgres psql -X -v ON_ERROR_STOP=1 -c 'DROP DATABASE myteam_staging;'` and then `sudo -u postgres psql -X -v ON_ERROR_STOP=1 -c 'DROP ROLE myteam_staging;'`. Expected. The database and role are absent. This deletes staging data. Undo only from an approved staging backup. With `sudoedit`, remove only the staging HBA rules, check `pg_hba_file_rules` for errors and run `SELECT pg_reload_conf();` as in step 5. Check production health, PM2 process ID and database connections after each change. Undo the HBA change with the saved staging lines.
4. Run `sudo rm -- /etc/systemd/system/myteam-staging.service /etc/systemd/system/myteam-staging-migrate@.service /etc/systemd/system/myteam-staging-seed.service /etc/systemd/system/myteam-staging.slice` and `sudo systemctl daemon-reload`. Expected. Units are absent. Undo by reinstalling the files. Check production health and PM2 process ID.
5. Remove the staging SSH key with `sudoedit /home/deploy/.ssh/authorized_keys`. Run `sudo unlink /etc/ssh/sshd_config.d/myteam-deploy.conf` and `sudo unlink /etc/sudoers.d/myteam-staging`. Run `sudo sshd -t`, `sudo visudo -c` and `sudo systemctl reload ssh.service`. Expected. Owner SSH still works and staging release access is removed. Undo by reinstalling the reviewed files and key. Check production health and PM2 process ID.
6. Run `sudo rm -- /usr/local/sbin/myteam-gate /usr/local/sbin/myteam-release /usr/local/sbin/myteam-secret-hashes /etc/myteam/production-secret-hashes`. Inspect the staging path first with `sudo ls -ld /srv/myteam/staging`. After destructive removal approval, run `sudo rm -r -- /srv/myteam/staging` to remove configuration, cache and release records. Remove the accounts with `sudo userdel myteam-staging` and `sudo userdel -r deploy` only if they were created for staging and have no other use. Expected. Staging files and users are absent. Undo by reinstalling and restoring staging-only backups. Keep shared parent directories and all production files. Check the full baseline in step 1.
