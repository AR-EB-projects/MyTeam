# Offsite backups

## How the copies work

The server runs `/root/backup_postgres.sh` each hour. A release can make a second dump in the same hour. At minute 20 UTC, `myteam-offsite.timer` starts `myteam-offsite.service`. The service selects the newest dump for each database in `/var/backups/postgres`. It refuses a dump that is more than 90 minutes old.

The service uses the public age keys in `/etc/myteam-offsite/recipients.txt`. It sends the encrypted files to private Backblaze B2 buckets. It makes one daily copy of each database and one daily archive of the settings paths. The first successful upload for each item sets the daily copy for that UTC day.

Object Lock in compliance mode protects each version for 7 days in the hourly bucket and 30 days in the daily bucket. The lifecycle rules hide the files after these periods and delete them one day later. The server has two writer keys. Each key has access to one bucket. The server has no private age key.

## Set up the keys

Use a private computer. Keep the master key and the private age keys away from the server. Keep the recovery records in a second safe location.

1. From the repository root, run `deploy/backup/setup-storage` once. Enter a private prefix and the absolute paths of the settings files. Enter one path on each line. Include `/srv/myteam/production/shared/.env` and the approved CheckIn settings. Use a blank line to finish. Enter the master key ID and the master key at the prompts.
2. Check the result. If setup stops, use the creation messages to find the buckets and keys in B2. Compare the records before you make more keys. A request can finish at B2 before the computer gets the reply.
3. Run `deploy/backup/setup-storage --check` to check the bucket settings and the four keys again.
4. Each key holder must run these commands on a private computer with age 1.4. Use a new file name. Enter a password when age asks for it.

   ```bash
   umask 077
   age-keygen -pq=false | age -p -o identity.age
   age -d identity.age | age-keygen -y > recipient.txt
   ```

   The server uses age 1.1. The option `-pq=false` makes a classic X25519 key. Send only `recipient.txt` to the server owner. Keep the encrypted identity and its password in separate safe locations.

5. Put your `identity.age` in `~/.config/myteam-backup/` with mode `0600`. Keep `reader.json` there. Keep a safe copy of the reader key and the list of settings paths for recovery.

## Start the service

1. On the server, use the reviewed files in `deploy/backup`. As root, run `./install-offsite` and then `./install-offsite --check`.
2. Put at least two different public keys in `/etc/myteam-offsite/recipients.txt`. Use one key on each line. Set the owner to root and the mode to `0600`.
3. Transfer `server-config.json` through the private owner channel. Set its mode to `0600`. As root, run `myteam-offsite configure < server-config.json`. Remove the transfer copy after the check.
4. Run `myteam-offsite check`. Run `systemctl daemon-reload`. Run `systemctl start myteam-offsite.service`.
5. Run `myteam-offsite status`. Check the five items. On the owner computer, run `deploy/backup/check-copies`.
6. On the server, run `systemctl enable --now myteam-offsite.timer`.
7. Set the repository secret `BACKUP_CHECKER_JSON` to the contents of `checker.json`. Run **Check offsite backups** by hand. When it passes, set the repository variable `BACKUP_CHECK_ENABLED` to `true`.

The workflow checks the copies twice a day. It reports an error for a missing copy, an hourly copy older than 3 hours or a daily copy older than 26 hours. It also reports an error if the newest copy is less than half the size of the preceding copy or if a time is more than 10 minutes in the future.

## Monthly restore test

1. Use the owner computer with Podman, age and a private tmpfs at `$XDG_RUNTIME_DIR`.
2. From the repository root, run `deploy/backup/restore-test`. If the image is missing, check the image source and run the pull command that the program gives you. Then repeat the test.
3. Enter the identity password once. The program sends the private key to age through a pipe. It uses a new container without network access for each database.
4. Check for `PASSED` in `~/.config/myteam-backup/restore-tests.log`. Check the table and row counts. The MyTeam test checks the applied migrations and the six main tables. The CheckIn test checks the tables and the total row count. The settings test checks the file names.
5. Run `deploy/backup/restore-test --daily` to test the daily database copies. To use a different encrypted identity, run `deploy/backup/restore-test --identity PATH`.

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

Run `deploy/backup/restore-test fetch FILE_ID FOLDER` with an existing private folder. You can also use the full object name for a visible copy. The program decrypts the copy in the folder. It refuses to overwrite an existing file.

## The server is lost

The copies contain the MyTeam and CheckIn databases and the selected settings. The copies do not contain Cloudinary images, n8n data or certificates. Use the separate recovery records for these items. Get the application code from a reviewed release.

1. Stop releases. If the server can be in the control of another person, revoke the two writer keys. Keep the reader key on the owner computer.
2. Select copies from before the loss. Check the versions. Fetch both dumps and the settings archive into a private folder. Use a separate folder for each version of a file.
3. Check the archive names with `tar -tf SETTINGS.tar`. Examine the files in an isolated folder. Check the paths, links and contents before you install settings.
4. Prepare a new server. Install PostgreSQL and create empty databases with the correct owners. Restore each dump into its own database with `pg_restore --exit-on-error --no-owner --no-privileges -d DATABASE DUMP`. Use the correct database role. Check the tables, migrations and row counts.
5. Restore the approved settings to `/srv/myteam/production/shared/.env` with root ownership and mode `0600`. Change exposed credentials. Run `myteam-secret-hashes` after a change to production secrets.
6. Follow [staging](staging.md) to set up `myteam_staging`, `myteam-staging.service` and `myteam-release`. Use synthetic staging data. Follow [production](production.md) for `myteam-production`, `/var/www/MyTeam` and the PM2 process `my-team`.
7. Restore the CheckIn service from its installation records. Check the Cloudinary connection. Recover n8n separately. Issue new certificates. Check the sites before you restore traffic.
8. Install the backup script and the offsite service. Configure new writer keys. Make and test new copies before you start releases again.

## Change a key holder

1. Get the new holder's public key. Check it with the holder through a second channel.
2. Replace the old public key in `recipients.txt`. Keep at least two different keys. Run `myteam-offsite check`.
3. If the old holder had the reader key, revoke it in B2. Make a reader key with only `readFiles` and `listFiles` for the two buckets. Update `reader.json` on the approved computers. Run `setup-storage --check`.
4. Check the next hourly and daily copies with the new identity. Keep an authorized identity for the old copies until they expire. A change to the recipient list has an effect only on new copies.
