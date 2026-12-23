# Release to production

A push to `master` updates staging and starts CI. AtanasRaev and emilbankov can release current master to production.

## Release procedure

1. Wait for **Show on staging** and the **CI** push run for current master. Make sure all five CI jobs pass. If a job fails, you can use **Re-run failed jobs** in CI. The release check then accepts the earlier results of the other jobs because they tested the same commit.
2. Open `https://staging.myteam7.com`. Check the changes.
3. Copy the release ID from the staging summary.
4. Open **Actions** in GitHub. Select **Release to production** and click **Run workflow**.
5. Select `master`. Enter the ID in `release` and click **Run workflow**.
6. Wait for success. Check the production changes at `https://myteam7.com`.

The workflow checks the user, branch, staging status and CI results. It checks master again on the VPS before it starts `/root/deploy-my-team.sh`. The script deploys current master. The workflow then checks the production commit and `/api/health`. Do not merge another pull request or change staging during a release. A change to master during the script can deploy a different commit and cause the final check to fail.

## Undo a release

1. Make a pull request that reverts the change. Keep applied migration files. Add a compatible migration if necessary.
2. Merge the pull request. Wait for staging and CI.
3. Check staging and release the new master commit with the release procedure above.

## If the release fails

Read the job log. If verification fails, correct the cause and start a new run. If deployment or the health check fails, ask the owner to check production and migrations before you start another release. Production can have changed. The workflow does not restore the previous commit or database automatically.

Use **Run workflow** for a new release. **Re-run all jobs** repeats verification. A re-run of only the deploy job fails if its verification is from an earlier attempt. Do not use any **Re-run** option on old **Deploy to VPS** runs. GitHub uses the old workflow and it can deploy current master without these checks.
