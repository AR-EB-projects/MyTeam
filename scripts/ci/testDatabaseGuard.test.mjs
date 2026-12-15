import { afterEach, describe, expect, it, vi } from "vitest";
import { assertDisposableTestDatabase, disposableTestDatabaseProblem } from "./testDatabaseGuard.mjs";

afterEach(() => vi.unstubAllEnvs());

describe("disposable test database guard", () => {
  it("accepts the local CI and legacy local test databases", () => {
    expect(disposableTestDatabaseProblem("postgresql://ci:ci@127.0.0.1:5432/myteam_ci?sslmode=disable")).toBeNull();
    expect(disposableTestDatabaseProblem("postgresql://ci:ci@localhost/myteam_ci_base")).toBeNull();
    expect(disposableTestDatabaseProblem("postgres://u:p@127.0.0.1/delivery1")).toBeNull();
  });

  it("refuses production database names on any host", () => {
    expect(disposableTestDatabaseProblem("postgresql://u:p@127.0.0.1/myteam_db")).toMatch(/production/);
    expect(disposableTestDatabaseProblem("postgresql://u:p@127.0.0.1/checkin_db")).toMatch(/production/);
    expect(() => assertDisposableTestDatabase("postgresql://u:p@localhost/myteam_db")).toThrow(/Refusing/);
  });

  it("refuses other local databases and remote hosts", () => {
    expect(disposableTestDatabaseProblem("postgresql://u:p@127.0.0.1/postgres")).toMatch(/myteam_ci/);
    expect(disposableTestDatabaseProblem("postgresql://u:p@db.example.com/myteam_ci")).toMatch(/local test database/);
    expect(disposableTestDatabaseProblem("postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/neondb")).toMatch(/local test database/);
  });

  it("accepts the Neon development database only when the test allows it", () => {
    vi.stubEnv("CI", undefined);
    const neon = "postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require";
    expect(disposableTestDatabaseProblem(neon, { allowNeonDevelopment: true })).toBeNull();
    expect(disposableTestDatabaseProblem(neon.replace("/neondb", "/other"), { allowNeonDevelopment: true })).toMatch(/Neon development/);
  });

  it("refuses missing and invalid URLs", () => {
    expect(disposableTestDatabaseProblem(undefined)).toMatch(/No database URL/);
    expect(disposableTestDatabaseProblem("not a url")).toMatch(/not valid/);
    expect(disposableTestDatabaseProblem("mysql://u:p@127.0.0.1/myteam_ci")).toMatch(/not a PostgreSQL/);
  });
});

it("refuses Neon in CI even for tests that allow development databases", () => {
  vi.stubEnv("CI", "true");
  expect(disposableTestDatabaseProblem("postgresql://ci@dev.neon.tech/neondb", { allowNeonDevelopment: true })).not.toBeNull();
});

it.each(["host", "hostaddr", "dbname", "service"])("refuses a second database destination via %s", (key) => {
  expect(disposableTestDatabaseProblem(`postgresql://ci@localhost/myteam_ci?${key}=other`)).not.toBeNull();
});
