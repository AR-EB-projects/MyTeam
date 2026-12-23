# Release to production

A push to `master` updates staging and starts CI. AtanasRaev and emilbankov can release current master to production.

## Release procedure

1. Wait for **Show on staging** and the **CI** push run for current master. Make sure all five CI jobs pass. If a CI job fails, you can use **Re-run failed jobs** in CI.
2. Open `https://staging.myteam7.com`. Check the changes.
3. Open the last merged pull request. Find the release comment. Check the release ID, the list of pull requests and the database changes. If two pull requests were merged since the last release, the release includes both. If the comment reports new files in `prisma/migrations` or reports `unknown`, check the migrations before you continue.
4. Tick **Release to production**. This changes the live site.
5. Wait for the result in the comment. Check the production changes at `https://myteam7.com`.

## Manual release button

Use the button if there is no release comment (for example, after a direct push to master). The button can also release the same version again. The checkbox cannot.

1. Copy the release ID from the staging summary.
2. Open **Actions** in GitHub. Select **Release to production** and click **Run workflow**.
3. Select `master`. Enter the ID in `release` and click **Run workflow**.
4. Wait for success. Check the production changes.

Both methods check the user, workflow commit, current master, staging release and CI results. The deploy job repeats the checks in the production lock. The server copies the healthy staging release. It runs a trial with production settings, checks a new database backup and applies migrations while the old version serves. It then changes the release link, restarts the PM2 process and checks the listening process and three pages. The workflow checks the production release ID and the public `/api/health` page.

## Roll back production

1. Open **Actions** in GitHub. Select **Roll back production** and click **Run workflow**.
2. Select `master` and click **Run workflow**. Only the two release owners can start this workflow.
3. Check the summary for the release IDs before and after the rollback. Check the production changes.

The button changes production to the previous healthy release if the contract migration check permits it. It does not restore the database. A successful rollback clears the previous release pointer. A second click cannot switch forward again. If a release is in progress, the rollback waits for it and then removes that release. If that release fails, the rollback is refused, because the server can already show the previous version. Check the site first. If GitHub is not available, the owner can run `myteam-production rollback` on the server. A release that was requested before a rollback is refused. Start a new one. Start a new release with the manual **Release to production** button to release a commit that was released before. After rollback, a new release comment can report `unknown` for the changes since the last production release.

If the contract check refuses a rollback, make a pull request that corrects the problem. Keep the applied migration files. Add compatible migrations if necessary. Merge the pull request, check staging and CI, and release the new master commit.

## If the release fails

Read the job log.

- Verification, trial or backup failure leaves the live site in place. Correct the cause before you start another release.
- Migration failure leaves the old version running. The database can have changed. Ask the owner to check the migrations.
- `Health failed. Production restored` means the previous live release passed the health check again. Check the site and correct the cause of the failure.
- `Switch back failed health check` means the manager could not confirm the old version. Ask the owner to recover production.
- `Contract migration prevents switch back` means the manager must keep the new version. Ask the owner to recover production with a compatible release.
- A lost connection can leave an operation in progress. Ask the owner to check `myteam-production status` before you start another release.

Use the current comment or **Run workflow** for a new release. A tick on an outdated comment removes its box. Do not re-run an approval or a rollback. A re-run of only the deploy job fails if its verification is from an earlier attempt. Do not use any **Re-run** option on old release workflows. See the [owner procedure](production.md) for cutover and recovery.
