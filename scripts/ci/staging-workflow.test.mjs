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

  it("does not put input or event expressions in run scripts", () => {
    expect(contains(workflow, (key, value) => key === "run" && /\$\{\{[^}]*(?:\binputs\b|\bgithub\s*\.\s*event)/i.test(value))).toBe(false);
  });
});
