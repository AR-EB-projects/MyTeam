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

  it("ignores words in comments, strings and function bodies", () => {
    expect(contractStatements(`
      -- We do not DROP TABLE here.
      /* DROP COLUMN in a block comment */
      UPDATE "notes" SET "text" = 'please DROP TABLE and RENAME';
      CREATE FUNCTION f() RETURNS void AS $$ BEGIN TRUNCATE t; END $$ LANGUAGE plpgsql;
    `)).toEqual([]);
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
