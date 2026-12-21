import { readFileSync, rmSync, rmdirSync } from "node:fs";
import { dirname, basename, resolve } from "node:path";
import { tmpdir } from "node:os";

export default function globalTeardown() {
  const path = process.env.E2E_PROVIDER_ATTEMPTS_FILE;
  if (!path) throw new Error("Missing provider attempt evidence.");
  const directory = dirname(resolve(path));
  if (dirname(directory) !== resolve(tmpdir()) || !basename(directory).startsWith("myteam-e2e-attempts-") || basename(path) !== "attempts") {
    throw new Error("Invalid provider attempt evidence path.");
  }
  try {
    const attempts = readFileSync(path, "utf8").split("\n").filter(Boolean);
    if (attempts.length) throw new Error(`Unexpected provider attempts: ${attempts.length}.`);
    console.info("Provider attempts: 0.");
  } finally {
    rmSync(path, { force: true });
    rmdirSync(directory);
  }
}
