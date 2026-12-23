import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const rollback = workflows["rollback-production.yml"];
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

  it("checks setting markers in the same build and preserves the fixed build settings", () => {
    const build = ci.jobs.build;
    expect(build.env.DATABASE_URL).toBe("postgresql://build:build@127.0.0.1:1/build?sslmode=disable");
    expect(build.env.NEXT_PUBLIC_SITE_URL).toBe("https://myteam7.com");
    expect(build.steps.find((step) => step.name === "Build and check runtime settings").run)
      .toBe("node scripts/ci/build-settings.mjs");
    expect(build.steps.filter((step) => step.run?.includes("npm run build"))).toHaveLength(0);
  });

  it.each([false, true])("detects a leaked build marker: %s", (leak) => {
    const root = mkdtempSync(join(tmpdir(), "myteam-build-settings-"));
    try {
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src", "fixture.ts"), `process.env.NEW_SETTING; process.env.DATABASE_URL;
process.env["BRACKET_SETTING"]; const { PICKED_SETTING, OTHER: renamed } = process.env;`);
      mkdirSync(join(root, "src", "lib"));
      writeFileSync(join(root, "src", "lib", "irispay.ts"), 'const read = (name) => process.env[name]; read("HELPER_SETTING");');
      writeFileSync(join(root, "npm"), `#!/bin/bash
set -eu
[[ $* == 'run build' && $DATABASE_URL == fixed && $NEW_SETTING == myteam-build-setting-marker-NEW_SETTING ]]
[[ $HELPER_SETTING == *-HELPER_SETTING && $BRACKET_SETTING == *-BRACKET_SETTING && $PICKED_SETTING == *-PICKED_SETTING ]]
[[ $APP_ENV == phase2b-normal-build-marker-073 && $VAPID_PRIVATE_KEY == myteam-build-setting-marker-VAPID_PRIVATE_KEY ]]
mkdir .next
printf '%s' '${leak ? "myteam-build-setting-marker-NEW_SETTING" : "no marker"}' > .next/file.bin
`, { mode: 0o700 });
      const script = new URL("./build-settings.mjs", import.meta.url);
      const result = spawnSync(process.execPath, [script.pathname], { cwd: root,
        env: { ...process.env, PATH: `${root}:${process.env.PATH}`, DATABASE_URL: "fixed" }, encoding: "utf8" });
      expect(result.status).toBe(leak ? 1 : 0);
      if (leak) expect(result.stderr).toContain("Build setting marker found");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

it.each([
  ["fixture.ts", "process.env[name];"], ["fixture.ts", 'process.env["NEW_" + "SETTING"];'],
  ["fixture.ts", "process.env[`NEW_${name}`];"], ["instrumentation.ts", "process.env[a]; process.env[b];"],
])("refuses an unreviewed computed setting name in %s: %s", (name, source) => {
  const root = mkdtempSync(join(tmpdir(), "myteam-build-settings-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", name), source);
    const script = new URL("./build-settings.mjs", import.meta.url);
    const result = spawnSync(process.execPath, [script.pathname], { cwd: root, encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("computed name");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("production release workflow", () => {
  it("keeps the manual workflow and permits an explicit reusable call", () => {
    expect(workflows["deploy.yml"]).toBeUndefined();
    expect(release.name).toBe("Release to production");
    expect(Object.keys(release.on)).toEqual(["workflow_dispatch", "workflow_call"]);
    expect(release.on.workflow_call.inputs.release).toMatchObject({ required: true, type: "string" });
    expect(Object.keys(release.on.workflow_call.secrets).sort()).toEqual(
      ["PRODUCTION_SSH_KEY", "STAGING_SSH_KEY"]);
    expect(Object.values(release.on.workflow_call.secrets).every((secret) => secret.required === true)).toBe(true);
    expect(release.on.workflow_dispatch.inputs.release).toMatchObject({ required: true, type: "string" });
    expect(release.concurrency).toBeUndefined();
    expect(release.jobs.deploy.concurrency).toEqual({ group: "myteam-prod-deploy", "cancel-in-progress": false, queue: "max" });
    expect(approve.concurrency).toBeUndefined();
    expect(approve.jobs.release.concurrency).toBeUndefined();
    expect(release.permissions).toEqual({});
    expect(release.jobs.deploy.needs).toBe("verify");
  });

  it("only provides the staging key to verification and the production key to the release path", () => {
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
      "Verify again inside the deploy lock", "Deploy on VPS",
    ]);
    const recheck = steps.find((step) => step.name === "Verify again inside the deploy lock");
    expect(recheck.run).toBe("python3 scripts/ci/verify_release.py --deploy");
    expect(Object.values(recheck.env).filter(hasSecret)).toEqual(["${{ secrets.STAGING_SSH_KEY }}"]);
    expect(steps.indexOf(recheck)).toBeLessThan(steps.findIndex((step) => step.name === "Deploy on VPS"));
    expect(steps[0].env.VERIFIED_ATTEMPT).toBe("${{ needs.verify.outputs.attempt }}");
    expect(steps[0].run).toContain("GITHUB_RUN_ATTEMPT");
    const deployStep = steps.find((step) => step.name === "Deploy on VPS");
    expect(deployStep.env).toEqual({
      PRODUCTION_SSH_KEY: "${{ secrets.PRODUCTION_SSH_KEY }}",
      RELEASE: "${{ needs.verify.outputs.release }}",
    });
    expect(deployStep.run).toBe('deploy/vps/send-production deploy "$RELEASE"');
    for (const otherWorkflow of Object.values(workflows)) {
      expect(contains(otherWorkflow, (value) => typeof value === "string" && /VPS_/.test(value))).toBe(false);
    }
    expect(contains(approve.jobs.check, hasSecret)).toBe(false);
    expect(contains(approve.jobs.result, hasSecret)).toBe(false);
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

  it("queues the manual rollback with production releases and validates both owners before using the key", () => {
    expect(rollback.name).toBe("Roll back production");
    expect(rollback.on).toEqual({ workflow_dispatch: null });
    expect(rollback.permissions).toEqual({});
    const job = rollback.jobs.rollback;
    expect(job.concurrency).toEqual(release.jobs.deploy.concurrency);
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.steps.find((step) => step.uses).with).toEqual({
      ref: "${{ github.workflow_sha }}", "persist-credentials": false,
    });
    const auth = job.steps.find((step) => step.name === "Check rollback authorization");
    const send = job.steps.find((step) => step.name === "Roll back on VPS");
    expect(job.steps.indexOf(auth)).toBeLessThan(job.steps.indexOf(send));
    expect(job.steps.filter((step) => contains(step, hasSecret))).toEqual([send]);
    expect(send.env).toEqual({ PRODUCTION_SSH_KEY: "${{ secrets.PRODUCTION_SSH_KEY }}" });
    expect(send.run).toBe("deploy/vps/send-production rollback");
    for (const [ref, actor, triggering, attempt, status] of [
      ["refs/heads/master", "AtanasRaev", "emilbankov", "1", 0],
      ["refs/heads/feature", "AtanasRaev", "emilbankov", "1", 1],
      ["refs/heads/master", "other", "emilbankov", "1", 1],
      ["refs/heads/master", "AtanasRaev", "other", "1", 1],
      ["refs/heads/master", "AtanasRaev", "emilbankov", "2", 1],
    ]) {
      expect(spawnSync("bash", ["-c", auth.run], { env: {
        ...process.env, PYTHONDONTWRITEBYTECODE: "1", WORKFLOW_REF: ref, ACTOR: actor,
        TRIGGERING_ACTOR: triggering, GITHUB_RUN_ATTEMPT: attempt,
      } }).status).toBe(status);
    }
  });

  it.each([["deploy", true], ["deploy", false], ["rollback", true], ["rollback", false], ["rollback", true, "down"]])
    ("checks production after %s with matching status %s %s", (operation, matches, before = "up") => {
      const root = mkdtempSync(join(tmpdir(), "myteam-production-"));
      try {
        const a = "20260101-0000-aaaaaaaaaaaa";
        const b = "20260101-0001-bbbbbbbbbbbb";
        const hostFile = join(root, "hosts");
        writeFileSync(hostFile, "localhost ssh-ed25519 synthetic-host-key\n");
        const ssh = join(root, "ssh");
        writeFileSync(ssh, `#!/bin/bash
set -eu
[[ " $* " == *" -l deploy-production "* ]]
[[ -z \${PRODUCTION_SSH_KEY:-} ]]
case "\${@: -1}" in
  status)
    if [[ -f $STATE ]]; then
      printf 'Production current: %s; previous: %s.\n' '${matches ? b : a}' '${operation === "rollback" ? "none" : a}'
    else
      printf 'Production current: %s; previous: %s.\n' '${a}' '${b}'
    fi
    live=yes
    [[ -f $STATE || ${before} == up ]] || live=no
    printf 'Pending operation: no.\nCut over: yes.\nLive runs current: %s.\n' "$live";;
  rollback) touch "$STATE"; echo 'Production rolled back: ${b}.';;
  'deploy ${b}') touch "$STATE";;
  *) exit 1;;
esac
`, { mode: 0o700 });
        const result = spawnSync("deploy/vps/send-production", operation === "deploy" ? [operation, b] : [operation], {
          env: { ...process.env, PATH: `${root}:${process.env.PATH}`, STAGING_SSH_HOST: "localhost",
            STAGING_KNOWN_HOSTS: hostFile, PRODUCTION_SSH_KEY: "synthetic-key", STATE: join(root, "state") },
          encoding: "utf8",
        });
        expect(result.status).toBe(matches ? 0 : 1);
        expect(result.stdout + result.stderr).not.toContain("synthetic-key");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

  it("passes expression values through the environment in all workflows", () => {
    expect(contains(workflows, (key, value) => key === "run" && /\$\{\{/.test(value))).toBe(false);
  });
});
