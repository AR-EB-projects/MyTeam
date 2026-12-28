# Offsite backups

The procedure passed a check against the code. A recovery test on an empty server is still necessary.

## How the copies work

The server runs `/root/backup_postgres.sh` each hour. A release can make a second dump in the same hour. At minute 20 UTC, `myteam-offsite.timer` starts `myteam-offsite.service`. The service selects the newest dump for each database in `/var/backups/postgres`. It refuses a dump that is more than 90 minutes old.

The service uses the public age keys in `/etc/myteam-offsite/recipients.txt`. It sends the encrypted files to private Backblaze B2 buckets. It makes one daily copy of each database and one daily archive of the settings paths. The first successful upload for each item sets the daily copy for that UTC day.

Object Lock in compliance mode protects each version for 7 days in the hourly bucket and 30 days in the daily bucket. The lifecycle rules hide the files after these periods and delete them one day later. The server has two writer keys. Each key has access to one bucket. The server has no private age key.

The job reports a future dump and uses the newest valid dump. If a settings path is missing or empty, the job reports an error. It can upload one partial archive per UTC day under `settings-partial/`. It tries again each hour. Only a complete archive under `settings/` counts for the alarm.

The temporary folder must have at least 1 GB of free space plus three times the input size for each item. The settings limit is 50 MB.

## Set up the keys

Use a private computer. Keep the master key and the private age keys away from the server. Keep the recovery records in a second safe location.

1. From the repository root, run `deploy/backup/setup-storage` once. Enter a private prefix and the absolute paths of the settings files. Enter one path on each line. Use the list below. Use a blank line to finish. Enter the master key ID and the master key at the prompts.
2. Check the result. If setup stops, keep `setup-progress.json` private. If all three configuration files exist, run `setup-storage --check` first. A successful check removes the journal. If the check fails, correct the cause and repeat it. If the files are incomplete, use the journal. It contains the IDs and new keys. Check the names and IDs in B2. A pending request can be complete in B2. Recover the keys or revoke them. Check the bucket retention rules. Move the records to a safe place before you start again. Setup refuses to run while the record exists.
3. Run `deploy/backup/setup-storage --check` to check the bucket settings and the four keys again.
4. Each key holder must run these commands on a private computer with age 1.4. Use a new file name. Enter a password when age asks for it.

   ```bash
   umask 077
   mkdir -p ~/.config/myteam-backup || exit 1
   chmod 0700 ~/.config/myteam-backup || exit 1
   cd ~/.config/myteam-backup || exit 1
   age-keygen -pq=false | age -p -o identity.age
   age -d identity.age | age-keygen -y > recipient.txt
   ```

   The server uses age 1.1. The option `-pq=false` makes a classic X25519 key. Send only `recipient.txt` to the server owner. Keep the encrypted identity and its password in separate safe locations.

5. Put your `identity.age` in `~/.config/myteam-backup/` with mode `0600`. Keep `reader.json` there. Keep a safe copy of the reader key and the list of settings paths for recovery.

Use these settings paths. Check the examples on the server before you enter them. Never include a private SSH key.

- `/srv/myteam/production/shared/.env`
- `/etc/nginx`
- `/var/spool/cron/crontabs/root` (example for the root crontab)
- `/root/backup_postgres.sh`
- `/root/deploy-checkin.sh`
- The CheckIn settings file (use its actual absolute path)

The two scripts are necessary for recovery. The repository does not contain them. Check that the selected folders contain no private SSH keys.

## Start the service

1. On the server, use the reviewed files in `deploy/backup`. As root, run `./install-offsite` and then `./install-offsite --check`.
2. Put at least two different public keys in `/etc/myteam-offsite/recipients.txt`. Use one key on each line. Set the owner to root and the mode to `0600`.
3. Transfer `server-config.json` through the private owner channel. Set its mode to `0600`. As root, run `myteam-offsite configure < server-config.json`. Remove the transfer copy after the check.
4. Run `myteam-offsite check`. Run `systemctl daemon-reload`. Run `systemctl start myteam-offsite.service`.
5. Run `myteam-offsite status`. Check the five items. On the owner computer, run `deploy/backup/check-copies`.
6. On the server, run `systemctl enable --now myteam-offsite.timer`.
7. On the owner account, enable email for failed GitHub Actions runs. Before you set the secret, run **Check offsite backups** by hand. Check that the run fails and that the failure email arrives.
8. Set the repository secret `BACKUP_CHECKER_JSON` to the contents of `checker.json`. Run **Check offsite backups** by hand. When it passes, set the repository variable `BACKUP_CHECK_ENABLED` to `true`.

