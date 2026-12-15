#!/usr/bin/env node
// Fails when a pull request adds a difference between prisma/schema.prisma and
// the database that the migrations build. The base branch already has known
// differences (for example foreign key details and a backup table). They are
// compared and ignored, so only new drift fails.
//
// Usage:
//   HEAD_DATABASE_URL=postgresql://...myteam_ci \
//   BASE_DATABASE_URL=postgresql://...myteam_ci_base \
//   node scripts/ci/check-migration-drift.mjs <base-git-ref>
// HEAD_DATABASE_URL must already have the migrations of HEAD applied.
// BASE_DATABASE_URL must be an empty database. Both must be disposable.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertDisposableTestDatabase } from "./testDatabaseGuard.mjs";

/** Splits `prisma migrate diff --script` output into normalized statements. */
export function driftStatements(script) {
  return script
    .split(/\n\s*\n/)
    .map((block) => block.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
    .filter((block) => block && !/^This is an empty migration\.?$/i.test(block));
}

/** Returns the statements that are in the head drift but not in the base drift. */
export function newDrift(baseScript, headScript) {
  const base = new Set(driftStatements(baseScript));
  return driftStatements(headScript).filter((statement) => !base.has(statement));
}

function prisma(args, databaseUrl) {
  return execFileSync("npx", ["prisma", ...args], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function main(baseRef) {
  const headUrl = process.env.HEAD_DATABASE_URL;
  const baseUrl = process.env.BASE_DATABASE_URL;
  if (!baseRef || !headUrl || !baseUrl) {
    console.error("Usage: HEAD_DATABASE_URL=... BASE_DATABASE_URL=... node scripts/ci/check-migration-drift.mjs <base-git-ref>");
    process.exit(2);
  }
  assertDisposableTestDatabase(headUrl);
  assertDisposableTestDatabase(baseUrl);
  if (headUrl === baseUrl) throw new Error("HEAD_DATABASE_URL and BASE_DATABASE_URL must be different databases.");

  const mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], { encoding: "utf8" }).trim();
  const worktree = join(mkdtempSync(join(tmpdir(), "myteam-drift-")), "base");
  execFileSync("git", ["worktree", "add", "--detach", worktree, mergeBase], { stdio: "ignore" });
  try {
    const baseSchema = join(worktree, "prisma", "schema.prisma");
    prisma(["migrate", "deploy", "--schema", baseSchema], baseUrl);
    const baseScript = prisma(["migrate", "diff", "--from-url", baseUrl, "--to-schema-datamodel", baseSchema, "--script"], baseUrl);
    const headScript = prisma(["migrate", "diff", "--from-url", headUrl, "--to-schema-datamodel", "prisma/schema.prisma", "--script"], headUrl);
    const added = newDrift(baseScript, headScript);
    const resolved = newDrift(headScript, baseScript);
    console.log(`Known drift on ${baseRef}: ${driftStatements(baseScript).length} statement(s). Removed by this branch: ${resolved.length}.`);
    if (added.length) {
      console.error("ERROR: prisma/schema.prisma and the migrations of this branch differ in new ways.");
      console.error("Add a migration for the schema change, or change the schema to match the migrations.");
      console.error("Statements that Prisma would need to make the database match the schema:\n");
      console.error(added.join("\n\n"));
      // Use exitCode, not process.exit, so that the finally block removes the worktree.
      process.exitCode = 1;
      return;
    }
    console.log("Migration drift check passed: no new drift.");
  } finally {
    execFileSync("git", ["worktree", "remove", "--force", worktree], { stdio: "ignore" });
    rmSync(join(worktree, ".."), { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv[2]);
