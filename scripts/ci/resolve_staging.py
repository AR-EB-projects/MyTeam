#!/usr/bin/env python3
"""Select a staging version and make the same commit in the build job."""
import base64
import json
import os
from pathlib import Path
import re
import subprocess
import sys


class Refusal(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refusal(message)


def sha(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value), "Invalid commit SHA.")
    return value


def api(path):
    try:
        return json.loads(subprocess.check_output(["gh", "api", path], timeout=15))
    except subprocess.CalledProcessError as error:
        raise Refusal("GitHub did not return the requested data. Check the pull request number and try again.") from error


def git(directory, *args, extra_env=None):
    # Use only the configuration of the empty repository that this script creates.
    env = {"PATH": os.environ["PATH"], "LC_ALL": "C", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": os.devnull, "GIT_ATTR_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0"}
    env.update(extra_env or {})
    return subprocess.check_output(
        ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.attributesFile=/dev/null", *args],
        cwd=directory, env=env, stderr=subprocess.PIPE)


def prepare(directory, url, token, master, head):
    master = sha(master)
    commits = [master, sha(head)] if head else [master]
    directory.mkdir()
    git(directory, "init", "--template=", "--object-format=sha1")
    # Give only the fetch command an authentication header. Do not store credentials.
    header = base64.b64encode(f"x-access-token:{token}".encode()).decode()
    auth = {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.https://github.com/.extraheader",
            "GIT_CONFIG_VALUE_0": f"AUTHORIZATION: basic {header}"}
    try:
        git(directory, "fetch", "--no-tags", "--no-recurse-submodules", url, *commits, extra_env=auth)
    except subprocess.CalledProcessError as error:
        raise Refusal("Cannot fetch the selected commits. Run Show on staging again.") from error
    if not head:
        return master

    try:
        tree = sha(git(directory, "merge-tree", "--write-tree", "--no-messages", master, head,
                       extra_env={"GIT_ATTR_SOURCE": master}).decode().strip())
    except subprocess.CalledProcessError as error:
        if error.returncode == 1:
            raise Refusal("The pull request has merge conflicts. Resolve them and try again.") from error
        raise

    # Fixed identity, dates and message make the commit reproducible.
    identity = {"GIT_AUTHOR_NAME": "MyTeam Staging", "GIT_AUTHOR_EMAIL": "staging@myteam7.com",
                "GIT_COMMITTER_NAME": "MyTeam Staging", "GIT_COMMITTER_EMAIL": "staging@myteam7.com",
                "GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z", "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z"}
    return sha(git(directory, "commit-tree", tree, "-p", master, "-p", head,
                   "-m", "Merge pull request for staging", extra_env=identity).decode().strip())


def check_files(directory, master, commit, allow_database_changes):
    # Without rename detection, each rename is a deletion and an addition.
    changes = git(directory, "diff", "--name-status", "-z", "--no-renames", "--no-ext-diff",
                  "--no-textconv", "--ignore-submodules=none", master, commit, "--").split(b"\0")
    migrations = []
    for status, name in zip(changes[::2], changes[1::2]):
        if name == b"prisma/migrations" or name.startswith(b"prisma/migrations/"):
            migrations.append((status, name))
    require(all(status == b"A" for status, _ in migrations),
            "An existing migration changed. Keep existing migrations and add a new migration.")
    # The release archive check refuses control characters. Refuse them before the build.
    require(all(re.fullmatch(rb"[A-Za-z0-9_./-]+", name) for _, name in migrations),
            "A new migration file name has an unsupported character.")
    require(not migrations or allow_database_changes,
            "Database changes require allow_database_changes. The owner may need to recover the staging database (docs/staging.md step 13).")


def resolve(directory, url, token, repository, ref, pr, allow_database_changes, get=api):
    require(ref == "refs/heads/master", "Run Show on staging from master.")
    require(not pr or re.fullmatch(r"[0-9]+", pr) and int(pr) > 0, "Enter a pull request number (digits only).")
    root = f"repos/{repository}"
    master = sha(get(f"{root}/git/ref/heads/master")["object"]["sha"])
    if not pr:
        return master, master, "", "master"

    number = str(int(pr))
    item = get(f"{root}/pulls/{number}")
    require(item["state"] == "open", "The pull request must be open.")
    require(item["base"]["ref"] == "master", "The pull request must target master.")
    require((item["head"]["repo"] or {}).get("full_name", "").lower() == repository.lower(),
            "Fork pull requests cannot go on staging.")
    head = sha(item["head"]["sha"])
    commit = prepare(directory, url, token, master, head)
    check_files(directory, master, commit, allow_database_changes)
    return commit, master, head, f"PR #{number} with master"


def rebuild(directory, url, token, master, head, expected):
    expected = sha(expected)
    commit = prepare(directory, url, token, master, head)
    require(commit == expected, "The build commit does not match the selected commit.")
    git(directory, "checkout", "--detach", "--no-recurse-submodules", commit)
    require(not git(directory, "status", "--porcelain", "--untracked-files=all"), "Clean commit required.")


def main():
    try:
        directory = Path(os.environ["RUNNER_TEMP"]) / "staging-source"
        repository = os.environ["REPOSITORY"]
        url = f"https://github.com/{repository}.git"
        token = os.environ["GH_TOKEN"]
        if sys.argv[1:] == ["--build"]:
            rebuild(directory, url, token, os.environ["MASTER_SHA"], os.environ["HEAD_SHA"],
                    os.environ["EXPECTED_COMMIT"])
        else:
            require(not sys.argv[1:], "Invalid staging command.")
            commit, master, head, title = resolve(directory, url, token, repository, os.environ["WORKFLOW_REF"],
                                                  os.environ["PR_NUMBER"], os.environ["ALLOW_DATABASE_CHANGES"] == "true")
            with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                output.write(f"commit={commit}\nmaster_sha={master}\nhead_sha={head}\ntitle={title}\n")
            print(f"Selected {title}: {commit}")
    except (Refusal, KeyError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"Cannot prepare a staging version. {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
