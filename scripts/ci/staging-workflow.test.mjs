import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const workflow = load(readFileSync(new URL("../../.github/workflows/staging.yml", import.meta.url), "utf8"));
const secretExpression = /\$\{\{[^}]*\bsecrets\b/i;
const hasSecret = (value) => typeof value === "string" && (secretExpression.test(value) || value === "secrets");

function entries(value) {
  return value && typeof value === "object" ? Object.entries(value) : [];
}

function contains(value, predicate) {
  return predicate(value) || entries(value).some(([key, child]) => predicate(key, child) || contains(child, predicate));
}

describe("staging workflow security", () => {
  it("only accepts workflow_dispatch", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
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
      PR_NUMBER: "${{ inputs.pr }}",
      ALLOW_DATABASE_CHANGES: "${{ inputs.allow_database_changes }}",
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

  it("passes expression values through the environment instead of run scripts", () => {
    expect(contains(workflow, (key, value) => key === "run" && /\$\{\{/.test(value))).toBe(false);
  });
});
