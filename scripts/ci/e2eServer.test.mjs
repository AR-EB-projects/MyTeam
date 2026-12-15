import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("Playwright server", () => {
  it("isolates the application from the parent environment and mocks push delivery", () => {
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
        inherited: ["BREVO_API_KEY", "N8N_WEBHOOK_URL", "DIRECT_URL", "CLOUDINARY_URL", "GOOGLE_SERVICE_ACCOUNT_EMAIL"]
          .some(key => process.env[key]),
        database: process.env.DATABASE_URL,
        status: response.statusCode
      })));
    `], {
      encoding: "utf8",
      env: {
        BREVO_API_KEY: "synthetic", N8N_WEBHOOK_URL: "synthetic", DIRECT_URL: "synthetic",
        CLOUDINARY_URL: "synthetic", GOOGLE_SERVICE_ACCOUNT_EMAIL: "synthetic", DATABASE_URL: "local",
      },
    });
    expect(JSON.parse(result)).toEqual({ inherited: false, database: "local", status: 201 });
  });
});
