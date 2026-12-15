import { describe, expect, it } from "vitest";
import { driftStatements, newDrift } from "./check-migration-drift.mjs";

const base = `-- DropForeignKey
ALTER TABLE "a" DROP CONSTRAINT "a_fkey";

-- DropTable
DROP TABLE "backup";
`;

describe("migration drift comparison", () => {
  it("splits the script into statements without comments", () => {
    expect(driftStatements(base)).toEqual(['ALTER TABLE "a" DROP CONSTRAINT "a_fkey";', 'DROP TABLE "backup";']);
    expect(driftStatements("-- This is an empty migration.\n")).toEqual([]);
  });

  it("ignores drift that the base branch already has", () => {
    expect(newDrift(base, base)).toEqual([]);
    expect(newDrift(base, '-- DropTable\nDROP TABLE "backup";\n')).toEqual([]);
  });

  it("reports drift that the branch adds", () => {
    const head = `${base}\n-- AlterTable\nALTER TABLE "players" ADD COLUMN "nickname" TEXT;\n`;
    expect(newDrift(base, head)).toEqual(['ALTER TABLE "players" ADD COLUMN "nickname" TEXT;']);
  });
});
