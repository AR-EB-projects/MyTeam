import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const workflowDir = new URL("../../.github/workflows/", import.meta.url);
const workflows = Object.fromEntries(readdirSync(workflowDir)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => [name, load(readFileSync(new URL(name, workflowDir), "utf8"))]));
const workflow = workflows["staging.yml"];
const ci = workflows["ci.yml"];
const release = workflows["release.yml"];
const offer = workflows["offer-release.yml"];
const approve = workflows["approve-release.yml"];
const secretExpression = /\$\{\{[^}]*\bsecrets\b/i;
const hasSecret = (value) => typeof value === "string" && (secretExpression.test(value) || value === "secrets");

function entries(value) {
  return value && typeof value === "object" ? Object.entries(value) : [];
}

function contains(value, predicate) {
  return predicate(value) || entries(value).some(([key, child]) => predicate(key, child) || contains(child, predicate));
}

describe("staging workflow security", () => {
  it("accepts manual runs and pushes to master", () => {
    expect(Object.keys(workflow.on)).toEqual(["push", "workflow_dispatch"]);
    expect(workflow.on.push.branches).toEqual(["master"]);
  });

  it("only exposes secrets in deploy", () => {
    const { jobs, ...topLevel } = workflow;
    const { deploy, ...otherJobs } = jobs;
    expect(contains({ topLevel, otherJobs }, hasSecret)).toBe(false);
    const { steps, ...deploySettings } = deploy;
    expect(contains(deploySettings, hasSecret)).toBe(false);
    const secretSteps = steps.filter((step) => contains(step, hasSecret));
    expect(secretSteps.map((step) => step.id)).toEqual(["send"]);
    expect(secretSteps[0].env.STAGING_SSH_KEY).toBe("${{ secrets.STAGING_SSH_KEY }}");
  });

  it("does not cache dependencies in build", () => {
    const steps = workflow.jobs.build.steps;
    expect(contains(steps, (value) => typeof value === "string" && (/^actions\/cache(?:[\/@]|$)/.test(value) || value === "cache"))).toBe(false);
    const setup = steps.find((step) => step.uses?.startsWith("actions/setup-node@"));
    expect(setup.with["package-manager-cache"]).toBe(false);
  });

  it("checks out the trusted workflow commit without stored credentials", () => {
    for (const job of ["resolve", "build", "deploy"]) {
      const checkouts = workflow.jobs[job].steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkouts).toHaveLength(1);
      expect(checkouts[0].with).toEqual({
        ref: "${{ github.workflow_sha }}",
        "persist-credentials": false,
      });
    }
  });

  it("makes the selected commit before running the build from the new checkout", () => {
    const resolve = workflow.jobs.resolve;
    expect(resolve.outputs).toEqual({
      commit: "${{ steps.select.outputs.commit }}",
      master_sha: "${{ steps.select.outputs.master_sha }}",
      head_sha: "${{ steps.select.outputs.head_sha }}",
      title: "${{ steps.select.outputs.title }}",
    });
    expect(resolve.steps.find((step) => step.id === "select").env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      REPOSITORY: "${{ github.repository }}",
      WORKFLOW_REF: "${{ github.ref }}",
      PR_NUMBER: "${{ inputs.pr || '' }}",
      ALLOW_DATABASE_CHANGES: "${{ inputs.allow_database_changes || false }}",
    });
    const build = workflow.jobs.build;
    expect(build.permissions).toEqual({ contents: "read" });
    const recreate = build.steps[1];
    expect(recreate.run).toBe("python3 scripts/ci/resolve_staging.py --build");
    expect(recreate.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      REPOSITORY: "${{ github.repository }}",
      MASTER_SHA: "${{ needs.resolve.outputs.master_sha }}",
      HEAD_SHA: "${{ needs.resolve.outputs.head_sha }}",
      EXPECTED_COMMIT: "${{ needs.resolve.outputs.commit }}",
    });
    const release = build.steps.find((step) => step.name === "Build release");
    expect(build.steps.indexOf(release)).toBeGreaterThan(build.steps.indexOf(recreate));
    expect(release["working-directory"]).toBe("${{ runner.temp }}/staging-source");
    expect(release.run).toContain('deploy/vps/build-release "$RUNNER_TEMP/release"');
    expect(build.steps.filter((step) => step.env?.GH_TOKEN)).toEqual([recreate]);
    expect(workflow.jobs.deploy.steps.find((step) => step.id === "send").env.EXPECTED_COMMIT)
      .toBe("${{ needs.resolve.outputs.commit }}");
  });

  it("uses the trusted sender release ID in the summary", () => {
    const summary = workflow.jobs.deploy.steps.find((step) => step.name === "Staging summary");
    expect(summary.env.RELEASE).toBe("${{ steps.send.outputs.release }}");
    expect(summary.run).toContain("Release to production");
  });
});


