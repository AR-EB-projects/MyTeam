import { skippedNotificationJob, type SkippedNotificationJob } from "@/lib/jobs/deliveryPolicy";
import { summarizePushResults, type PushResult } from "@/lib/push/deliveryResult";
import { prisma } from "@/lib/db";
import { saveMemberNotificationHistory } from "@/lib/push/history";
import { sendPushToMember } from "@/lib/push/service";
import { buildNotificationPayload } from "@/lib/push/templates";

const REMINDER_TYPE = "monthly_membership_payment_reminder" as const;
const DEFAULT_TIME_ZONE = "Europe/Sofia";
const DEFAULT_RUN_DAY = 25;
const DEFAULT_RUN_HOUR = 10;
const DEFAULT_RUN_MINUTE = 0;
const DEFAULT_SCHEDULE_GRACE_MINUTES = 10;
const MEMBER_PROCESSING_CONCURRENCY = 2;

interface ReminderSchedule {
  day: number;
  hour: number;
  minute: number;
}

function getDatePartsInTimeZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: "year" | "month" | "day" | "hour" | "minute") =>
      Number(parts.find((part) => part.type === type)?.value);

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

function shouldRunAtScheduledTime(
  currentDay: number,
  currentHour: number,
  currentMinute: number,
  runDay: number,
  runHour: number,
  runMinute: number
) {
  if (currentDay !== runDay) {
    return false;
  }

  const nowTotalMinutes = currentHour * 60 + currentMinute;
  const runTotalMinutes = runHour * 60 + runMinute;
  const minuteDelta = nowTotalMinutes - runTotalMinutes;

  return minuteDelta >= 0 && minuteDelta <= DEFAULT_SCHEDULE_GRACE_MINUTES;
}

function getClubReminderSchedules(club: {
  reminderDay: number;
  reminderHour: number;
  reminderMinute: number;
  secondReminderDay: number | null;
  secondReminderHour: number | null;
  secondReminderMinute: number | null;
  thirdReminderDay: number | null;
  thirdReminderHour: number | null;
  thirdReminderMinute: number | null;
}): ReminderSchedule[] {
  const primary: ReminderSchedule = {
    day: Number.isInteger(club.reminderDay) ? club.reminderDay : DEFAULT_RUN_DAY,
    hour: Number.isInteger(club.reminderHour) ? club.reminderHour : DEFAULT_RUN_HOUR,
    minute: Number.isInteger(club.reminderMinute) ? club.reminderMinute : DEFAULT_RUN_MINUTE,
  };

  const schedules: ReminderSchedule[] = [primary];
  const optionalSchedules: ReminderSchedule[] = [
    {
      day: club.secondReminderDay as number,
      hour: club.secondReminderHour as number,
      minute: club.secondReminderMinute as number,
    },
    {
      day: club.thirdReminderDay as number,
      hour: club.thirdReminderHour as number,
      minute: club.thirdReminderMinute as number,
    },
  ];

  for (const schedule of optionalSchedules) {
    if (
      Number.isInteger(schedule.day) &&
      schedule.day >= 1 &&
      schedule.day <= 28 &&
      Number.isInteger(schedule.hour) &&
      schedule.hour >= 0 &&
      schedule.hour <= 23 &&
      Number.isInteger(schedule.minute) &&
      schedule.minute >= 0 &&
      schedule.minute <= 59 &&
      !schedules.some((existing) => existing.day === schedule.day)
    ) {
      schedules.push(schedule);
    }
  }

  return schedules;
}

function findMatchingSchedule(
  schedules: ReminderSchedule[],
  nowParts: { day: number; hour: number; minute: number },
): ReminderSchedule | null {
  return (
    schedules.find((schedule) =>
      shouldRunAtScheduledTime(
        nowParts.day,
        nowParts.hour,
        nowParts.minute,
        schedule.day,
        schedule.hour,
        schedule.minute,
      ),
    ) ?? null
  );
}

export interface MonthlyMembershipReminderResult {
  success: boolean;
  skipped: boolean;
  reason?: string;
  timeZone: string;
  nowIso: string;
  targetMembers: number;
  alreadyNotifiedThisMonth: number;
  historySaved: number;
  pushSummary: PushResult;
}

