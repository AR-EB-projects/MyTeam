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
  { name: "DROP TYPE", pattern: /\bDROP\s+TYPE\b/i },
  { name: "DROP SCHEMA", pattern: /\bDROP\s+SCHEMA\b/i },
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
  const token = /--[^\r\n]*|\/\*|[eE]'|'|(?:[uU]&)?"|\$(?:[a-zA-Z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$|[a-zA-Z_\u0080-\uFFFF][\w$\u0080-\uFFFF]*/g;
  const names = [];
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
    } else if (value.endsWith('"') || value.endsWith("'")) {
      token.lastIndex = quotedEnd(sql, token.lastIndex - 1, value.length === 2);
      replacement = "''";
      if (value.endsWith('"')) {
        // Keep names distinct without exposing punctuation or keywords to the rules.
        const name = sql.slice(match.index + value.length, token.lastIndex - 1).replaceAll('""', '"');
        replacement = ` "${names.push(name) - 1}" `;
      }
    } else {
      continue;
    }
    statements += sql.slice(start, match.index) + replacement;
    start = token.lastIndex;
  }
  return { approved: false, names, statements: statements + sql.slice(start) };
}

// PostgreSQL accepts qualified names and makes COLUMN optional in table actions.
const identifier = String.raw`(?:"\d+"|[a-z_\u0080-\uFFFF][\w$\u0080-\uFFFF]*)`;
const tablePrefix = new RegExp(
  String.raw`^\s*ALTER\s+(?:FOREIGN\s+)?TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${identifier}(?:\s*\.\s*${identifier})*)\s*\*?`, "i",
);
const alterColumn = new RegExp(String.raw`^\s*ALTER\s+(?:COLUMN\s+)?(${identifier})\s+`, "i");

const addColumn = new RegExp(
  String.raw`^\s*ADD\s+(?!(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)\b)(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${identifier})\s+`, "i",
);

// A comma inside a function call, type or array does not start a table action.
function* tableActions(sql) {
  let start = 0;
  let depth = 0;
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] === "(" || sql[i] === "[") depth++;
    if (sql[i] === ")" || sql[i] === "]") depth--;
    if (sql[i] === "," && depth === 0) {
      yield sql.slice(start, i);
      start = i + 1;
    }
  }
  yield sql.slice(start);
}

function hasDefaultValue(clause) {
  return /\bDEFAULT\b/i.test(clause) && !/\bDEFAULT\b(?:\s*(?:CAST\s*)?\()*\s*NULL\b/i.test(clause);
}

function tableContracts(statements, names) {
  const nameOf = (token) => token.startsWith('"') ? names[Number(token.slice(1, -1))] : token.toLowerCase();
  const required = [];
  const found = [];
  for (const statement of statements.split(";")) {
    const prefix = tablePrefix.exec(statement);
    if (!prefix) continue;
    const parts = prefix[1].split(".").map((part) => nameOf(part.trim()));
    const table = parts.pop();
    const schema = parts.pop();
    for (const clause of tableActions(statement.slice(prefix[0].length))) {
      // Only a DROP at the start of an action removes a column or constraint.
      if (/^\s*DROP\b(?!\s+CONSTRAINT\b)/i.test(clause)) found.push("DROP COLUMN");
      const add = addColumn.exec(clause);
      if (add && /\bNOT\s+NULL\b/i.test(clause)) {
        const hasDefault = hasDefaultValue(clause);
        if (!hasDefault) found.push("ADD COLUMN ... NOT NULL without DEFAULT");
        else required.push({ table, schema, column: nameOf(add[1]), hasDefault });
      }
      const alter = alterColumn.exec(clause);
      if (alter) {
        const action = clause.slice(alter[0].length);
        if (/^(SET\s+DATA\s+)?TYPE\b/i.test(action)) found.push("ALTER COLUMN ... TYPE");
        if (/^SET\s+NOT\s+NULL\b/i.test(action)) found.push("ALTER COLUMN ... SET NOT NULL");
        for (const added of required) {
          if (added.table !== table || added.column !== nameOf(alter[1])) continue;
          // A removal can use the search path. Only an exact match can clear the risk.
          if (schema && added.schema && schema !== added.schema) continue;
          if (/^(DROP|SET)\s+DEFAULT\b/i.test(action)) {
            const restored = /^SET\b/i.test(action) && hasDefaultValue(action);
            if (!restored || schema === added.schema) added.hasDefault = restored;
          }
          if (schema !== added.schema) continue;
          if (/^DROP\s+NOT\s+NULL\b/i.test(action)) added.optional = true;
        }
      }
    }
  }
  if (required.some((added) => !added.optional && !added.hasDefault)) {
    found.push("ADD COLUMN ... NOT NULL without DEFAULT");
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
  const { approved, statements, names } = scanMigration(sql);
  if (approved) return [];
  const found = CONTRACT_RULES.filter((rule) => rule.pattern.test(statements)).map((rule) => rule.name);
  return [...new Set([...found, ...renamesUsedObject(statements), ...tableContracts(statements, names)])];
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
