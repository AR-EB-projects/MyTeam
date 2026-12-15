import { execFileSync } from "node:child_process";

// Writes fresh synthetic data before the test run. The seed refuses any
// database that is not a disposable myteam_ci* database.
export default function globalSetup() {
  execFileSync(process.execPath, ["scripts/seed-synthetic.mjs"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
  });
}
