import { afterEach, describe, expect, it, vi } from "vitest";
import { seedTargetProblem } from "./seed-synthetic.mjs";

afterEach(() => vi.unstubAllEnvs());

describe("synthetic seed target", () => {
  it("accepts only local myteam_ci databases", () => {
    expect(seedTargetProblem("postgresql://ci:ci@127.0.0.1:5432/myteam_ci_e2e?sslmode=disable", undefined)).toBeNull();
    expect(seedTargetProblem("postgresql://ci:ci@127.0.0.1:5432/delivery1", undefined)).toMatch(/myteam_ci/);
    expect(seedTargetProblem("postgresql://ci:ci@db.example.com:5432/myteam_ci", undefined)).toMatch(/local test database/);
  });

  it("refuses production databases, also with APP_ENV=staging", () => {
    expect(seedTargetProblem("postgresql://u:p@127.0.0.1:5432/myteam_db", undefined)).toMatch(/production/);
    expect(seedTargetProblem("postgresql://u:p@127.0.0.1:5432/myteam_db", "staging")).toMatch(/production/);
  });

  it("accepts the staging database only with APP_ENV=staging", () => {
    vi.stubEnv("CI", undefined);
    expect(seedTargetProblem("postgresql://s:p@127.0.0.1:5432/myteam_staging", "staging")).toBeNull();
    expect(seedTargetProblem("postgresql://s:p@127.0.0.1:5432/myteam_staging", undefined)).not.toBeNull();
  });

  it("refuses a missing or invalid URL", () => {
    expect(seedTargetProblem(undefined, undefined)).not.toBeNull();
    expect(seedTargetProblem("not a url", undefined)).toMatch(/not valid/);
  });
});

it("refuses staging in CI even with APP_ENV=staging", () => {
  vi.stubEnv("CI", "true");
  expect(seedTargetProblem("postgresql://ci@localhost/myteam_staging", "staging")).not.toBeNull();
});

it("refuses remote staging and destination overrides", () => {
  vi.stubEnv("CI", undefined);
  expect(seedTargetProblem("postgresql://ci@db.example.invalid/myteam_staging", "staging")).not.toBeNull();
  expect(seedTargetProblem("postgresql://ci@localhost/myteam_staging?host=other", "staging")).not.toBeNull();
});
