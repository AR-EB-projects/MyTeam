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
// These files read computed names. The list above must contain all of their names.
const computed = new Set(["src/instrumentation.ts", "src/lib/brevoContacts.ts", "src/lib/irispay.ts", "src/lib/push/vapid.ts"]);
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
  for (const match of text.matchAll(/\b(?:process\.env|env)(?:\??\.|\s*(?:\?\.)?\[\s*["'`])([A-Z][A-Z0-9_]*)\b/g)) {
    names.add(match[1]);
  }
  for (const match of text.matchAll(/\{([^{}]*)\}\s*=\s*process\.env\b/g)) {
    for (const name of match[1].match(/\b[A-Z][A-Z0-9_]*\b/g) ?? []) names.add(name);
  }
  if (/process\.env\s*(?:\?\.)?\[\s*[^"'`\s]/.test(text) && !computed.has(file)) {
    throw new Error(`${file} reads a setting with a computed name. Add its names to build-settings.mjs.`);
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
