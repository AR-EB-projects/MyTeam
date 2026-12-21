import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import webpush from "web-push";
import { disposableTestDatabaseProblem } from "./scripts/ci/testDatabaseGuard.mjs";
import { E2E_BASE_URL, E2E_PORT, SYNTHETIC_PROVIDERS } from "./e2e/fixtures.mjs";

// End-to-end tests run the production build (`next start`) against a disposable
// database with synthetic data (scripts/seed-synthetic.mjs). Run them in a clean
// checkout: `next start` loads `.env`, and the tests must never get real credentials.
const databaseUrl = process.env.E2E_DATABASE_URL;
const databaseProblem = disposableTestDatabaseProblem(databaseUrl);
if (databaseProblem) throw new Error(`Set E2E_DATABASE_URL to a disposable local database. ${databaseProblem}`);
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  if (existsSync(file)) throw new Error(`Remove ${file} or use a clean checkout: the E2E server must not load real credentials.`);
}

// Each test run gets an independent attempt file with safe aggregate events only.
if (!process.env.E2E_PROVIDER_ATTEMPTS_FILE) {
  const directory = mkdtempSync(join(tmpdir(), "myteam-e2e-attempts-"));
  process.env.E2E_PROVIDER_ATTEMPTS_FILE = join(directory, "attempts");
  writeFileSync(process.env.E2E_PROVIDER_ATTEMPTS_FILE, "", { mode: 0o600 });
}

// Synthetic configuration for the server. No external service is configured.
const vapid = webpush.generateVAPIDKeys();
const serverEnv = {
  NODE_ENV: "production",
  APP_ENV: "ci",
  E2E_PROVIDER_ATTEMPTS_FILE: process.env.E2E_PROVIDER_ATTEMPTS_FILE,
  ...SYNTHETIC_PROVIDERS,
  NEXT_TELEMETRY_DISABLED: "1",
  DATABASE_URL: databaseUrl!,
  APP_BASE_URL: E2E_BASE_URL,
  ADMIN_SESSION_SECRET: "e2e-session-secret-not-used-elsewhere-0123456789",
  CRON_SECRET: "e2e-cron-secret",
  IRISPAY_ENABLED: "false",
  VAPID_SUBJECT: "mailto:e2e@example.invalid",
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
};

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 30_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: E2E_BASE_URL,
    serviceWorkers: "block",
    locale: "bg-BG",
    timezoneId: "Europe/Sofia",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "phone-375", use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true } },
    { name: "desktop-1440", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: `node --import ./e2e/server-setup.mjs node_modules/next/dist/bin/next start -H 127.0.0.1 -p ${E2E_PORT}`,
    url: `${E2E_BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: serverEnv,
  },
});
