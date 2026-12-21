// Playwright merges webServer.env into the parent environment. Keep only the
// server settings supplied by playwright.config.ts before Next.js starts.
import { observeTestNetworkAttempts } from "../scripts/ci/testNetwork.mts";
import { appendFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import webpush from "web-push";
import { SYNTHETIC_PROVIDERS } from "./fixtures.mjs";

// Next.js can bundle its own copy of web-push. Block external HTTP requests
// from bundled clients as well as mocking the installed package.
syncBuiltinESMExports();
const allowed = new Set([
  "NODE_ENV", "APP_ENV", "NEXT_TELEMETRY_DISABLED", "DATABASE_URL", "APP_BASE_URL",
  "E2E_PROVIDER_ATTEMPTS_FILE",
  "ADMIN_SESSION_SECRET", "CRON_SECRET", "IRISPAY_ENABLED",
  "VAPID_SUBJECT", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "PATH", "HOME",
]);
for (const key of Object.keys(process.env)) {
  if (!allowed.has(key)) delete process.env[key];
}

Object.assign(process.env, SYNTHETIC_PROVIDERS, { APP_ENV: "ci" });

function recordAttempt(operation) {
  const path = process.env.E2E_PROVIDER_ATTEMPTS_FILE;
  if (path) appendFileSync(path, operation + "\n");
}

observeTestNetworkAttempts(() => recordAttempt("external-network"));
webpush.sendNotification = async function mockPushDelivery() {
  recordAttempt("web-push");
  return { statusCode: 201, body: "", headers: {} };
};
