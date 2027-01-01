# How we ship MyTeam

This page shows how a change gets from a pull request to the live site. Each section has a link to the detailed guide.

```text
Pull request → automatic tests → merge to master → staging → release checkbox → live site
```

| Place | Address | Data | What changes it |
| --- | --- | --- | --- |
| Staging | `https://staging.myteam7.com` | Synthetic data | Each merge to `master` |
| Production | `https://myteam7.com` | Real data | Only an approved release or rollback |

## Ship a change

1. Open a pull request to `master`. Wait for the five checks: `basic`, `build`, `migrations`, `db-tests` and `e2e`. GitHub does not permit a merge before they pass.
2. To see the change before the merge, run **Show on staging** in **Actions** with the pull request number. See [Show a version on staging](staging.md#show-a-version-on-staging).
3. Merge the pull request. Staging updates automatically. Production does not change.
4. Open staging and check the change. Get the staging password from the owner.
5. Wait for the release comment on the merged pull request. Read the list of pull requests and the database changes. One release contains all pull requests that were merged since the last release. If the comment shows new migrations or `unknown`, check the migrations before you continue. See [Release procedure](release.md#release-procedure).
6. Tick **Release to production**. Only AtanasRaev and emilbankov can do this.
7. Wait for the result in the comment. Check the live site.

Before each release, the server tries the new version and makes a database backup. If the new version is not healthy, the server usually restores the old version. See [Release to production](release.md).

## If something goes wrong

| Problem | What to do |
| --- | --- |
| A check fails on a pull request | Open the failed check and read its log. Correct the code and push again. See [Continuous integration](ci.md). |
| Staging does not update | Open the **Show on staging** run and find the job that failed. See [Show a version on staging](staging.md#show-a-version-on-staging). |
| There is no release comment | Check that **Show on staging** and **CI** passed for current `master`. If they passed, use the [manual release button](release.md#manual-release-button). |
| A release fails | Check the live site. Read the job log. See [If the release fails](release.md#if-the-release-fails). |
| The live site has a fault after a release | Ask AtanasRaev or emilbankov to run **Roll back production** in **Actions**. This usually restores the previous healthy version of the code. It does not restore the database. If the rollback is refused, make a pull request that corrects the fault. See [Roll back production](release.md#roll-back-production). |
| The **Check offsite backups** email reports a failure | Tell the owner on the same day. See [The copies stopped](backups.md#the-copies-stopped). |
| The server is lost | Tell the owner. See [The server is lost](backups.md#the-server-is-lost). |

## Backups

The server makes a backup of the MyTeam and CheckIn databases each hour. It encrypts the copies and sends them to Backblaze B2 in the EU. GitHub checks the copies twice a day. GitHub sends the owner an email if the check fails. See [Offsite backups](backups.md).

## Rules

- Do not put passwords, keys or personal data in the repository, pull requests or logs.
- Make each database change with a new migration file. Do not change a migration that is already on `master`. See [Migration checks](ci.md#migration-checks).
- Keep migrations compatible with the previous version, because a rollback does not change the database.
- Do not change the code or the database on the server by hand.

## Detailed guides

| Guide | Contents |
| --- | --- |
| [Continuous integration](ci.md) | Automatic tests and migration checks |
| [Staging](staging.md) | Test site, installation and recovery |
| [Release to production](release.md) | Release, rollback and failed releases |
| [Production release manager](production.md) | Server installation and owner commands |
| [Offsite backups](backups.md) | Backup setup, restore test and recovery |
