#!/usr/bin/env node
// Checks the migrations that a pull request adds or changes.
// - A changed or deleted migration fails: a database may have applied it.
// - A new migration fails when it contains a "contract" statement, which the
//   previous release possibly cannot use. Then an application rollback is not
//   safe. Add the line `-- myteam: contract-approved` after review to allow it.
//
// Usage: node scripts/ci/check-migration-safety.mjs <base-git-ref>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const CONTRACT_APPROVAL_MARKER = "-- myteam: contract-approved";

const CONTRACT_RULES = [
  // DO executes immediately and can build SQL at runtime. Require explicit review.
  { name: "DO block", pattern: /(?:^|;)\s*DO\b/i },
  { name: "DROP TABLE", pattern: /\bDROP\s+TABLE\b/i },
  { name: "DROP COLUMN", pattern: /\bDROP\s+COLUMN\b/i },
  { name: "DROP TYPE", pattern: /\bDROP\s+TYPE\b/i },
  { name: "DROP SCHEMA", pattern: /\bDROP\s+SCHEMA\b/i },
  { name: "ALTER COLUMN ... TYPE", pattern: /\bALTER\s+COLUMN\s+("[^"]+"|\w+)\s+(SET\s+DATA\s+)?TYPE\b/i },
  { name: "ALTER COLUMN ... SET NOT NULL", pattern: /\bALTER\s+COLUMN\s+("[^"]+"|\w+)\s+SET\s+NOT\s+NULL\b/i },
  { name: "TRUNCATE", pattern: /\bTRUNCATE\b/i },
];

function blockCommentEnd(sql, start) {
  let depth = 1;
  let i = start + 2;
  while (i < sql.length && depth > 0) {
    if (sql.startsWith("/*", i)) {
      depth++;
      i += 2;
    } else if (sql.startsWith("*/", i)) {
      depth--;
      i += 2;
    } else {
      i++;
    }
  }
  return i;
}

function quotedEnd(sql, start, escapes) {
  const quote = sql[start];
  let i = start + 1;
  while (i < sql.length) {
    const char = sql[i++];
    if (escapes && char === "\\") {
      i++;
    } else if (char === quote) {
      if (sql[i] !== quote) break;
      i++; // Doubled quote inside a string or identifier.
    }
  }
  return i;
}

/** Read each token once so comment delimiters inside quoted text stay inert. */
function scanMigration(sql) {
  // Consume whole identifiers because PostgreSQL allows dollar signs in names.
  const token = /--[^\r\n]*|\/\*|[eE]'|'|"|\$(?:[a-zA-Z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$|[a-zA-Z_\u0080-\uFFFF][\w$\u0080-\uFFFF]*/g;
  let statements = "";
  let start = 0;
  let match;
  while ((match = token.exec(sql))) {
    const [value] = match;
    let replacement = " ";
    if (value.startsWith("--")) {
      if (value.trimEnd() === CONTRACT_APPROVAL_MARKER) {
        const lineStart = Math.max(sql.lastIndexOf("\n", match.index), sql.lastIndexOf("\r", match.index)) + 1;
        if (!sql.slice(lineStart, match.index).trim()) return { approved: true, statements: "" };
      }
    } else if (value === "/*") {
      token.lastIndex = blockCommentEnd(sql, match.index);
    } else if (value.startsWith("$")) {
      const end = sql.indexOf(value, token.lastIndex);
      token.lastIndex = end < 0 ? sql.length : end + value.length;
      replacement = "''";
    } else if (value === '"' || value.endsWith("'")) {
      token.lastIndex = quotedEnd(sql, token.lastIndex - 1, value.length === 2);
      replacement = value === '"' ? '"identifier"' : "''";
    } else {
      continue;
    }
    statements += sql.slice(start, match.index) + replacement;
    start = token.lastIndex;
  }
  return { approved: false, statements: statements + sql.slice(start) };
}

/** A new NOT NULL column without a default breaks inserts of the previous release. */
function addsRequiredColumnWithoutDefault(statements) {
  const found = [];
  for (const statement of statements.split(";")) {
    if (!/\bALTER\s+TABLE\b/i.test(statement)) continue;
    for (const clause of statement.split(/,(?![^()]*\))/)) {
      if (/\bADD\s+(COLUMN\s+)?/i.test(clause) && /\bNOT\s+NULL\b/i.test(clause) && !/\bDEFAULT\b/i.test(clause)
        && !/\bADD\s+(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)\b/i.test(clause)) {
        found.push("ADD COLUMN ... NOT NULL without DEFAULT");
      }
    }
  }
  return found;
}

/** Renames of tables, columns, types and enum values break the previous release. Index and constraint renames do not. */
function renamesUsedObject(statements) {
  return statements.split(";").some((statement) => /\bRENAME\b/i.test(statement)
    && !/^\s*ALTER\s+INDEX\b/i.test(statement) && !/\bRENAME\s+CONSTRAINT\b/i.test(statement))
    ? ["RENAME"] : [];
}

/** Returns the contract statements of one migration, or [] when it is approved or has none. */
export function contractStatements(sql) {
  const { approved, statements } = scanMigration(sql);
  if (approved) return [];
  const found = CONTRACT_RULES.filter((rule) => rule.pattern.test(statements)).map((rule) => rule.name);
  return [...new Set([...found, ...renamesUsedObject(statements), ...addsRequiredColumnWithoutDefault(statements)])];
}

/** Parses `git diff --name-status` lines for migration files. */
export function migrationChanges(nameStatus) {
  const added = [];
  const changed = [];
  for (const line of nameStatus.split("\n").filter(Boolean)) {
    const [status, ...paths] = line.split("\t");
    if (!paths.some((path) => /^prisma\/migrations\/[^/]+\/migration\.sql$/.test(path))) continue;
    if (status === "A") added.push(paths[0]);
    else changed.push(`${status} ${paths.join(" -> ")}`);
  }
  return { added, changed };
}

function main(baseRef) {
  if (!baseRef) {
    console.error("Usage: node scripts/ci/check-migration-safety.mjs <base-git-ref>");
    process.exit(2);
  }
  const mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], { encoding: "utf8" }).trim();
  const nameStatus = execFileSync("git", ["diff", "--name-status", "-M", mergeBase, "HEAD", "--", "prisma/migrations"], { encoding: "utf8" });
  const { added, changed } = migrationChanges(nameStatus);
  const problems = [];
  for (const change of changed) problems.push(`Changed or removed an existing migration (${change}). Add a new migration instead.`);
  for (const path of added) {
    const statements = contractStatements(readFileSync(path, "utf8"));
    if (statements.length) {
      problems.push(`${path}: ${statements.join(", ")}. The previous release possibly cannot use the database after this migration. `
        + `Split it into expand and contract releases, or add the line "${CONTRACT_APPROVAL_MARKER}" after review.`);
    }
  }
  console.log(`Checked ${added.length} new migration(s) against ${baseRef}.`);
  if (problems.length) {
    for (const problem of problems) console.error(`ERROR: ${problem}`);
    process.exit(1);
  }
  console.log("Migration safety check passed.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv[2]);
