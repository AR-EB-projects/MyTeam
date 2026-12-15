import { execFileSync } from "node:child_process";

/** Writes fresh synthetic data. Tests that change data call it first, so their order does not matter. */
export function reseed(stdio: "inherit" | "pipe" = "pipe") {
  execFileSync(process.execPath, ["scripts/seed-synthetic.mjs"], {
    stdio,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.E2E_DATABASE_URL,
      E2E_ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD,
      E2E_COACH_PASSWORD: process.env.E2E_COACH_PASSWORD,
      CI: process.env.CI,
    },
  });
}