The workflow checks the copies twice a day. It reports an error for a missing copy, an hourly copy older than 3 hours or a daily copy older than 26 hours. It also reports an error if the newest copy is less than half the size of the preceding copy or if a time is more than 10 minutes in the future.

GitHub stops scheduled runs after 60 days without activity in a public repository. Open **Actions**. Select **Check offsite backups**. Select **Enable workflow**. Check that `BACKUP_CHECK_ENABLED` is true. Check the next scheduled run.

## Monthly restore test

1. Use the owner computer with Podman, age and a private tmpfs at `$XDG_RUNTIME_DIR`.
2. From the repository root, run `deploy/backup/restore-test`. If the image is missing, check the image source and run the pull command that the program gives you. Then repeat the test.
3. Enter the identity password once. The program sends the private key to age through a pipe. It uses a new container without network access for each database.
4. Check for `PASSED` in `~/.config/myteam-backup/restore-tests.log`. Check the table and row counts. The MyTeam test checks the migration order, all tables in the schema for the last applied migration and the row counts in the six main tables. The CheckIn test checks the tables and the total row count. The settings test checks each path. Each file must be a regular file with data. Each folder must contain at least one file.
5. Run `deploy/backup/restore-test --daily` to test the daily database copies. To use a different encrypted identity, run `deploy/backup/restore-test --identity PATH`.

Use the owner login in `gh`. The monthly test reads the time of the last successful scheduled run of `backup-check.yml`. It fails if the run is more than 26 hours old or if the check fails. For the first test before you enable the workflow, use `deploy/backup/restore-test --without-alarm`.

If the runtime folder changes after a test stops, the next test can give you the path of the old restore folder. This folder can contain personal data. Delete this folder, then start the test again. If the folder is already absent, the test removes the containers for that run. You can use `list` and `fetch` during cleanup.

## The copies stopped

1. On the owner computer, run `deploy/backup/check-copies`. Check the item and the error.
2. On the server, run `myteam-offsite status`, `systemctl status myteam-offsite.timer` and `journalctl -u myteam-offsite.service -n 30`.
3. Check the UTC clock, free space and the dump times. Check the file owner and mode. Check each settings path. Replace a symbolic link in the path list with the path of the file itself.
4. Run `myteam-offsite check`. If a key fails, run `deploy/backup/setup-storage --check` on the owner computer. Check the key rights and the network connection.
5. Correct the cause. Run `systemctl start myteam-offsite.service`. If the state was damaged, the first run reports an error and makes new copies. Run it again. Check all five items.
6. If a copy is missing or different, examine the versions before you use it.

## Find a previous version

Run `deploy/backup/restore-test list` for the visible copies. A writer can hide a copy or upload a new version with the same name. The protected version stays in B2 for its retention period.

Run `deploy/backup/restore-test list --all-versions` to see the older versions and the hide records. Compare the records with the last known good backup. Select an `upload` record. Use its file ID to get that exact version. A hide record has no data.

Run `deploy/backup/restore-test fetch FILE_ID FOLDER` with an existing private folder. You can also use the full object name for a visible copy. If the name occurs in both buckets, use the file ID. The program writes `myteam_TIME.dump`, `checkin_TIME.dump` or `settings_TIME.tar` in the folder. It refuses to overwrite an existing file. The list and fetch commands mark partial archives as `INCOMPLETE`. Use a partial archive only for the settings that it contains.

## The server is lost

Start with an empty Ubuntu 24.04 server. Use the owner recovery records for the CheckIn installation, certificates, Cloudinary images and n8n data.

