import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const preload = fileURLToPath(new URL("./irisReportMock.mjs", import.meta.url));
const script = fileURLToPath(new URL("../report-iris-reconciliation.mjs", import.meta.url));
const settings = { IRISPAY_BASE_URL: "https://dev.paybyclick.irispay.bg", IRISPAY_MERCHANT_KEY: "synthetic" };

function run(env) {
  const cwd = mkdtempSync(join(tmpdir(), "myteam-cli-"));
  try {
    const result = spawnSync(process.execPath, ["--import", preload, script], { cwd, env, encoding: "utf8", timeout: 10000 });
    const counts = JSON.parse(result.stderr.match(/COUNTS (\{.*\})/)?.[1] ?? "{}");
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, counts };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("isolated IRISPay reconciliation CLI", () => {
  it.each([{}, { APP_ENV: "ci", ...settings }])("refuses a disabled runtime", env => {
    const result = run(env);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("IRISPay is disabled. INTEGRATION_DISABLED");
    expect(result.stdout).toBe("");
    expect(result.counts).toEqual({ clients: 0, queries: 0, requests: 0, normal: 0, repayable: 0 });
  });
  it("uses both mocked status endpoints in production", () => {
    const result = run({ ...settings, APP_ENV: "production" });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).summary.checkedLinks).toBe(2);
    expect(result.counts).toEqual({ clients: 1, queries: 2, requests: 2, normal: 1, repayable: 1 });
  });
  it("stops the report if delivery becomes disabled between requests", () => {
    const result = run({ ...settings, APP_ENV: "production", MOCK_DENY_AFTER_FIRST: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("IRISPay is disabled. INTEGRATION_DISABLED");
    expect(result.stdout).toBe("");
    expect(result.counts).toEqual({ clients: 1, queries: 1, requests: 1, normal: 1, repayable: 0 });
  });
});
