#!/usr/bin/env node
// One build runs on staging and on production. Next.js puts NEXT_PUBLIC_*
// values into the build, so they always hold the production value. This check
// makes sure that such values and fixed production URLs are used only for
// search engine metadata, and never in code that sends requests.
//
// Usage:
//   node scripts/ci/check-site-urls.mjs --source         (checks src/)
//   node scripts/ci/check-site-urls.mjs --build .next    (checks the browser code of a build)
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Files that may read NEXT_PUBLIC_* values: metadata for search engines only.
export const PUBLIC_ENV_ALLOWED_FILES = new Set(["src/app/layout.tsx", "src/app/robots.ts", "src/app/sitemap.ts", "src/app/(site)/_site/siteUrl.server.ts"]);
// An absolute production URL (an email address such as office@myteam7.com is not a URL).
export const PRODUCTION_URL = /(?:https?:)?\/\/(?:www\.)?myteam7\.com\b/i;
// A read of a NEXT_PUBLIC_* value. A comment that only names the variable is not a read.
const PUBLIC_ENV = /process\.env(?:\.|\[\s*["'`])(NEXT_PUBLIC_[A-Z0-9_]+)/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** @param {{ path: string; text: string }[]} files */
export function sourceProblems(files) {
  const problems = [];
  for (const { path, text } of files) {
    if (TEST_FILE.test(path)) continue;
    if (PUBLIC_ENV.test(text) && !PUBLIC_ENV_ALLOWED_FILES.has(path)) {
      problems.push(`${path} reads ${text.match(PUBLIC_ENV)[1]}. Use a runtime value such as APP_BASE_URL.`);
    }
    if (PRODUCTION_URL.test(text)) problems.push(`${path} contains a fixed production URL. Use APP_BASE_URL.`);
  }
  return problems;
}

/** @param {{ path: string; text: string }[]} files */
export function buildProblems(files) {
  return files
    .filter(({ text }) => PRODUCTION_URL.test(text))
    .map(({ path }) => `${path} (browser code) contains the production URL.`);
}

function listFiles(directory) {
  const result = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) result.push(...listFiles(path));
    else result.push(path);
  }
  return result;
}

function main(args) {
  const problems = [];
  if (args[0] === "--source") {
    const paths = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" })
      .split("\n").filter((path) => /\.[cm]?[jt]sx?$/.test(path));
    problems.push(...sourceProblems(paths.map((path) => ({ path, text: readFileSync(path, "utf8") }))));
    console.log(`Checked ${paths.length} source files.`);
  } else if (args[0] === "--build" && args[1]) {
    const paths = listFiles(join(args[1], "static")).filter((path) => /\.(js|css|html|json|txt)$/.test(path));
    problems.push(...buildProblems(paths.map((path) => ({ path, text: readFileSync(path, "utf8") }))));
    console.log(`Checked ${paths.length} browser files in ${args[1]}/static.`);
  } else {
    console.error("Usage: node scripts/ci/check-site-urls.mjs --source | --build <.next folder>");
    process.exit(2);
  }
  if (problems.length) {
    for (const problem of problems) console.error(`ERROR: ${problem}`);
    process.exit(1);
  }
  console.log("Site URL check passed.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2));
