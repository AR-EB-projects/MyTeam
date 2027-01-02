# Load a pseudonymized copy into staging

Only the owner can load a copy. Get separate approval for the copy, the load and the seed. Pause deployments. Limit access to staging. Keep the file and staging private.

The pseudonymized copy still contains personal data. Someone with access to production can match exact times, amounts, birth years, attendance, absence reasons, group sizes and the order of registrations. Keep the staging password private and delete the files after use.

The tool builds a new database from the repository migrations. The source must have one successful entry for each repository migration. The tool accepts a rolled-back entry only if it is unfinished, has 0 applied steps and the same migration succeeded. The checksum must contain 64 lowercase hexadecimal characters. The tool checks the checksum of each successful entry against the repository file or the same file with CRLF line endings. The tool adds missing `players.avatar_url` and `players.nfc_tag_id` columns to the temporary source database. Both columns contain only `NULL` in the output. It replaces names, IDs, birthdays, weights and jersey numbers. It removes notification history. The seed creates new accounts. They may lack access to messages filtered by the original sender.

The copy needs a Linux file system that supports anonymous temporary files. The restore container runs for up to 30 minutes. If a run stops abruptly, start the tool again with the same user and runtime directory. It checks its run record and cleans up the earlier container and files before fetching another backup.

Use a private tmpfs for `XDG_RUNTIME_DIR` with at least 1 GiB free plus three times the encrypted backup size. Allow extra space for larger results and PostgreSQL temporary files. The copy requires at least 4 GiB of `MemAvailable` and either disabled swap or RAM-only zram. The 112,481-row synthetic rehearsal reached 243 MiB peak process RSS. The 4 GiB minimum leaves headroom for PostgreSQL and temporary files. Check the actual backup separately.

Both tools and the restore containers set the core limit to zero. Disable persistent crash collection and hibernation on the owner machine. A kernel crash handler that receives dumps through a pipe can bypass the core size limit.

1. Check the [staging installation](staging.md). Require a healthy current release and the installed cleanup service. Check free space on the server for the file, the SQL, the database and the transaction log.
2. On the owner computer, use the reviewed copy tool with the production migrations. Use the reader setup for `deploy/backup/restore-test`. The default folder is `~/.local/share/myteam-staging-data`. Use encrypted storage. For a different folder, use `--output` with an existing folder you own, mode 0700, outside Git. From the repository root, run:

   ```sh
   umask 077
   deploy/staging-data/make-copy
   local_dump="$HOME/.local/share/myteam-staging-data/staging-data_TIME.dump"
   ```

   Set `TIME` to the new file’s timestamp. For `--output`, set `local_dump` to the exact absolute path in that folder. Keep this shell open through step 5. Use only the new `staging-data_TIME.dump` after all checks pass. The first three lines give the format, the SHA-256 and the byte count of the dump. The hash checks integrity. Trust the source of the file. Never add a header to a raw dump.
3. Use your verified owner SSH connection. Replace `TIME` and `OWNER` below. Send the file to a new private folder. Use the same name on both computers.

   ```sh
   ssh OWNER 'umask 077 && mkdir -m 0700 staging-copy'
   scp "$local_dump" OWNER:staging-copy/
   ```

4. In the owner session on the server, run:

   ```sh
   file="$HOME/staging-copy/staging-data_TIME.dump"
   sudo test ! -e /root/staging-data_TIME.dump &&
   sudo install -o root -g root -m 0600 "$file" /root/staging-data_TIME.dump &&
   rm -- "$file" &&
   sudo /usr/local/sbin/myteam-release load-data /root/staging-data_TIME.dump
   sudo /usr/local/sbin/myteam-release status
   ```

   Use a new destination. The file must have one link and a path with no symbolic links. The limit is 3 GiB including the header. Expect `Staging active after load-data`, no maintenance and an active service. Check the staging site and the generated names. Keep deployments paused until you finish.
5. Delete the file on the server with `sudo rm -- /root/staging-data_TIME.dump`. Delete the local file with `rm -- "$local_dump"`. Remove any transfer copies after failure too.
6. To return to synthetic data, run `sudo /usr/local/sbin/myteam-release seed`. Check that `sudo /usr/local/sbin/myteam-release data-status` shows `Loaded data: no` and verify the two synthetic clubs before you resume deployments.

## Recovery

Check `sudo /usr/local/sbin/myteam-release status`. Wait for the load, migration, cleanup and seed units to finish. The manager removes its private copy. After a reboot, status also removes a copy left by an interrupted command.

| Result | Owner action |
| --- | --- |
| File check fails before maintenance | Check the file or free space. Repeat `load-data FILE`. |
| Load fails before commit | The old rows stay. The manager runs migrations and checks health. Check status and the data. |
| Maintenance shows `load-data` | Check free space and job status. Use `deploy ID` with the displayed ID to run migrations and start staging. Check which data is present. |
| You want to replace the data again | Repeat `load-data FILE` with a checked file. A new load replaces the whole public schema. |
| You want synthetic data during load maintenance | Run `seed`. It runs current migrations first. |
| Migration or health fails again | Keep maintenance active. Follow [staging recovery](staging.md#13-recover-an-interruption-or-failure). |

An interruption can hide a commit. A deploy of the displayed ID or a newer release keeps the database that survived. A rollback changes the release only.

The manager records `loaded` before each load. If `data-status` shows `Loaded data: yes`, the next seed runs the installed cleanup service to empty all public tables except migration history. An empty or unknown marker also requires cleanup.

If status shows `Maintenance operation: seed.` and `data-status` shows `Loaded data: yes`, cleanup is unconfirmed. Web stays stopped. The manager refuses deploy, rollback and new loads. Wait for cleanup and seed to finish, then retry `seed` or follow the [approved reset procedure](staging.md#13-recover-an-interruption-or-failure).

After cleanup commits, the manager records `cleaned` before seeding. If `data-status` shows `Loaded data: cleaned, seed needed`, retry `seed` during seed maintenance or deploy the displayed ID or a newer release. Deploy runs migrations, seeds the selected release and checks web health. Seed or health failure keeps maintenance active and preserves `cleaned` for retry.

After seed and health succeed, the manager removes the marker and syncs its directory before clearing maintenance. If removal or sync fails, web stops and maintenance stays active. Check `status` and `data-status` again before retrying. An approved reset also clears the marker.

The manager records the current release's contract migrations before the load. It keeps all earlier contract records. The file can have an older migration history. The loader checks its names and checksums against the current release. The manager runs pending migrations before it starts web. Only the approved database reset clears the contract records.
