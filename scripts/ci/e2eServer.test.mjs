import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("Playwright server", () => {
  it("isolates the application from the parent environment and mocks push delivery", () => {
    const directory = mkdtempSync(join(tmpdir(), "myteam-e2e-attempts-"));
    const path = join(directory, "attempts");
    writeFileSync(path, "", { mode: 0o600 });
    try {
    const result = execFileSync(process.execPath, ["--import", "./e2e/server-setup.mjs", "-e", `
      const push = require("web-push");
      const https = require("node:https");
      const agent = Object.assign(new https.Agent(), {
        addRequest() { throw new Error("Reached the test agent"); },
      });
      require("node:assert/strict").throws(
        () => https.request({ hostname: "example.invalid", agent }),
        /blocked in tests/
      );
      push.sendNotification().then(response => console.log(JSON.stringify({
        inherited: ["DIRECT_URL", "CLOUDINARY_URL", "GOOGLE_SERVICE_ACCOUNT_EMAIL"]
          .some(key => process.env[key]),
        database: process.env.DATABASE_URL,
        appEnv: process.env.APP_ENV,
        synthetic: process.env.BREVO_API_KEY === "synthetic" && process.env.N8N_WEBHOOK_URL === "https://example.invalid/webhook",
        status: response.statusCode
      })));
    `], {
      encoding: "utf8",
      env: {
        APP_ENV: "production", E2E_PROVIDER_ATTEMPTS_FILE: path, BREVO_API_KEY: "inherited-test", N8N_WEBHOOK_URL: "inherited-test", DIRECT_URL: "synthetic",
        CLOUDINARY_URL: "synthetic", GOOGLE_SERVICE_ACCOUNT_EMAIL: "synthetic", DATABASE_URL: "local",
      },
    });
    expect(JSON.parse(result)).toEqual({ inherited: false, database: "local", appEnv: "ci", synthetic: true, status: 201 });
    expect(readFileSync(path, "utf8").trim().split("\n")).toEqual(["external-network", "web-push"]);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});
