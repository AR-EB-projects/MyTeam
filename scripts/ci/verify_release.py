#!/usr/bin/env python3
"""Check whether current master can go to production."""
import os
from pathlib import Path
import re
import subprocess
import sys

from release_data import (RELEASERS, RELEASE_PATTERN, ReadError, Refusal, api, guard_deploy, require)

REQUIRED_JOBS = ("basic", "build", "migrations", "db-tests", "e2e")


def staging_status():
    command = Path(__file__).resolve().parents[2] / "deploy/vps/staging-status"
    try:
        return subprocess.check_output([command], text=True, timeout=90).splitlines()
    except (OSError, subprocess.SubprocessError) as error:
        raise ReadError("Cannot confirm staging status. Check staging and try again.") from error


def master_sha(root, get):
    commit = get(f"{root}/git/ref/heads/master")["object"]["sha"]
    if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ReadError("Invalid master commit SHA.")
    return commit


def check_ci(root, commit, get):
    runs = get(f"{root}/actions/workflows/ci.yml/runs?event=push&branch=master&head_sha={commit}&per_page=100")
    if runs.get("total_count", len(runs["workflow_runs"])) > len(runs["workflow_runs"]):
        raise ReadError("CI run list is incomplete.")
    matches = [run for run in runs["workflow_runs"] if run["head_sha"] == commit
               and run["event"] == "push" and run["head_branch"] == "master"]
    require(matches, "No CI push run on this master commit. Wait for CI.")
    run = max(matches, key=lambda item: item["run_number"])
    require(run["status"] == "completed", f"CI run {run['id']} is {run['status']}. Wait for CI.")
    require(run["conclusion"] == "success", f"CI run {run['id']} ended with {run['conclusion']}.")
    data = get(f"{root}/actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")
    jobs = data["jobs"]
    if data.get("total_count", len(jobs)) > len(jobs):
        raise ReadError("CI job list is incomplete.")
    for name in REQUIRED_JOBS:
        found = [job for job in jobs if job["name"] == name]
        require(len(found) == 1, f"CI job {name} is missing or ambiguous. Run all CI jobs.")
        job = found[0]
        require(job["status"] == "completed" and job["conclusion"] == "success",
                f"CI job {name} has status {job['status']} and conclusion {job['conclusion']}.")


def ready(root, commit, get, status, release=None):
    current, maintenance, active = status()
    require(re.fullmatch(RELEASE_PATTERN, current) and current.endswith(f"-{commit[:12]}"),
            "Staging shows a different release. Show master on staging.")
    require(release is None or current == release, "Staging shows a different release. Show master on staging.")
    require(maintenance == "no", "Staging is in maintenance. Recover staging first.")
    require(active == "yes", "Staging service is inactive. Recover staging first.")
    check_ci(root, commit, get)
    require(master_sha(root, get) == commit, "Master changed during verification. Show current master on staging.")
    return current


def verify(repository, ref, actor, triggering_actor, release, workflow_commit, get=api, status=staging_status):
    require(ref == "refs/heads/master", "Run Release to production from master.")
    require(actor.lower() in RELEASERS and triggering_actor.lower() in RELEASERS,
            "Only the production release owners can start or re-run this workflow.")
    release = release.strip()
    require(re.fullmatch(RELEASE_PATTERN, release), "Invalid release ID format.")
    root = f"repos/{repository}"
    commit = master_sha(root, get)
    require(workflow_commit == commit, "Workflow commit does not match current master. Start a new release.")
    require(release.endswith(f"-{commit[:12]}"), "Release ID does not match current master. Show master on staging.")
    ready(root, commit, get, status, release)
    return commit


def main():
    try:
        release = os.environ["RELEASE"].strip()
        attempt = os.environ["GITHUB_RUN_ATTEMPT"]
        if os.environ["GITHUB_EVENT_NAME"] == "issue_comment":
            from approve_release import check_live, read_event
            require(attempt == "1", "Tick the current release comment again. Do not re-run an approval.")
            event = read_event()
            require(check_live(f"repos/{os.environ['REPOSITORY']}", event, api) == release,
                    "The release ID does not match the approval.")
        commit = verify(os.environ["REPOSITORY"], os.environ["WORKFLOW_REF"], os.environ["ACTOR"],
                        os.environ["TRIGGERING_ACTOR"], release, os.environ["GITHUB_SHA"])
        if sys.argv[1:] == ["--deploy"]:
            root = f"repos/{os.environ['REPOSITORY']}"
            guard_deploy(root, commit, int(os.environ["GITHUB_RUN_ID"]), api,
                         repeat=os.environ["GITHUB_EVENT_NAME"] == "workflow_dispatch")
            if os.environ["GITHUB_EVENT_NAME"] == "issue_comment":
                check_live(root, event, api)
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            output.write(f"commit={commit}\nattempt={attempt}\nrelease={release}\n")
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            summary.write(f"Verified staging release `{release}` and CI for `{commit}`.\n")
    except (Refusal, ReadError, KeyError, ValueError, OSError, TypeError) as error:
        print(f"Cannot release to production. {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