export async function runMonthlyMembershipPaymentReminder(
    now = new Date(),
    options?: { ignoreSchedule?: boolean }
): Promise<MonthlyMembershipReminderResult | SkippedNotificationJob> {
  const skipped = skippedNotificationJob();
  if (skipped) return skipped;
  const schedulerTimeZone = DEFAULT_TIME_ZONE;
  const nowIso = now.toISOString();
  const clubs = await prisma.club.findMany({
    where: {
      paymentWorkflow: "calendar_month",
    },
    select: {
      id: true,
      reminderDay: true,
      reminderHour: true,
      reminderMinute: true,
      secondReminderDay: true,
      secondReminderHour: true,
      secondReminderMinute: true,
      thirdReminderDay: true,
      thirdReminderHour: true,
      thirdReminderMinute: true,
    },
  });

  if (clubs.length === 0) {
    return {
      success: true,
      skipped: true,
      reason: "No clubs configured.",
      timeZone: schedulerTimeZone,
      nowIso,
      targetMembers: 0,
      alreadyNotifiedThisMonth: 0,
      historySaved: 0,
      pushSummary: { total: 0, sent: 0, failed: 0, deactivated: 0 },
    };
  }

  const nowParts = getDatePartsInTimeZone(now, schedulerTimeZone);
  const eligibleClubs = clubs.filter((club) => {
    if (options?.ignoreSchedule) {
      return true;
    }
    const schedules = getClubReminderSchedules(club);
    return findMatchingSchedule(schedules, nowParts) !== null;
  });

  if (eligibleClubs.length === 0) {
    return {
      success: true,
      skipped: true,
      reason: "No clubs are scheduled for membership reminders at this time.",
      timeZone: schedulerTimeZone,
      nowIso,
      targetMembers: 0,
      alreadyNotifiedThisMonth: 0,
      historySaved: 0,
      pushSummary: { total: 0, sent: 0, failed: 0, deactivated: 0 },
    };
  }

  let targetMemberCount = 0;
  let alreadyNotifiedCount = 0;
  const results: Array<PushResult & { historySaved: number }> = [];

  for (const club of eligibleClubs) {
    const dateParts = getDatePartsInTimeZone(now, schedulerTimeZone);
    const year = dateParts.year;
    const month = dateParts.month;
    const day = dateParts.day;
    if (!year || !month) {
      continue;
    }
    if (!options?.ignoreSchedule && !day) {
      continue;
    }
    const currentLocalDate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day ?? 1).padStart(2, "0")}`;

    const monthStart = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
    const monthEnd = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));

    const [members, alreadySentRows] = await Promise.all([
      prisma.player.findMany({
        where: {
          clubId: club.id,
          isActive: true,
          status: {
            in: ["warning", "overdue"],
          },
          firstBillingMonth: {
            not: null,
            lte: monthStart,
          },
          paymentWaivers: {
            none: {
              waivedFor: {
                gte: monthStart,
                lt: monthEnd,
              },
            },
          },
        },
        select: {
          id: true,
          cards: {
            where: { isActive: true },
            select: { cardCode: true },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      }),
      prisma.playerNotification.findMany({
        where: {
          type: REMINDER_TYPE,
          sentAt: {
            gte: monthStart,
            lt: monthEnd,
          },
          player: {
            clubId: club.id,
          },
        },
        select: { playerId: true, sentAt: true },
      }),
    ]);

    const alreadySentMemberIds = new Set(
      alreadySentRows
        .filter(
          (row) => new Date(row.sentAt).toLocaleDateString("en-CA", { timeZone: schedulerTimeZone }) === currentLocalDate,
        )
        .map((row) => row.playerId),
    );
    const targetMembers = members.filter((member) => !alreadySentMemberIds.has(member.id));
    targetMemberCount += targetMembers.length;
    alreadyNotifiedCount += alreadySentMemberIds.size;

    for (let index = 0; index < targetMembers.length; index += MEMBER_PROCESSING_CONCURRENCY) {
      const batch = targetMembers.slice(index, index + MEMBER_PROCESSING_CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map(async (member) => {
          const url = member.cards[0] ? `/member/${member.cards[0].cardCode}` : "/";
          const payload = buildNotificationPayload({
            type: REMINDER_TYPE,
            url,
          });

          const pushResult = await sendPushToMember(member.id, payload);
          const saved = await saveMemberNotificationHistory(member.id, REMINDER_TYPE, payload);
          const historySaved = pushResult.deliveryDisabled ? (saved ? 1 : 0) : 1;

          return {
            ...pushResult,
            historySaved,
            ...(pushResult.deliveryDisabled ? { historySkipped: saved ? 0 : 1, historyFailed: 0 } : {}),
          };
        }),
      );
      results.push(...batchResults);
    }
  }

  const historySaved = results.reduce((sum, item) => sum + item.historySaved, 0);

  const pushSummary = summarizePushResults(results);

  return {
    success: true,
    skipped: targetMemberCount === 0,
    reason: targetMemberCount === 0 ? "All eligible clubs are already notified or have no matching members." : undefined,
    timeZone: schedulerTimeZone,
    nowIso,
    targetMembers: targetMemberCount,
    alreadyNotifiedThisMonth: alreadyNotifiedCount,
    historySaved,
    pushSummary,
  };
}
