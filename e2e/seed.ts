import { execFileSync } from "node:child_process";

/** Writes fresh synthetic data. Tests that change data call it first, so their order does not matter. */
export function reseed() {
  execFileSync(process.execPath, ["scripts/seed-synthetic.mjs"], {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL },
  });
}
