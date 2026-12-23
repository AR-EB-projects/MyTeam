#!/usr/bin/env python3
"""Check whether current master can go to production."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

RELEASERS = {"atanasraev", "emilbankov"}
REQUIRED_JOBS = ("basic", "build", "migrations", "db-tests", "e2e")


class Refusal(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refusal(message)


def api(path):
    try:
        return json.loads(subprocess.check_output(["gh", "api", "--method", "GET", path], timeout=30))
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        raise Refusal("Cannot read GitHub data. Check the CI run and try again.") from error


def staging_status():
    command = Path(__file__).resolve().parents[2] / "deploy/vps/staging-status"
    try:
        return subprocess.check_output([command], text=True, timeout=90).splitlines()
    except (OSError, subprocess.SubprocessError) as error:
        raise Refusal("Cannot confirm staging status. Check staging and try again.") from error


def master_sha(root, get):
    commit = get(f"{root}/git/ref/heads/master")["object"]["sha"]
    require(isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit), "Invalid master commit SHA.")
    return commit


def check_ci(root, commit, get):
    runs = get(f"{root}/actions/workflows/ci.yml/runs?event=push&branch=master&head_sha={commit}&per_page=100")
    matches = [run for run in runs["workflow_runs"] if run["head_sha"] == commit
               and run["event"] == "push" and run["head_branch"] == "master"]
    require(matches, "No CI push run on this master commit. Wait for CI.")
    run = max(matches, key=lambda item: item["run_number"])
    require(run["status"] == "completed", f"CI run {run['id']} is {run['status']}. Wait for CI.")
    require(run["conclusion"] == "success", f"CI run {run['id']} ended with {run['conclusion']}.")
    jobs = get(f"{root}/actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")["jobs"]
    for name in REQUIRED_JOBS:
        found = [job for job in jobs if job["name"] == name]
        require(len(found) == 1, f"CI job {name} is missing or ambiguous. Run all CI jobs.")
        job = found[0]
        require(job["status"] == "completed" and job["conclusion"] == "success",
                f"CI job {name} has status {job['status']} and conclusion {job['conclusion']}.")


def verify(repository, ref, actor, triggering_actor, release, get=api, status=staging_status):
    require(ref == "refs/heads/master", "Run Release to production from master.")
    require(actor.lower() in RELEASERS and triggering_actor.lower() in RELEASERS,
            "Only the production release owners can start or re-run this workflow.")
    require(re.fullmatch(r"[0-9]{8}-[0-9]{4}-[0-9a-f]{12}", release), "Invalid release ID format.")
    root = f"repos/{repository}"
    commit = master_sha(root, get)
    require(release.endswith(f"-{commit[:12]}"), "Release ID does not match current master. Show master on staging.")
    current, maintenance, active = status()
    require(current == release, "Staging shows a different release. Show master on staging.")
    require(maintenance == "no", "Staging is in maintenance. Recover staging first.")
    require(active == "yes", "Staging service is inactive. Recover staging first.")
    check_ci(root, commit, get)
    require(master_sha(root, get) == commit, "Master changed during verification. Show current master on staging.")
    return commit


def main():
    try:
        commit = verify(os.environ["REPOSITORY"], os.environ["WORKFLOW_REF"], os.environ["ACTOR"],
                        os.environ["TRIGGERING_ACTOR"], os.environ["RELEASE"])
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            output.write(f"commit={commit}\nattempt={os.environ['GITHUB_RUN_ATTEMPT']}\n")
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            summary.write(f"Verified staging release `{os.environ['RELEASE']}` and CI for `{commit}`.\n")
    except (Refusal, KeyError, ValueError, OSError, TypeError) as error:
        print(f"Cannot release to production. {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
