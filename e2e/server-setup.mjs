// Playwright merges webServer.env into the parent environment. Keep only the
// server settings supplied by playwright.config.ts before Next.js starts.
import "../scripts/ci/testNetwork.mts";
import { syncBuiltinESMExports } from "node:module";
import webpush from "web-push";

// Next.js can bundle its own copy of web-push. Block external HTTP requests
// from bundled clients as well as mocking the installed package.
syncBuiltinESMExports();
const allowed = new Set([
  "NODE_ENV", "NEXT_TELEMETRY_DISABLED", "DATABASE_URL", "APP_BASE_URL",
  "ADMIN_SESSION_SECRET", "CRON_SECRET", "IRISPAY_ENABLED",
  "VAPID_SUBJECT", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "PATH", "HOME",
]);
for (const key of Object.keys(process.env)) {
  if (!allowed.has(key)) delete process.env[key];
}

webpush.sendNotification = async function mockPushDelivery() {
  return { statusCode: 201, body: "", headers: {} };
};