describe("CI on master", () => {
  it("runs all jobs on the merged commit and skips only PR-base checks", () => {
    expect(Object.keys(ci.on)).toContain("push");
    expect(ci.on.push?.["branches-ignore"]).toBeUndefined();
    expect(ci.on.push.branches).toEqual(["**"]);
    expect(Object.keys(ci.jobs)).toEqual(["basic", "build", "migrations", "db-tests", "e2e"]);
    for (const [name, job] of Object.entries(ci.jobs)) {
      if (name !== "basic") {
        expect(job.if).toBe("github.event_name == 'pull_request' || github.ref == 'refs/heads/master'");
      }
      const checkout = job.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout.with?.ref).toBeUndefined();
    }
    const migrations = ci.jobs.migrations.steps;
    for (const name of ["Create the base database", "Check for new schema drift", "Check new migrations for contract statements"]) {
      expect(migrations.find((step) => step.name === name).if).toContain("github.event_name == 'pull_request'");
    }
    expect(migrations.find((step) => step.name === "Apply all migrations to an empty database").if).toBeUndefined();
    expect(ci.concurrency.group).toContain("github.sha");
    expect(ci.concurrency["cancel-in-progress"]).toBe("${{ github.ref != 'refs/heads/master' }}");
    expect(contains(ci, hasSecret)).toBe(false);
  });
});

