"""Read GitHub release data and check production deploy history."""
from datetime import datetime, timedelta
import json
import re
import subprocess

RELEASERS = {"atanasraev", "emilbankov"}
RELEASE_PATTERN = r"[0-9]{8}-[0-9]{4}-[0-9a-f]{12}"


class Refusal(Exception):
    pass


class ReadError(Exception):
    pass


class MissingData(ReadError):
    pass


def require(condition, message):
    if not condition:
        raise Refusal(message)


def api(path):
    try:
        result = subprocess.run(["gh", "api", "--method", "GET", path], capture_output=True,
                                text=True, check=True, timeout=30)
        return json.loads(result.stdout)
    except subprocess.CalledProcessError as error:
        if "(HTTP 404)" in error.stderr:
            raise MissingData("GitHub data is missing.") from error
        raise ReadError("Cannot read GitHub data. Check the CI run and try again.") from error
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        raise ReadError("Cannot read GitHub data. Check the CI run and try again.") from error


WORKFLOWS = (("release.yml", "workflow_dispatch", "deploy"),
             ("approve-release.yml", "issue_comment", "release / deploy"))


ROLLBACK = ("rollback-production.yml", "workflow_dispatch", "rollback")
ROLLBACK_STEP = "Roll back on VPS"


def complete(data, key):
    items = data[key]
    if data["total_count"] != len(items):
        raise MissingData("GitHub list is incomplete.")
    return items


def workflow_runs(path, get):
    data = get(path)
    count = data["total_count"]
    if count >= 1000:
        raise MissingData("GitHub run list reached its search limit.")
    items = data["workflow_runs"]
    for page in range(2, (count + 99) // 100 + 1):
        next_page = get(f"{path}&page={page}")
        if next_page["total_count"] != count:
            raise MissingData("GitHub run list changed during the read.")
        items.extend(next_page["workflow_runs"])
    if len(items) != count or len({run["id"] for run in items}) != count:
        raise MissingData("GitHub run list is incomplete.")
    return items


def deployments(root, get, commit=None, workflows=WORKFLOWS, since=None):
    """Newest run first. Include previous attempts and deploy jobs whose caller is still running."""
    for workflow, event, name in workflows:
        query = f"event={event}&branch=master&per_page=100"
        if commit:
            query += f"&head_sha={commit}"
        if since:
            query += f"&created=%3E%3D{since}"
        runs = workflow_runs(f"{root}/actions/workflows/{workflow}/runs?{query}", get)
        for run in runs:
            if run["event"] != event or run["head_branch"] != "master":
                continue
            if commit and run["head_sha"] != commit:
                continue
            # Most comment edits skip all jobs. A re-run can hide an earlier deploy, so read its jobs.
            if run["conclusion"] == "skipped" and run["run_attempt"] == 1:
                continue
            jobs = complete(get(f"{root}/actions/runs/{run['id']}/jobs?filter=all&per_page=100"), "jobs")
            for job in jobs:
                if job["name"] == name:
                    yield run, job


def last_production(root, get):
    try:
        # The deploy lock runs releases in order. The newest successful run of each workflow is sufficient.
        latest = [next(((job["completed_at"], run["head_sha"], workflow == ROLLBACK)
                        for run, job in deployments(root, get, workflows=(workflow,))
                        # A rollback can change production before it ends, or fail in a later check.
                        if (deploy_started(job, ROLLBACK_STEP) if workflow == ROLLBACK else
                            job["status"] == "completed" and job["conclusion"] == "success")), None)
                  for workflow in (*WORKFLOWS, ROLLBACK)]
        successful = [item for item in latest if item]
    except MissingData:
        return None
    if not successful:
        return None
    if any(rollback and not date for date, _, rollback in successful):
        return None
    if any(not date or not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit)
           for date, commit, _ in successful):
        raise ReadError("Invalid production deploy data.")
    date = max(date for date, _, _ in successful)
    commits = {None if rollback else commit for completed, commit, rollback in successful if completed == date}
    return commits.pop() if len(commits) == 1 else None


def deploy_started(job, name="Deploy on VPS"):
    """Return false only if the VPS step did not run. Missing step data of a finished job is not proof."""
    step = next((step for step in job["steps"] if step["name"] == name), {})
    if "skipped" in (job["conclusion"], step.get("conclusion")):
        return False
    return bool(step.get("started_at") or step.get("conclusion") or job["conclusion"])


def day_before(created):
    # A run waits for the lock for minutes. One day is sufficient and keeps the list short.
    return (datetime.fromisoformat(created) - timedelta(days=1)).date().isoformat()


def guard_rollback(root, run_id, get):
    """Run inside the production deploy lock. A failed release can restore the previous version itself."""
    created = get(f"{root}/actions/runs/{run_id}")["created_at"]
    for _, job in deployments(root, get, since=day_before(created)):
        require(job["conclusion"] == "success" or not deploy_started(job)
                or job["completed_at"] and job["completed_at"] < created,
                "A release failed after this rollback was requested. Production can already show the previous "
                "version. Check production. Start a new rollback only if it is still necessary.")


def guard_deploy(root, commit, run_id, get, repeat=False):
    """Run inside the production deploy lock, before any production secret is used.

    Only the manual button can repeat a successful release of the same commit.
    """
    created = get(f"{root}/actions/runs/{run_id}")["created_at"]
    for _, job in deployments(root, get, workflows=(ROLLBACK,), since=day_before(created)):
        require(not deploy_started(job, ROLLBACK_STEP) or job["completed_at"] and job["completed_at"] < created,
                "A rollback started after this release was requested. Check production and start a new release.")
    for _, job in deployments(root, get, commit):
        require(repeat or job["conclusion"] != "success", "This commit was already released. Use the manual Release to production button.")
        if deploy_started(job):
            require(job["completed_at"] and job["completed_at"] < created,
                    "A deployment started while this release was pending. Check production and start a new release.")