1. Stop releases. Revoke the writer keys if another person can have access to the old server. Keep the reader key on the owner computer.
2. Select copies from before the loss. Check the versions. Fetch both dumps and the complete settings archive by file ID into a private folder. Check the archive with `tar -tf SETTINGS.tar`. Examine the paths, links and contents in an isolated folder.
3. Install PostgreSQL, Git, Node 22, npm, PM2, Nginx and age. Check `/usr/bin/node`, `/usr/bin/npm`, `/usr/bin/pm2` and `/usr/bin/pg_restore`. Keep public traffic and scheduled tasks off. Use the protected owner records to set up the database roles.
4. Create empty databases with the correct owners. Restore each dump as its database owner. Use `pg_restore --exit-on-error --no-owner --no-privileges -d DATABASE DUMP`. Check the tables, migrations and row counts. Select the reviewed Git commit for this database. Check that all migrations for this commit are applied.
5. Restore `/root/backup_postgres.sh` and `/root/deploy-checkin.sh` from the archive. Check the scripts and their permissions. Create the private folder `/var/backups/postgres`. Run `/root/backup_postgres.sh`. Check both new dumps. Restore CheckIn and its settings from the installation records and the archive. Change exposed credentials.
6. Make a Git checkout at `/var/www/MyTeam`. Use the full commit ID from step 4. Check `git status --porcelain --untracked-files=no`. It must give no output. Install the recovered production settings as `/var/www/MyTeam/.env`. Use a regular file with root ownership and mode `0600`. Set the new credentials, `DATABASE_URL` and `APP_ENV=production`.
7. As root in `/var/www/MyTeam`, run `npm ci`, `npx prisma generate` and `npm run build`. Run `pm2 start npm --name my-team -- start`. Check the working directory and `http://127.0.0.1:3000/api/health`. Restore the approved Nginx configuration. Exclude the old link `/etc/nginx/sites-enabled/myteam-staging`. The staging procedure creates this link. Issue new certificates. Check Nginx and the production site.
8. Follow steps 1 to 10 of [staging](staging.md) from the reviewed checkout. Run `./install-staging` and `./install-staging --check` in `deploy/vps`. Install the helpers as in step 3 of that procedure. Run `/usr/local/sbin/myteam-secret-hashes` after you create `/etc/myteam`. It reads `/var/www/MyTeam/.env` and writes `/etc/myteam/production-secret-hashes`. Set up the empty `myteam_staging` database and `myteam-staging.service`.
9. On a separate build computer, use the same clean Git commit without settings files. Run `deploy/vps/build-release /path/to/empty/output`. Check the checksum. Follow step 11 of the staging procedure to upload and deploy the archive. Check the health and commit of the staging release. Follow step 12 to seed staging with synthetic data. Use the healthy release ID for the next steps.
10. Follow [production](production.md). As root in `deploy/vps`, run `./install-production` and `./install-production --check`. Install the reviewed `myteam-secret-hashes` with mode `0700`. Check that port 3004 is free. Run these commands with the healthy staging ID.

    ```bash
    install -o root -g root -m 0600 /var/www/MyTeam/.env /srv/myteam/production/shared/.env
    myteam-production prepare ID
    myteam-production cutover ID
    myteam-production status
    ```

11. Check that `/var/www/MyTeam` is a link to `/srv/myteam/production/current`. Check the saved Git folder `/var/www/MyTeam.before-5b`. Check the active ID, PM2, public health, CheckIn and the Cloudinary connection. Review the root crontab before you install it. Check the next hourly dump.
12. Configure the writer keys and start the offsite service. Check the five copies and the alarm. Do a restore test. Restore traffic and resume [releases](release.md) after the checks pass.

## Change a key holder

1. Get the new holder's public key. Check it with the holder through a second channel.
2. Replace the old public key in `recipients.txt`. Keep at least two different keys. Run `myteam-offsite check`.
3. If the old holder had the reader key, revoke it in B2. Make a reader key with only `readFiles` and `listFiles` for the two buckets. Update `reader.json` on the approved computers. Run `setup-storage --check`.
4. Check the next hourly and daily copies with the new identity. Keep an authorized identity for the old copies until they expire. A change to the recipient list has an effect only on new copies.
