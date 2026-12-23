"""Offer the current staging release on its merged pull request."""
import os
import re
import subprocess
import sys

from approve_release import BOT, BOX, marker, write_comment
from release_data import (RELEASE_PATTERN, MissingData, ReadError, Refusal, api,
                          deployments, last_production)
from verify_release import master_sha, ready, staging_status


def merged_prs(root, commit, get):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ReadError("Invalid commit SHA.")
    items = get(f"{root}/commits/{commit}/pulls?per_page=100")
    if len(items) >= 100:
        raise MissingData("Pull request list is incomplete.")
    numbers = []
    for item in items:
        if item["merged_at"] and item["merge_commit_sha"] == commit and item["base"]["ref"] == "master":
            number = item["number"]
            if type(number) is not int or number <= 0:
                raise ReadError("Invalid pull request number.")
            numbers.append(number)
    return numbers


def changes(root, previous, commit, get):
    if not previous:
        return "unknown", "unknown"
    try:
        data = get(f"{root}/compare/{previous}...{commit}?per_page=100")
        if (data["status"] != "ahead" or data["total_commits"] != len(data["commits"])
                or len(data["files"]) >= 300):
            return "unknown", "unknown"
        numbers = sorted({number for item in data["commits"]
                          for number in merged_prs(root, item["sha"], get)})
        prs = ", ".join(f"#{number}" for number in numbers) or "none"
        migrations = any(item["filename"].startswith("prisma/migrations/") and item["status"] in ("added", "renamed", "copied")
                         for item in data["files"])
        return prs, "yes" if migrations else "no"
    except (MissingData, KeyError):
        return "unknown", "unknown"


def has_comment(root, number, release, get):
    page = 1
    while True:
        comments = get(f"{root}/issues/{number}/comments?per_page=100&page={page}")
        if any(comment["user"]["login"] == BOT and marker(release) in comment["body"].splitlines()
               for comment in comments):
            return True
        if len(comments) < 100:
            return False
        page += 1


def check_ready(root, get, status):
    commit = master_sha(root, get)
    return commit, ready(root, commit, get, status)


def offer(root, commit, release, get, write):
    if master_sha(root, get) != commit:
        return "Master changed. Wait for the current staging release and CI."
    numbers = merged_prs(root, commit, get)
    if len(numbers) != 1:
        return "No unique merged pull request. Use the Release to production button with the staging release ID."
    number = numbers[0]
    if has_comment(root, number, release, get):
        return "The release comment already exists."
    previous = last_production(root, get)
    if previous == commit:
        return "This commit was already released. Use the manual Release to production button."
    prs, migrations = changes(root, previous, commit, get)
    body = "\n".join([
        marker(release),
        f"Release ID: `{release}`",
        "Staging: https://staging.myteam7.com",
        f"Pull requests since the last production release: {prs}",
        f"New files in prisma/migrations: {migrations}",
        "",
        "Only AtanasRaev or emilbankov can tick this box. A tick changes the live site.",
        BOX,
    ])
    if master_sha(root, get) != commit:
        return "Master changed. Wait for the current staging release and CI."
    if any(job["conclusion"] == "success" for _, job in deployments(root, get, commit)):
        return "This commit was already released. Use the manual Release to production button."
    write(f"{root}/issues/{number}/comments", "POST", body)
    return f"Release comment added to pull request #{number}."


def main():
    try:
        root = f"repos/{os.environ['REPOSITORY']}"
        if sys.argv[1:] == ["--post"]:
            commit, release = os.environ["COMMIT"], os.environ["RELEASE"]
            if not re.fullmatch(r"[0-9a-f]{40}", commit) or not re.fullmatch(
                    RELEASE_PATTERN, release):
                raise ReadError("Invalid release data from the check job.")
            message = offer(root, commit, release, api, write_comment)
        else:
            commit, release = check_ready(root, api, staging_status)
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"commit={commit}\nrelease={release}\n")
            message = f"Staging and CI are ready for release {release}."
    except Refusal as error:
        message = f"Release is not ready. {error}"
    except (ReadError, ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        print(f"Cannot offer a release. {error}", file=sys.stderr)
        return 1
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        summary.write(message + "\n")
    print(message)
    return 0


if __name__ == "__main__":
    sys.exit(main())
