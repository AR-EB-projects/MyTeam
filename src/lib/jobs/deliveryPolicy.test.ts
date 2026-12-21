import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Fail on any attempted DB operation, even if a job catches the exception.
const attempts = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, { get: () => { attempts(); throw new Error("Unexpected database access"); } }),
}));
import { runDailyBirthdayNotifications } from "./dailyBirthdayNotifications";
import { runMonthlyMembershipPaymentReminder } from "./monthlyMembershipPaymentReminder";
import { runMonthlyOverduePaymentReminder } from "./monthlyOverduePaymentReminder";
import { runDailyCoachBirthdays, runWeeklyCoachBirthdays } from "./weeklyCoachBirthdays";
import { runClubSubscriptionReminders } from "./clubSubscriptionReminders";
import * as dailyBirthday from "@/app/api/cron/daily-birthday-notifications/route";
import * as dailyCoach from "@/app/api/cron/daily-coach-birthdays/route";
import * as weeklyCoach from "@/app/api/cron/weekly-coach-birthdays/route";
import * as monthlyMembership from "@/app/api/cron/monthly-membership-payment-reminder/route";
import * as monthlyOverdue from "@/app/api/cron/monthly-overdue-payment-reminder/route";
import * as subscription from "@/app/api/cron/club-subscription-reminders/route";

const skipped = { success: true, skipped: true, reason: "INTEGRATION_DISABLED", deliveryDisabled: true, suppressed: 0 };
const routes = [dailyBirthday, dailyCoach, weeklyCoach, monthlyMembership, monthlyOverdue, subscription];
beforeEach(() => {
  vi.stubEnv("APP_ENV", "ci");
  vi.stubEnv("CRON_SECRET", "synthetic");
  attempts.mockClear();
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it.each(routes)("authenticates and skips a disabled cron route including forced requests", async route => {
  for (const method of ["GET", "POST"] as const) {
    const url = "http://localhost/api/cron/synthetic?force=1";
    const unauthorized = await route[method](new NextRequest(url, { method }));
    expect(unauthorized.status).toBe(401);
    const response = await route[method](new NextRequest(url, { method, headers: { "x-cron-secret": "synthetic" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(skipped);
  }
  expect(attempts).not.toHaveBeenCalled();
});

it("skips repeated and concurrent direct jobs before any query, even with force options", async () => {
  const run = () => Promise.all([
    runDailyBirthdayNotifications(), runDailyCoachBirthdays(), runWeeklyCoachBirthdays(),
    runMonthlyMembershipPaymentReminder(new Date(), { ignoreSchedule: true }),
    runMonthlyOverduePaymentReminder(new Date(), { ignoreSchedule: true }),
    runClubSubscriptionReminders(),
  ]);
  const results = (await Promise.all([run(), run()])).flat();
  for (const result of results) expect(result).toEqual(skipped);
  expect(attempts).not.toHaveBeenCalled();
});
