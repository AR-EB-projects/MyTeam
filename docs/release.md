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

Both methods check the user, workflow commit, current master, staging release and CI results. The deploy job repeats the checks before it uses production credentials. It checks master again on the VPS before it starts `/root/deploy-my-team.sh`. The workflow then checks the production commit and `/api/health`. Do not merge another pull request or change staging during a release. A change to master during the script can deploy a different commit and cause the final check to fail.

## Undo a release

1. Make a pull request that reverts the change. Keep applied migration files. Add a compatible migration if necessary.
2. Merge the pull request. Wait for staging and CI.
3. Check staging and release the new master commit.

## If the release fails

Read the job log. If verification fails, correct the cause and tick the box again. If deployment or the health check fails, ask the owner to check production and migrations before you start another release. Production can have changed. The workflow does not restore the previous commit or database automatically.

Use the current comment or **Run workflow** for a new release. A tick on an outdated comment changes nothing and removes its box. Do not re-run an approval. A re-run of only the deploy job fails if its verification is from an earlier attempt. Do not use any **Re-run** option on old **Deploy to VPS** runs. GitHub uses the old workflow and it can deploy current master without these checks.
