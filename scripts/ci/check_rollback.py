"""Check who asked for a rollback and whether the request is still valid. Run inside the production lock."""
import os
import subprocess
import sys

from release_data import RELEASERS, ReadError, Refusal, api, guard_rollback, require


def check(root, env, get):
    require(env["WORKFLOW_REF"] == "refs/heads/master" and env["GITHUB_RUN_ATTEMPT"] == "1"
            and all(env[name].lower() in RELEASERS for name in ("ACTOR", "TRIGGERING_ACTOR")),
            "Only release owners can start a new rollback from master.")
    guard_rollback(root, int(env["GITHUB_RUN_ID"]), get)


if __name__ == "__main__":
    try:
        check(f"repos/{os.environ['REPOSITORY']}", os.environ, api)
    except (Refusal, ReadError, KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"Rollback refused. Production did not change. {error}")
