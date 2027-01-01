#!/usr/bin/env node
// Writes synthetic data for end-to-end tests and staging. It first deletes all
// clubs, players and users, so it refuses every database except a disposable
// local CI database (name starts with myteam_ci) or the staging database.
//
// Usage: DATABASE_URL=postgresql://...@127.0.0.1:5432/myteam_ci?sslmode=disable node scripts/seed-synthetic.mjs
import { randomBytes, scryptSync } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { disposableTestDatabaseProblem } from "./ci/testDatabaseGuard.mjs";
import { ADMIN_PASSWORD, COACH_PASSWORD, clubA, clubB, coachGroupScopeKey, sofiaTomorrow } from "../e2e/fixtures.mjs";

/** Returns the reason that this database must not be seeded, or null. */
export function seedTargetProblem(rawUrl, appEnv = process.env.APP_ENV) {
  const problem = disposableTestDatabaseProblem(rawUrl, { allowLocalStaging: appEnv === "staging" });
  if (problem) return problem;
  const database = decodeURIComponent(new URL(rawUrl).pathname.slice(1));
  return database.startsWith("myteam_ci") || database === "myteam_staging"
    ? null
    : "The seed accepts only myteam_ci* or approved local staging.";
}

// Same format as hashPassword in src/lib/adminAuth.ts.
function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

async function seed(prisma) {
  const trainingDate = new Date(`${sofiaTomorrow()}T00:00:00Z`);
  await prisma.$transaction(async (tx) => {
    if (decodeURIComponent(new URL(process.env.DATABASE_URL).pathname) === "/myteam_staging") {
      // Staging also has tables with no club or user link, such as page clicks.
      await tx.$executeRawUnsafe(`DO $$
        DECLARE tables text;
        BEGIN
          SELECT string_agg(format('%I.%I', schemaname, tablename), ', ') INTO tables
          FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations';
          EXECUTE 'TRUNCATE TABLE ' || tables;
        END $$`);
    } else {
      await tx.$executeRawUnsafe('TRUNCATE TABLE "clubs", "users" CASCADE');
    }
    await tx.user.createMany({
      data: [
        { password: hashPassword(ADMIN_PASSWORD), roles: ["admin"] },
        { password: hashPassword(COACH_PASSWORD), roles: ["coach"] },
      ],
    });
    for (const club of [clubA, clubB]) {
      await tx.club.create({
        data: { id: club.id, name: club.name, paymentWorkflow: "calendar_month", defaultPaymentAmount: 50 },
      });
      for (const group of Object.values(club.groups)) {
        await tx.coachGroup.create({ data: { id: group.id, clubId: club.id, name: group.name } });
      }
      for (const player of Object.values(club.players)) {
        await tx.player.create({
          data: {
            id: player.id, clubId: club.id, fullName: player.name, status: "warning",
            cards: { create: { cardCode: player.card, isActive: true } },
            coachGroups: { connect: [{ id: club.groups[player.group].id }] },
          },
        });
      }
      for (const [key, sessionId] of Object.entries(club.sessions)) {
        const group = club.groups[key];
        await tx.trainingSession.create({
          data: {
            id: sessionId, clubId: club.id, scopeType: "coachGroup", scopeKey: coachGroupScopeKey(group.id), scopeId: group.id,
            trainingDate, trainingTime: "17:00",
            players: {
              create: Object.values(club.players).filter((p) => p.group === key)
                .map((p) => ({ playerId: p.id, playerName: p.name, present: true })),
            },
          },
        });
      }
    }
  }, { timeout: 60_000, maxWait: 10_000 });
}

async function main() {
  const problem = seedTargetProblem(process.env.DATABASE_URL);
  if (problem) {
    console.error(`Refusing to seed this database. ${problem}`);
    process.exit(1);
  }
  const prisma = new PrismaClient();
  try {
    await seed(prisma);
    console.log("Synthetic data written: 2 clubs, 3 coach groups, 3 players, 3 trainings, 2 users.");
  } finally {
    await prisma.$disconnect();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
