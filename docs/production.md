# Production release manager

Use these procedures in an owner SSH session. Keep the staging installation in place. Use the reviewed files from `deploy/vps`.

## Install

1. Check that `/usr/bin/npm`, `/usr/bin/node`, `/usr/bin/pm2`, `/usr/bin/pg_restore` and `/root/backup_postgres.sh` are correct on the VPS. Correct the path constants in `myteam-production` if necessary. Check that port 3004 is free. Check that the PM2 process `my-team` uses `/var/www/MyTeam` as its working directory.
2. Make sure that there is no release in progress. Run the installer as root from the reviewed directory.

   ```bash
   ./install-production
   ./install-production --check
   ```

3. Generate a separate Ed25519 SSH key for production. Give GitHub the private key in `PRODUCTION_SSH_KEY`. Put its public key in `/home/deploy-production/.ssh/authorized_keys` with the `restrict` option. Set the directory mode to `0700` and the file mode to `0600`. Set the owner and group to `deploy-production`.
4. Check `sshd -t`. Check the effective settings with `sshd -T -C user=deploy-production,host=localhost,addr=127.0.0.1`. Reload SSH in the owner session. Keep that session open while you test a second owner connection.
5. Test `status` with the production key and staging host name. Check that the production key cannot run owner commands or staging commands. Check that the staging key cannot run production commands. Do not start a deployment during this test.

The production installer installs a private copy of `myteam-release`. Use reviewed files to update this copy and `myteam-production` together. The staging installation has its own copy. Before the cutover, also install the reviewed `myteam-secret-hashes` as `/usr/local/sbin/myteam-secret-hashes` (root, mode `0700`). The earlier version cannot read the settings after the cutover.

## Dry run and cutover

1. Check the full Git commit of the old production folder and its tracked files. Staging must show that same commit. Use its healthy release ID for the cutover. Do the cutover before the next merge to master, because a merge changes staging. If staging already shows a newer commit, do not continue. Ask for a staging rollback to the retained release with the old commit. Check that the database has all migrations for this commit and that the old site is healthy.
2. Copy the production settings to the private folder. Use root to do this. Do not print the settings.

   ```bash
   install -o root -g root -m 0600 /var/www/MyTeam/.env /srv/myteam/production/shared/.env
   myteam-production prepare ID
   ```

   Replace `ID` with the staging release ID. The trial uses production settings and the production database on port 3004. It does not change the live site or apply migrations. Check the trial result. If the trial fails, read `journalctl -u myteam-production-trial`.
3. Use a quiet period. Do not restart the server during the cutover. Run `myteam-production cutover ID`. The manager checks the old Git HEAD and tracked files, copies the settings again, records the contract migrations as applied, runs the trial and checks a new backup. It moves the old folder to `/var/www/MyTeam.before-5b`. It makes `/var/www/MyTeam` a link to `/srv/myteam/production/current`. It restarts `my-team` and checks the listening process and three pages.
4. Run `myteam-production status`. Check that the current ID is correct, the pending operation is `no`, the cutover is `yes` and the live process runs current. Check the public site, logs, cron tasks and the next hourly backup. Check that the PM2 entry still uses the original working directory and command. Check that the production settings take effect.
5. Do not lose the owner access. Find out how the owner logs in as root. If the owner uses the old deploy key, add a different owner key first and test a new login with it. Keep a second root session open. Then remove the old production deploy key from the authorized keys of root and remove the old `VPS_*` Actions secrets. Disable the old `/root/deploy-my-team.sh` entry point. Keep the owner access and staging key. Old workflow runs can still use their old instructions. Do not re-run them.

A failure before the cutover leaves the old site in place. If cutover health fails, the manager puts the old folder back and checks it. If the operation is interrupted, run the same cutover command or `myteam-production leave`. A pending cutover record makes the manager restore the old folder first.

## Operation and recovery

Use [Release to production](release.md) for normal releases. The manager holds the production lock during each change. It holds the staging lock while it checks and copies the staged release. The copy has a private cache and uses the shared production settings. It keeps current, previous and one more healthy release.

Run `myteam-production status` before you attempt recovery. If a normal release has a pending record, repeat the deploy with the same ID. The manager restores the old version and checks it before it continues. If a contract migration can have applied, it keeps the new version and checks it again. If recovery fails, inspect the PM2 logs and database state. Correct the cause before you start another release. A failed migration can change the database. A restore of a release does not restore database data.

To edit settings, use `sudoedit /srv/myteam/production/shared/.env`. Keep root ownership and mode `0600`. Keep exactly one `APP_ENV=production` and a `DATABASE_URL`. If you change a password or key, run `/usr/local/sbin/myteam-secret-hashes` again so that staging refuses the new value. Use a reviewed settings change and check production after `pm2 restart my-team`. The PM2 command must stay the same.

## Return to the old folder

`myteam-production leave` is an emergency owner command. It puts the saved Git folder back, restarts the same process and checks the site. The old folder has its original settings. The command refuses if a deployment attempted migrations that differ from the live release since cutover. This includes a failed migration, because the database can have changed. The manager also checks migration status from the old folder before it permits the return. Do not apply migrations outside the manager. If the database state is uncertain, investigate the database before you attempt an emergency return.

If `leave` is interrupted, run `myteam-production leave` again. The pending record lets it finish the interrupted folder change. If health fails, correct the cause and repeat the command.

After 30 days, review the need for the saved Git folder. When the owner approves its removal, delete `/var/www/MyTeam.before-5b` only. Check it is the real saved folder first. Retain the database backups as usual. After removal, `leave` is unavailable. The rollback button still uses retained production releases.
