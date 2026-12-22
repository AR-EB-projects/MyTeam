#!/usr/bin/env python3
"""Resolve a reviewed workflow request to a specific GitHub commit."""
import json
import os
import re
import subprocess
import sys
import time


class Refusal(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refusal(message)


def sha(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value), "Invalid commit SHA.")
    return value


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", path], timeout=15))


def migration_path(name):
    return name == "prisma/migrations" or name.startswith("prisma/migrations/")


def check_files(files, allow_database_changes):
    for file in files:
        if migration_path(file.get("previous_filename", "")) or (
            migration_path(file["filename"]) and file["status"] != "added"
        ):
            raise Refusal("An existing migration changed. Keep existing migrations and add a new migration.")
    if any(migration_path(file["filename"]) for file in files):
        require(allow_database_changes, "Database changes require allow_database_changes. The owner may need to recover the staging database (docs/staging.md step 13).")


def resolve(repository, ref, pr, allow_database_changes, get=api, sleep=time.sleep):
    require(ref == "refs/heads/master", "Run Show on staging from master.")
    require(not pr or re.fullmatch(r"[0-9]+", pr) and int(pr) > 0, "Enter a pull request number (digits only).")
    root = f"repos/{repository}"

    def master():
        return sha(get(f"{root}/git/ref/heads/master")["object"]["sha"])

    if not pr:
        return master(), "master"

    number = str(int(pr))
    pull_path = f"{root}/pulls/{number}"

    def pull():
        item = get(pull_path)
        require(item["state"] == "open", "The pull request must be open.")
        require(item["base"]["ref"] == "master", "The pull request must target master.")
        require((item["head"]["repo"] or {}).get("full_name", "").lower() == repository.lower(),
                "Fork pull requests cannot go on staging.")
        return item

    # GitHub can return a merge result for an earlier master or PR head.
    for attempt in range(10):
        base = master()
        item = pull()
        head = sha(item["head"]["sha"])
        merge = item.get("merge_commit_sha")
        if item.get("mergeable") is False:
            raise Refusal("The pull request has merge conflicts. Resolve them and try again.")
        if item.get("mergeable") is True and merge:
            merge = sha(merge)
            parents = get(f"{root}/git/commits/{merge}")["parents"]
            if [parent["sha"] for parent in parents] == [base, head]:
                # Refuse the API limit even if the final page is full and exact.
                require(item["changed_files"] < 3000, "The pull request has too many files. Split it before staging.")
                files = []
                for page in range(1, 31):
                    batch = get(f"{pull_path}/files?per_page=100&page={page}")
                    files.extend(batch)
                    if len(batch) < 100:
                        break
                require(len(files) < 3000, "The pull request has too many files. Split it before staging.")
                latest = pull()
                if (master() == base and latest["head"]["sha"] == head
                        and latest.get("mergeable") is True and latest.get("merge_commit_sha") == merge
                        and latest["changed_files"] == item["changed_files"] == len(files)
                        and len({file["filename"] for file in files}) == len(files)):
                    check_files(files, allow_database_changes)
                    return merge, f"PR #{number} with master"
        if attempt < 9:
            sleep(3)
    raise Refusal("GitHub has no current test merge commit. Wait and run Show on staging again.")


def main():
    try:
        commit, title = resolve(os.environ["REPOSITORY"], os.environ["WORKFLOW_REF"],
                                os.environ["PR_NUMBER"], os.environ["ALLOW_DATABASE_CHANGES"] == "true")
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            output.write(f"commit={commit}\ntitle={title}\n")
        print(f"Selected {title}: {commit}")
    except (Refusal, KeyError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"Cannot select a staging version. {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
