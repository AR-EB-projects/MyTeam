import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Include names read indirectly through setting helpers and Prisma.
const names = new Set([
  "BREVO_ATTR_CLUB", "BREVO_ATTR_KIDS", "BREVO_ATTR_PHONE", "DIRECT_URL",
  "IRISPAY_MERCHANT_KEY", "IRISPAY_WEBHOOK_SECRET", "VAPID_PRIVATE_KEY",
  "VAPID_PUBLIC_KEY", "VAPID_SUBJECT", "PUSH_DELIVERY", "PUSH_TEST_EXPIRES_AT",
]);
const fixed = new Set(["DATABASE_URL", "NEXT_PUBLIC_SITE_URL", "NEXT_TELEMETRY_DISABLED", "NODE_ENV", "NEXT_RUNTIME"]);
// The number of reviewed reads with a computed name. The list above must contain all of their names.
const computed = { "src/instrumentation.ts": 1, "src/lib/brevoContacts.ts": 1, "src/lib/irispay.ts": 1, "src/lib/push/vapid.ts": 1 };
const prefix = "myteam-build-setting-marker-";
const appMarker = "phase2b-normal-build-marker-073";

function files(directory, visit) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files(path, visit);
    else if (entry.isFile()) visit(path);
  }
}

files("src", (file) => {
  if (!/\.[cm]?[jt]sx?$/.test(file) || /\.test\./.test(file)) return;
  const text = readFileSync(file, "utf8");
  for (const match of text.matchAll(/\b(?:process\.env|env)(?:\??\.([A-Z][A-Z0-9_]*)\b|\s*(?:\?\.)?\[\s*(["'`])([A-Z][A-Z0-9_]*)\2\s*\])/g)) {
    names.add(match[1] ?? match[3]);
  }
  for (const match of text.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)) {
    for (const name of match[1].match(/\b[A-Z][A-Z0-9_]*\b/g) ?? []) names.add(name);
  }
  if (computed[file]) {
    // A helper in this file can read each name that the file contains.
    for (const match of text.matchAll(/(["'`])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\1/g)) names.add(match[2]);
  }
  const indexed = text.match(/process\.env\s*(?:\?\.)?\[(?!\s*(["'`])[A-Z][A-Z0-9_]*\1\s*\])/g) ?? [];
  if (indexed.length !== (computed[file] ?? 0)) {
    throw new Error(`${file} reads a setting with a computed name. Add its names and the number of reads to build-settings.mjs.`);
  }
});
const env = { ...process.env };
for (const name of names) {
  if (!fixed.has(name)) env[name] = `${prefix}${name}`;
}
env.APP_ENV = appMarker;
const result = spawnSync("npm", ["run", "build"], { stdio: "inherit", env });
if (result.status !== 0) process.exit(1);
files(".next", (file) => {
  const data = readFileSync(file);
  if (data.includes(prefix) || data.includes(appMarker)) {
    throw new Error(`Build setting marker found in ${file}`);
  }
});
console.info("No build setting markers in .next.");
