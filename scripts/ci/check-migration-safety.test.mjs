import { describe, expect, it } from "vitest";
import { CONTRACT_APPROVAL_MARKER, contractStatements, migrationChanges } from "./check-migration-safety.mjs";

describe("contract statement detection", () => {
  it("accepts expand-only migrations", () => {
    expect(contractStatements(`
      CREATE TABLE "x" ("id" UUID NOT NULL, CONSTRAINT "x_pkey" PRIMARY KEY ("id"));
      ALTER TABLE "players" ADD COLUMN "nickname" TEXT;
      ALTER TABLE "players" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
      CREATE INDEX "players_nickname_idx" ON "players"("nickname");
      ALTER TYPE "status" ADD VALUE 'paused';
      ALTER INDEX "old_idx" RENAME TO "new_idx";
      ALTER TABLE "x" RENAME CONSTRAINT "a" TO "b";
      ALTER TABLE "x" ADD CONSTRAINT "x_fk" FOREIGN KEY ("id") REFERENCES "players"("id");
      ALTER TABLE "x" ALTER COLUMN "id" SET DEFAULT gen_random_uuid();
      ALTER TABLE "x" ALTER COLUMN "id" DROP NOT NULL;
    `)).toEqual([]);
  });

  it("finds each contract statement", () => {
    expect(contractStatements('DROP TABLE "x";')).toEqual(["DROP TABLE"]);
    expect(contractStatements('ALTER TABLE "x" DROP COLUMN "y";')).toEqual(["DROP COLUMN"]);
    expect(contractStatements('ALTER TABLE "x" RENAME COLUMN "a" TO "b";')).toEqual(["RENAME"]);
    expect(contractStatements('ALTER TABLE "x" RENAME TO "y";')).toEqual(["RENAME"]);
    expect(contractStatements(`ALTER TYPE "s" RENAME VALUE 'a' TO 'b';`)).toEqual(["RENAME"]);
    expect(contractStatements('ALTER TABLE "x" ALTER COLUMN "y" SET DATA TYPE INTEGER;')).toEqual(["ALTER COLUMN ... TYPE"]);
    expect(contractStatements('ALTER TABLE "x" ALTER COLUMN y TYPE TEXT;')).toEqual(["ALTER COLUMN ... TYPE"]);
    expect(contractStatements('ALTER TABLE "x" ALTER COLUMN "y" SET NOT NULL;')).toEqual(["ALTER COLUMN ... SET NOT NULL"]);
    expect(contractStatements('ALTER TABLE "x" ADD COLUMN "y" TEXT NOT NULL;')).toEqual(["ADD COLUMN ... NOT NULL without DEFAULT"]);
    expect(contractStatements('DROP TYPE "s";')).toEqual(["DROP TYPE"]);
    expect(contractStatements('TRUNCATE "x";')).toEqual(["TRUNCATE"]);
  });

  it.each([
    "ALTER TABLE players DROP nickname;",
    'ALTER TABLE"players" DROP COLUMN nickname;',
    'ALTER TABLE U&"players" DROP nickname;',
    "ALTER FOREIGN TABLE players DROP COLUMN nickname;",
    'ALTER TABLE IF EXISTS ONLY public."players" DROP IF EXISTS "constraint" CASCADE;',
    'ALTER TABLE players ADD n numeric(9,2), DROP/* comment */"old name" RESTRICT;',
    "ALTER TABLE players DROP CONSTRAINT old_key, DROP име;",
  ])("requires review when COLUMN is omitted in %s", (sql) => {
    expect(contractStatements(sql)).toEqual(["DROP COLUMN"]);
    expect(contractStatements(`${CONTRACT_APPROVAL_MARKER}\n${sql}`)).toEqual([]);
  });

  it.each([
    "ALTER TABLE players ADD COLUMN active BOOLEAN NOT NULL DEFAULT true; ALTER TABLE players ALTER COLUMN active DROP DEFAULT;",
    'ALTER TABLE public."Players" ADD IF NOT EXISTS "New flag" int DEFAULT 1 NOT NULL, ALTER "New flag" DROP /* temporary */ DEFAULT;',
    'ALTER TABLE PLAYERS ADD active int NOT NULL DEFAULT 1; ALTER TABLE public."players" ALTER "active" DROP DEFAULT;',
    "ALTER TABLE players ADD active int NOT NULL DEFAULT 1; ALTER TABLE players ALTER active SET DEFAULT NULL;",
    "ALTER TABLE players ADD active int NOT NULL DEFAULT NULL;",
    "ALTER TABLE players ADD active int NOT NULL DEFAULT CAST(NULL AS integer);",
    "ALTER TABLE players ADD active int NOT NULL DEFAULT 1; ALTER TABLE players ALTER active SET DEFAULT ( ( NULL ) );",
    "ALTER TABLE players ADD score int DEFAULT greatest(1, abs(-2)) NOT NULL, ALTER score DROP DEFAULT;",
    "ALTER TABLE players ADD score int NOT NULL DEFAULT 1; ALTER TABLE players ALTER score DROP DEFAULT; ALTER TABLE other.players ALTER score SET DEFAULT 2;",
  ])("requires review for a required column without a usable default in %s", (sql) => {
    expect(contractStatements(sql)).toEqual(["ADD COLUMN ... NOT NULL without DEFAULT"]);
    expect(contractStatements(`${CONTRACT_APPROVAL_MARKER}\n${sql}`)).toEqual([]);
  });

  it("tracks the final default only for the matching required column", () => {
    expect(contractStatements(`
      ALTER TABLE a."Players" ADD "Active" int NOT NULL DEFAULT 1;
      ALTER TABLE a."Players" ALTER "Active" DROP DEFAULT;
      ALTER TABLE a."Players" ALTER "Active" SET DEFAULT 2;
      ALTER TABLE b."Players" ALTER "Active" DROP DEFAULT;
      ALTER TABLE a."Teams" ALTER "Active" DROP DEFAULT;
      ALTER TABLE a."Players" ALTER "active" DROP DEFAULT;
      ALTER TABLE a."Players" ADD optional int DEFAULT 1, ALTER optional DROP DEFAULT;
      ALTER TABLE a."Players" ADD temp int NOT NULL DEFAULT 1, ALTER temp DROP NOT NULL, ALTER temp DROP DEFAULT;
    `)).toEqual([]);
  });

  it("distinguishes column removal from other DROP actions", () => {
    expect(contractStatements(`
      ALTER TABLE players DROP CONSTRAINT IF EXISTS old_key CASCADE,
        ALTER nickname DROP DEFAULT, ALTER COLUMN nickname DROP NOT NULL;
      ALTER TABLE players ALTER id DROP IDENTITY IF EXISTS;
      DROP INDEX old_index;
    `)).toEqual([]);
  });

  it.each([
    ['ALTER TABLE players ALTER"nickname" TYPE text;', "ALTER COLUMN ... TYPE"],
    ['ALTER TABLE players ALTER COLUMN "nickname"TYPE text;', "ALTER COLUMN ... TYPE"],
    ["ALTER TABLE players ALTER nickname TYPE text;", "ALTER COLUMN ... TYPE"],
    ["ALTER TABLE players ALTER nickname SET NOT NULL;", "ALTER COLUMN ... SET NOT NULL"],
  ])("detects related ALTER actions without COLUMN in %s", (sql, rule) => {
    expect(contractStatements(sql)).toEqual([rule]);
  });

  it("ignores words in comments, strings and function bodies", () => {
    expect(contractStatements(`
      -- We do not DROP TABLE here.
      /* DROP COLUMN in a block comment */
      UPDATE "notes" SET "text" = 'please DROP TABLE and RENAME';
      CREATE FUNCTION f() RETURNS void AS $$ BEGIN TRUNCATE t; END $$ LANGUAGE plpgsql;
    `)).toEqual([]);
  });

  it.each([
    `SELECT 'a--b'; DROP TABLE "OldTable";`,
    "SELECT '/*'; DROP TABLE old_table; SELECT '*/';",
    "SELECT 'it''s -- text'; DROP TABLE old_table;",
    String.raw`SELECT E'it\'s -- text'; DROP TABLE old_table;`,
    "SELECT $tag$-- /* $$ $tag$; DROP TABLE old_table;",
    'SELECT 1 AS "a""--b"; DROP TABLE old_table;',
    "/* outer /* nested */ -- */ DROP TABLE old_table;",
  ])("detects executable SQL after quoted text or comments in %s", (sql) => {
    expect(contractStatements(sql)).toEqual(["DROP TABLE"]);
    expect(contractStatements(`${CONTRACT_APPROVAL_MARKER}\n${sql}`)).toEqual([]);
  });

  it("keeps quoted names in column rules and ignores quoted keywords", () => {
    expect(contractStatements('ALTER TABLE x ALTER COLUMN "a--b" TYPE TEXT;')).toEqual(["ALTER COLUMN ... TYPE"]);
    expect(contractStatements(`SELECT '/* DROP TABLE */', $$-- TRUNCATE$$, 1 AS "DROP TABLE";`)).toEqual([]);
    expect(contractStatements("DROP/* split */TABLE x;")).toEqual(["DROP TABLE"]);
  });

  it("only accepts an approval comment on a separate line outside quoted text", () => {
    for (const [open, close] of [["SELECT '", "'"], ["SELECT $tag$", "$tag$"], ["/*", "*/"]]) {
      expect(contractStatements(`${open}\n${CONTRACT_APPROVAL_MARKER}\n${close}; DROP TABLE x;`)).toEqual(["DROP TABLE"]);
    }
    expect(contractStatements(`SELECT 1; ${CONTRACT_APPROVAL_MARKER}\nDROP TABLE x;`)).toEqual(["DROP TABLE"]);
    expect(contractStatements(`  ${CONTRACT_APPROVAL_MARKER}  \r\nDROP TABLE x;`)).toEqual([]);
  });

  it("requires review for executable DO blocks, including dynamic SQL", () => {
    for (const sql of [
      "DO $$ BEGIN IF true THEN ALTER TABLE x DROP COLUMN y; END IF; END $$;",
      "SELECT 1; /* comment */ do LANGUAGE plpgsql $body$ BEGIN EXECUTE 'DROP TABLE x'; END $body$;",
      "DO 'BEGIN TRUNCATE x; END';",
    ]) {
      expect(contractStatements(sql)).toEqual(["DO block"]);
      expect(contractStatements(`${CONTRACT_APPROVAL_MARKER}\n${sql}`)).toEqual([]);
    }
    expect(contractStatements("INSERT INTO t VALUES (1) ON CONFLICT DO NOTHING;")).toEqual([]);
    expect(contractStatements("SELECT 'DO $$ BEGIN END $$'; -- DO")).toEqual([]);
  });

  it("accepts a reviewed contract migration with the marker line", () => {
    expect(contractStatements(`${CONTRACT_APPROVAL_MARKER}\nALTER TABLE "x" DROP COLUMN "y";`)).toEqual([]);
    expect(contractStatements(`-- see ${CONTRACT_APPROVAL_MARKER}\nALTER TABLE "x" DROP COLUMN "y";`)).toEqual(["DROP COLUMN"]);
  });
});

describe("migration changes", () => {
  it("separates new migrations from changes to existing ones", () => {
    expect(migrationChanges([
      "A\tprisma/migrations/20270101000000_new/migration.sql",
      "M\tprisma/migrations/20260101000000_old/migration.sql",
      "D\tprisma/migrations/20260102000000_gone/migration.sql",
      "R100\tprisma/migrations/20260103000000_a/migration.sql\tprisma/migrations/20260103000000_b/migration.sql",
      "M\tprisma/migrations/migration_lock.toml",
    ].join("\n"))).toEqual({
      added: ["prisma/migrations/20270101000000_new/migration.sql"],
      changed: [
        "M prisma/migrations/20260101000000_old/migration.sql",
        "D prisma/migrations/20260102000000_gone/migration.sql",
        "R100 prisma/migrations/20260103000000_a/migration.sql -> prisma/migrations/20260103000000_b/migration.sql",
      ],
    });
  });
});
