"""Check an exact checkbox edit and update only the same comment."""
import json
import os
import re
import subprocess
import sys

from release_data import (RELEASERS, RELEASE_PATTERN, ReadError, Refusal, api,
                          complete, deploy_started, deployments, require)

MARKER = "<!-- myteam-production-release:"
BOX = "- [ ] Release to production"
TICK = "- [x] Release to production"
BOT = "github-actions[bot]"
RESULT_PREFIX = "Release result: "


def marker(release):
    return f"{MARKER} {release} -->"


def read_event():
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as file:
        return json.load(file)


def text(body):
    # A browser edit can change the line endings.
    return body.replace("\r\n", "\n")


def approval(event):
    comment = event["comment"]
    require(event["action"] == "edited" and "pull_request" in event["issue"]
            and comment["user"]["login"] == BOT, "This is not a release comment edit.")
    old = text(event["changes"]["body"]["from"])
    new = text(comment["body"])
    markers = re.findall(rf"^{re.escape(MARKER)} ({RELEASE_PATTERN}) -->$", old, re.MULTILINE)
    require(len(markers) == 1 and old.count(MARKER) == 1, "Invalid release marker.")
    require(old.splitlines().count(BOX) == 1 and
            len(re.findall(r"^\s*[-+*]\s+\[[ xX]\]", old, re.MULTILINE)) == 1,
            "Expected one unticked release box.")
    require(f"Release ID: `{markers[0]}`" in old.splitlines(), "The visible release ID does not match the marker.")
    require(new == old.replace(BOX, TICK, 1), "Only the release box can change.")
    require(type(comment["id"]) is int and comment["id"] > 0, "Invalid comment ID.")
    return markers[0]


def check_live(root, event, get):
    release = approval(event)
    comment = event["comment"]
    current = get(f"{root}/issues/comments/{comment['id']}")
    require(current["user"]["login"] == BOT and text(current["body"]) == text(comment["body"])
            and current["updated_at"] == comment["updated_at"],
            "The release comment changed. Read the current comment.")
    return release


def authorized(actor, triggering_actor):
    return actor.lower() in RELEASERS and triggering_actor.lower() in RELEASERS


def write_comment(path, method, body):
    subprocess.run(["gh", "api", "--method", method, path, "--input", "-"],
                   input=json.dumps({"body": body}), text=True, capture_output=True, check=True, timeout=30)


def finish(root, event, actor, result, run_url, get, write, state="refused"):
    """Return false if a person changed the comment while this run was active."""
    try:
        check_live(root, event, get)
    except Refusal:
        return False
    old = event["changes"]["body"]["from"]
    lines = [line for line in old.splitlines() if not line.startswith(RESULT_PREFIX)]
    if result == "success":
        require(authorized(actor, actor), "Unexpected release owner.")
        lines = [f"Released to production by {actor}. [Run]({run_url})" if line == BOX else line
                 for line in lines]
    elif state in ("released", "outdated"):
        message = ("Already released to production. Use the manual Release to production button to release it again." if state == "released" else
                   "This offer is outdated: master changed. Use the newest release comment. "
                   "If you ticked this box before, check that run and production.")
        lines = [f"{message} [Run]({run_url})" if line == BOX else line for line in lines]
    else:
        reason = ("failed during release: check production before you try again" if state == "failed"
                  else "refused before any change")
        lines.append(f"{RESULT_PREFIX}{reason}. [Run]({run_url})")
    write(f"{root}/issues/comments/{event['comment']['id']}", "PATCH", "\n".join(lines))
    return True


def production_state(root, commit, run_id, call_skipped, get):
    """Return the state and the run that explains it. Another run can release the commit while this run waits."""
    try:
        jobs = [(run["id"], job) for run, job in deployments(root, get, commit)]
        own = [job for number, job in jobs if number == run_id]
        if not own and not call_skipped:
            # A missing deploy job is not proof. The failed check that comes before it is proof.
            checks = complete(get(f"{root}/actions/runs/{run_id}/jobs?filter=all&per_page=100"), "jobs")
            if not any(job["name"] == "release / verify" and job["conclusion"] == "failure" for job in checks):
                return "failed", run_id
        if any(deploy_started(job) for job in own):
            return "failed", run_id
        for state, found in (("released", lambda job: job["conclusion"] == "success"), ("failed", deploy_started)):
            for number, job in jobs:
                if found(job):
                    return state, number
        return "refused", run_id
    except (ReadError, KeyError, TypeError):
        # Without data, use the result that requires a production check.
        return "failed", run_id


def main():
    try:
        root = f"repos/{os.environ['REPOSITORY']}"
        event = read_event()
        actor = os.environ["ACTOR"]
        if sys.argv[1:] == ["--finish"]:
            result = os.environ["RELEASE_RESULT"]
            run_id = os.environ["GITHUB_RUN_ID"]
            commit, state, number = os.environ["GITHUB_SHA"], "outdated", int(run_id)
            # The checks always refuse an offer for another commit. The state of this commit says nothing about it.
            if result != "success" and approval(event).endswith(f"-{commit[:12]}"):
                state, number = production_state(root, commit, number, result == "skipped", api)
            url = f"https://github.com/{os.environ['REPOSITORY']}/actions/runs/{number}"
            if not finish(root, event, actor, result, url, api, write_comment, state):
                print("The comment changed. Read the run result and the current comment.")
            return 0 if result == "success" else 1

        release = check_live(root, event, api)
        allowed = authorized(actor, os.environ["TRIGGERING_ACTOR"])
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            output.write(f"release={release}\nallowed={str(allowed).lower()}\n")
    except Refusal as error:
        print(f"Approval refused. {error}", file=sys.stderr)
        return 1
    except (ReadError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"Cannot process the release comment. {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