describe("production release workflow", () => {
  it("keeps the manual workflow and permits an explicit reusable call", () => {
    expect(workflows["deploy.yml"]).toBeUndefined();
    expect(release.name).toBe("Release to production");
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch", "workflow_call"]);
    expect(release.on.workflow_call.inputs.release).toMatchObject({ required: true, type: "string" });
    expect(Object.keys(release.on.workflow_call.secrets).sort()).toEqual(
      ["STAGING_SSH_KEY", "VPS_HOST", "VPS_PORT", "VPS_SSH_KEY", "VPS_USER"]);
    expect(Object.values(release.on.workflow_call.secrets).every((secret) => secret.required === true)).toBe(true);
    expect(release.on.workflow_dispatch.inputs.release).toMatchObject({ required: true, type: "string" });
    expect(release.concurrency).toBeUndefined();
    expect(release.jobs.deploy.concurrency).toEqual({ group: "myteam-prod-deploy", "cancel-in-progress": false, queue: "max" });
    expect(approve.concurrency).toBeUndefined();
    expect(approve.jobs.release.concurrency).toBeUndefined();
    expect(release.permissions).toEqual({});
    expect(release.jobs.deploy.needs).toBe("verify");
  });

  it("only provides the staging key to verification and the VPS secrets to the release path", () => {
    const { jobs, ...topLevel } = release;
    const { verify, deploy, ...otherJobs } = jobs;
    expect(contains({ ...topLevel, on: undefined, otherJobs }, hasSecret)).toBe(false);
    const { steps: verifySteps, ...verifySettings } = verify;
    expect(contains(verifySettings, hasSecret)).toBe(false);
    const verification = verifySteps.filter((step) => contains(step, hasSecret));
    expect(verification.map((step) => step.id)).toEqual(["verify"]);
    expect(Object.values(verification[0].env).filter(hasSecret)).toEqual(["${{ secrets.STAGING_SSH_KEY }}"]);
    expect(verification[0].env.ACTOR).toBe("${{ github.actor }}");
    expect(verification[0].env.TRIGGERING_ACTOR).toBe("${{ github.triggering_actor }}");
    const { steps, ...deploySettings } = deploy;
    expect(contains(deploySettings, hasSecret)).toBe(false);
    expect(steps.filter((step) => contains(step, hasSecret)).map((step) => step.name)).toEqual([
      "Verify again inside the deploy lock", "Start SSH agent", "Deploy on VPS",
    ]);
    const recheck = steps.find((step) => step.name === "Verify again inside the deploy lock");
    expect(recheck.run).toBe("python3 scripts/ci/verify_release.py --deploy");
    expect(Object.values(recheck.env).filter(hasSecret)).toEqual(["${{ secrets.STAGING_SSH_KEY }}"]);
    expect(steps.indexOf(recheck)).toBeLessThan(steps.findIndex((step) => step.name === "Start SSH agent"));
    expect(steps[0].env.VERIFIED_ATTEMPT).toBe("${{ needs.verify.outputs.attempt }}");
    expect(steps[0].run).toContain("GITHUB_RUN_ATTEMPT");
    expect(steps.find((step) => step.name === "Start SSH agent").with["ssh-private-key"])
      .toBe("${{ secrets.VPS_SSH_KEY }}");
    const deployStep = steps.find((step) => step.name === "Deploy on VPS");
    expect(deployStep.env).toEqual({
      VPS_PORT: "${{ secrets.VPS_PORT }}", VPS_USER: "${{ secrets.VPS_USER }}", VPS_HOST: "${{ secrets.VPS_HOST }}",
      EXPECTED_COMMIT: "${{ needs.verify.outputs.commit }}",
    });
    expect(deployStep.run).toContain("HostKeyAlias=staging.myteam7.com");
    for (const [name, otherWorkflow] of Object.entries(workflows)) {
      if (name === "approve-release.yml") {
        expect(contains(otherWorkflow.jobs.check, hasSecret)).toBe(false);
        expect(contains(otherWorkflow.jobs.result, hasSecret)).toBe(false);
      } else if (name !== "release.yml") {
        expect(contains(otherWorkflow, (value) => typeof value === "string" && /\$\{\{[^}]*\bsecrets\b[^}]*VPS_/i.test(value))).toBe(false);
      }
    }
  });

  it("uses only trusted checkouts, pinned actions and no dependency cache", () => {
    for (const job of Object.values(release.jobs)) {
      expect(job["runs-on"]).toBe("ubuntu-24.04");
      expect(job.steps.find((step) => step.uses?.startsWith("actions/checkout@")).with).toEqual({
        ref: "${{ github.workflow_sha }}", "persist-credentials": false,
      });
      expect(contains(job.steps, (value) => typeof value === "string" && (/^actions\/cache(?:[\/@]|$)/.test(value) || value === "cache"))).toBe(false);
    }
    for (const current of Object.values(workflows)) {
      for (const job of Object.values(current.jobs)) {
        for (const step of job.steps ?? []) {
          if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
        }
      }
    }
  });

  it("only offers releases from trusted master CI and staging completions", () => {
    expect(offer.on).toEqual({ workflow_run: { workflows: ["CI", "Show on staging"], types: ["completed"], branches: ["master"] } });
    expect(offer.permissions).toEqual({});
    expect(offer.jobs.check.if).toContain("head_repository.full_name == github.repository");
    expect(offer.jobs.check.if).toContain("head_branch == 'master'");
    expect(offer.jobs.check.if).toContain("event == 'push'");
    expect(offer.jobs.check.if).toContain("event == 'workflow_dispatch'");
    expect(offer.concurrency.group).toContain(offer.jobs.check.if);
    expect(offer.concurrency["cancel-in-progress"]).toBe(false);
    expect(offer.jobs.check.permissions).toEqual({ contents: "read", actions: "read" });
    expect(offer.jobs.post.permissions).toEqual({ contents: "read", actions: "read", "pull-requests": "write" });
    expect(offer.jobs.post.needs).toBe("check");
    expect(offer.jobs.post.if).toBe("needs.check.outputs.release != ''");
    expect(contains(offer.jobs.post, hasSecret)).toBe(false);
    expect(offer.jobs.check.steps.filter((step) => contains(step, hasSecret)).map((step) => step.id)).toEqual(["check"]);
  });

  it("checks a bot comment edit before it can call the release", () => {
    expect(approve.on).toEqual({ issue_comment: { types: ["edited"] } });
    expect(approve.permissions).toEqual({});
    const { check, release: call, result } = approve.jobs;
    expect(check.if).toContain("github.event.issue.pull_request");
    expect(check.if).toContain("github.event.comment.user.login == 'github-actions[bot]'");
    expect(check.if).toContain("<!-- myteam-production-release:");
    expect(check.if).toContain("- [x] Release to production");
    expect(check.if).toContain("github.run_attempt == 1");
    expect(check.permissions).toEqual({ contents: "read", "pull-requests": "read" });
    expect(call.needs).toBe("check");
    expect(call.if).toBe("needs.check.outputs.allowed == 'true' && github.run_attempt == 1");
    expect(call.uses).toBe("./.github/workflows/release.yml");
    expect(call.with.release).toBe("${{ needs.check.outputs.release }}");
    expect(call.permissions).toEqual({ contents: "read", actions: "read", "pull-requests": "read" });
    expect(Object.keys(call.secrets).sort()).toEqual(Object.keys(release.on.workflow_call.secrets).sort());
    for (const [name, value] of Object.entries(call.secrets)) {
      expect(value).toBe("${{ secrets." + name + " }}");
    }
    expect(result.needs).toEqual(["check", "release"]);
    expect(result.if).toContain("always()");
    expect(result.if).toContain("github.run_attempt == 1");
    expect(result.permissions).toEqual({ contents: "read", actions: "read", "pull-requests": "write" });
    for (const job of [check, result, ...Object.values(offer.jobs)]) {
      expect(job["runs-on"]).toBe("ubuntu-24.04");
      expect(job.steps.find((step) => step.uses?.startsWith("actions/checkout@")).with).toEqual({
        ref: "${{ github.workflow_sha }}", "persist-credentials": false,
      });
      expect(contains(job.steps, (value) => typeof value === "string" && value.includes("github.event.comment"))).toBe(false);
      expect(contains(job.steps, (value) => typeof value === "string" && value.includes("github.event.workflow_run"))).toBe(false);
    }
  });

  // Run the real server script on temporary repositories. The fake deploy script reads all of stdin.
  it.each([
    ["the deployed commit is correct", "git fetch -q origin master && git reset -q --hard origin/master", 0, /^$/],
    ["the deployed commit is wrong", "true", 1, /Production HEAD does not match/],
    ["the deploy script fails", "false", 1, /deploy script failed/],
  ])("checks the server commit when %s", (_name, deployCommand, exitCode, message) => {
    const root = mkdtempSync(join(tmpdir(), "myteam-release-"));
    try {
      const git = (cwd, ...args) => execFileSync("git", [
        "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args,
      ], { cwd, encoding: "utf8" }).trim();
      git(root, "init", "-q", "-b", "master", "origin");
      const origin = join(root, "origin");
      git(origin, "commit", "-q", "--allow-empty", "-m", "old");
      git(root, "clone", "-q", "origin", "server");
      git(origin, "commit", "-q", "--allow-empty", "-m", "new");
      const script = join(root, "deploy.sh");
      writeFileSync(script, `#!/bin/bash\ncat > /dev/null\n${deployCommand}\n`, { mode: 0o700 });
      const { run } = release.jobs.deploy.steps.find((step) => step.name === "Deploy on VPS");
      const remote = run.match(/<<'REMOTE'\n([\s\S]*?)\nREMOTE(?:\n|$)/)[1]
        .replace("/var/www/MyTeam", join(root, "server")).replace("/root/deploy-my-team.sh", script);
      const result = spawnSync("bash", ["-s", "--", git(origin, "rev-parse", "HEAD")], {
        input: `${remote}\n`, encoding: "utf8",
      });
      expect(result.stderr).toMatch(message);
      expect(result.status).toBe(exitCode);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("passes expression values through the environment in all workflows", () => {
    expect(contains(workflows, (key, value) => key === "run" && /\$\{\{/.test(value))).toBe(false);
  });
});
