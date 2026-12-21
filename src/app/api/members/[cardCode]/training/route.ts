import { suppressedPushResult, type PushResult } from "@/lib/push/deliveryResult";
import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { TRAINING_SELECTION_WINDOW_DAYS } from "@/lib/trainingScheduleWindow";
import { trainingRequiresCheckIn } from "@/lib/trainingAttendanceDefaults";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { sendPushToClubAdmins } from "@/lib/push/adminService";
import { saveAdminNotificationHistory } from "@/lib/push/adminHistory";
import type { PushNotificationPayload } from "@/lib/push/types";
import { publishTrainingAttendanceUpdated } from "@/lib/trainingAttendanceEvents";
import {
  getConfiguredTrainingDates,
  getTodayIsoDateInTimeZone,
  getWeekdayMondayFirst,
  isIsoDate,
  isoDateToUtcMidnight,
  normalizeTrainingTime,
  utcDateToIsoDate,
} from "@/lib/training";
import { isEligibleForMembership } from "@/lib/attendanceEligibility";
import { getExpectedPlayersForScope, updateTrainingSessionPlayerAttendance } from "@/lib/trainingSessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FIXED_TIME_ZONE = "Europe/Sofia";

const OPT_OUT_REASON_LABELS_BG = {
  injury: "Контузия",
  sick: "Болен",
  other: "Друго",
} as const;

type OptOutReasonCode = keyof typeof OPT_OUT_REASON_LABELS_BG;

function normalizeStoredTrainingDateTimes(raw: unknown, trainingDates: string[]): Record<string, string> {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const source = raw as Record<string, unknown>;
  const allowedDates = new Set(trainingDates);
  const result: Record<string, string> = {};
  for (const [date, value] of Object.entries(source)) {
    if (!allowedDates.has(date)) {
      continue;
    }
    const time = typeof value === "string" ? value.trim() : "";
    const normalized = safeNormalizeTrainingTime(time);
    if (normalized) {
      result[date] = normalized;
    }
  }
  return result;
}

function safeNormalizeTrainingTime(raw: unknown): string | null {
  try {
    return normalizeTrainingTime(raw);
  } catch {
    return null;
  }
}

function formatBgDate(isoDate: string) {
  return new Date(`${isoDate}T00:00:00.000Z`).toLocaleDateString("bg-BG", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
}

function buildCoachAttendancePayload(input: {
  clubId: string;
  playerName: string;
  trainingDate: string;
  optedOut: boolean;
  optOutReasonCode?: OptOutReasonCode | null;
  optOutReasonText?: string | null;
  coachGroupId?: string | null;
}): PushNotificationPayload {
  const formattedDate = formatBgDate(input.trainingDate);
  const reasonLabel = input.optOutReasonCode ? OPT_OUT_REASON_LABELS_BG[input.optOutReasonCode] : null;
  const reasonText = input.optOutReasonCode === "other" ? input.optOutReasonText?.trim() ?? "" : "";
  const reasonSuffix = input.optedOut && reasonLabel
    ? input.optOutReasonCode === "other" && reasonText
      ? ` Причина: ${reasonText}.`
      : ` Причина: ${reasonLabel}.`
    : "";
  return {
    title: "Промяна в присъствието",
    body: input.optedOut
      ? `${input.playerName} отбеляза отсъствие за тренировка на ${formattedDate}.${reasonSuffix}`
      : `${input.playerName} потвърди присъствие за тренировка на ${formattedDate}.`,
    url: input.coachGroupId
      ? `/admin/members?clubId=${encodeURIComponent(input.clubId)}&coachGroupId=${encodeURIComponent(input.coachGroupId)}`
      : `/admin/members?clubId=${encodeURIComponent(input.clubId)}`,
    icon: "/myteam-logo.webp",
    badge: "/myteam-logo.webp",
    tag: "training-attendance-updated",
    data: {
      type: "training_reminder",
      clubId: input.clubId,
      trainingDate: input.trainingDate,
      optedOut: input.optedOut,
      optOutReasonCode: input.optOutReasonCode ?? null,
      optOutReasonText: input.optOutReasonText ?? null,
    },
  };
}

function parseOptOutReason(
  rawCode: unknown,
  rawText: unknown,
): { code: OptOutReasonCode; text: string | null } | { error: string } {
  const code = String(rawCode ?? "").trim().toLowerCase();
  if (code !== "injury" && code !== "sick" && code !== "other") {
    return { error: "Invalid opt-out reason." };
  }

  const text = String(rawText ?? "").trim();
  if (code === "other") {
    if (text.length === 0) {
      return { error: "Reason text is required when reason is 'other'." };
    }
    if (text.length > 200) {
      return { error: "Reason text must be at most 200 characters." };
    }
    return { code, text };
  }

  return { code, text: null };
}

type CoachGroupSchedule = {
  id: string;
  name: string;
  trainingDates: string[];
  trainingDateTimes: unknown;
  trainingTime: string | null;
  trainingDurationMinutes: number;
  trainingWeekdays: number[];
  trainingWindowDays: number;
  trainingFieldId: string | null;
  trainingFieldPieceIds: string[];
  trainingFieldSelections: unknown;
};

type CustomGroupSchedule = CoachGroupSchedule & {
  coachGroupId: string | null;
};

function mergeScheduleDates(groups: Array<{ trainingDates: string[] }>) {
  return [...new Set(groups.flatMap((g) => g.trainingDates))].sort();
}

function mergeScheduleWeekdays(groups: Array<{ trainingWeekdays: number[] }>) {
  return [...new Set(groups.flatMap((g) => g.trainingWeekdays))];
}

function mergeStoredTrainingDateTimes(
  groups: Array<{ trainingDates: string[]; trainingDateTimes: unknown }>,
  trainingDates: string[],
) {
  const result: Record<string, string> = {};
  const allowedDates = new Set(trainingDates);
  for (const group of groups) {
    const groupDateTimes = normalizeStoredTrainingDateTimes(group.trainingDateTimes, group.trainingDates);
    for (const [date, time] of Object.entries(groupDateTimes)) {
      if (allowedDates.has(date) && !result[date]) {
        result[date] = time;
      }
    }
  }
  return result;
}

function resolveCoachGroupForDate(
  groups: CoachGroupSchedule[],
  date: string,
  weekday: number,
): string | null {
  return (
    groups.find((g) => g.trainingDates.includes(date))?.id ??
    groups.find((g) => g.trainingWeekdays.includes(weekday))?.id ??
    null
  );
}

function resolveNotificationCoachGroupForDate(input: {
  customGroups: CustomGroupSchedule[];
  coachGroups: CoachGroupSchedule[];
  date: string;
  weekday: number;
}): string | null {
  const customGroup =
    input.customGroups.find((g) => g.trainingDates.includes(input.date)) ??
    input.customGroups.find((g) => g.trainingWeekdays.includes(input.weekday)) ??
    null;

  if (customGroup) {
    return customGroup.coachGroupId;
  }

  return resolveCoachGroupForDate(input.coachGroups, input.date, input.weekday);
}

async function getMemberTrainingContext(cardCode: string) {
  const normalizedCardCode = cardCode.trim().toUpperCase();
  const card = await prisma.card.findFirst({
    where: {
      cardCode: normalizedCardCode,
      isActive: true,
    },
    select: {
      cardCode: true,
      playerId: true,
      player: {
        select: {
          id: true,
          fullName: true,
          clubId: true,
          teamGroup: true,
          club: {
            select: {
              id: true,
              sports: true,
              paymentWorkflow: true,
              trainingDates: true,
              trainingDateTimes: true,
              trainingTime: true,
              trainingDurationMinutes: true,
              trainingWeekdays: true,
              trainingWindowDays: true,
              trainingGroupMode: true,
              trainingFieldId: true,
              trainingFieldPieceIds: true,
              trainingFieldSelections: true,
            },
          },
          customTrainingGroups: {
            select: {
              group: {
                select: {
                  id: true,
                  name: true,
                  coachGroupId: true,
                  trainingDates: true,
                  trainingDateTimes: true,
                  trainingTime: true,
                  trainingDurationMinutes: true,
                  trainingWeekdays: true,
                  trainingWindowDays: true,
                  trainingFieldId: true,
                  trainingFieldPieceIds: true,
                  trainingFieldSelections: true,
                },
              },
            },
          },
          coachGroups: {
            select: {
              id: true,
              name: true,
              trainingDates: true,
              trainingDateTimes: true,
              trainingTime: true,
              trainingDurationMinutes: true,
              trainingWeekdays: true,
              trainingWindowDays: true,
              trainingFieldId: true,
              trainingFieldPieceIds: true,
              trainingFieldSelections: true,
            },
          },
        },
      },
    },
  });

  if (!card?.player?.club) {
    return null;
  }

  const isCustomGroupMode = card.player.club.trainingGroupMode === "custom_group";
  const scheduledCustomGroups: CustomGroupSchedule[] = isCustomGroupMode
    ? card.player.customTrainingGroups
        .map((item) => item.group)
        .filter((g) => g.trainingDates.length > 0 || g.trainingWeekdays.length > 0)
    : [];
  const hasCustomGroupSchedule = scheduledCustomGroups.length > 0;

  const scheduledCoachGroups: CoachGroupSchedule[] = card.player.coachGroups.filter(
    (g) => g.trainingDates.length > 0 || g.trainingWeekdays.length > 0,
  );
  const hasCoachGroupSchedule = scheduledCoachGroups.length > 0;

  // Merge training dates and weekdays from all coach groups
  const mergedCoachDates = hasCoachGroupSchedule ? mergeScheduleDates(scheduledCoachGroups) : [];
  const mergedCoachWeekdays = hasCoachGroupSchedule ? mergeScheduleWeekdays(scheduledCoachGroups) : [];
  // Use first scheduled coach group as primary source for time/duration/field
  const primaryCoachGroup = hasCoachGroupSchedule ? scheduledCoachGroups[0] : null;
  const mergedCustomDates = hasCustomGroupSchedule ? mergeScheduleDates(scheduledCustomGroups) : [];
  const mergedCustomWeekdays = hasCustomGroupSchedule ? mergeScheduleWeekdays(scheduledCustomGroups) : [];
  const primaryCustomGroup = hasCustomGroupSchedule ? scheduledCustomGroups[0] : null;

  const groupSchedule = hasCoachGroupSchedule || card.player.teamGroup === null
    ? null
    : await prisma.clubTrainingGroupSchedule.findUnique({
        where: {
          clubId_teamGroup: {
            clubId: card.player.clubId,
            teamGroup: card.player.teamGroup,
          },
        },
        select: {
          trainingDates: true,
          trainingDateTimes: true,
          trainingTime: true,
          trainingDurationMinutes: true,
          trainingWeekdays: true,
          trainingWindowDays: true,
          trainingFieldId: true,
          trainingFieldPieceIds: true,
          trainingFieldSelections: true,
        },
      });

  const trainingGroupOverride = hasCoachGroupSchedule || card.player.teamGroup === null
    ? null
    : await prisma.clubTrainingScheduleGroup.findFirst({
        where: {
          clubId: card.player.clubId,
          teamGroups: {
            has: card.player.teamGroup,
          },
          trainingDates: {
            isEmpty: false,
          },
        },
        orderBy: {
          updatedAt: "desc",
        },
        select: {
          id: true,
          trainingDates: true,
          trainingDateTimes: true,
          trainingTime: true,
          trainingDurationMinutes: true,
          trainingWeekdays: true,
          trainingWindowDays: true,
          trainingFieldId: true,
          trainingFieldPieceIds: true,
          trainingFieldSelections: true,
        },
      });

  const trainingWeekdays = (
    hasCoachGroupSchedule
      ? mergedCoachWeekdays
      : hasCustomGroupSchedule
        ? mergedCustomWeekdays
      : isCustomGroupMode
        ? []
        : trainingGroupOverride?.trainingWeekdays ?? groupSchedule?.trainingWeekdays ?? card.player.club.trainingWeekdays ?? []
  )
    .filter((value) => Number.isInteger(value) && value >= 1 && value <= 7)
    .sort((a, b) => a - b);
  const trainingWindowDays = TRAINING_SELECTION_WINDOW_DAYS;

  const primaryUpcomingDates = getConfiguredTrainingDates({
    trainingDates: hasCoachGroupSchedule
      ? mergedCoachDates
      : hasCustomGroupSchedule
        ? mergedCustomDates
      : isCustomGroupMode
        ? []
        : trainingGroupOverride?.trainingDates ?? groupSchedule?.trainingDates ?? card.player.club.trainingDates ?? [],
    weekdays: trainingWeekdays,
    windowDays: hasCoachGroupSchedule
      ? (primaryCoachGroup?.trainingWindowDays ?? trainingWindowDays)
      : hasCustomGroupSchedule
        ? (primaryCustomGroup?.trainingWindowDays ?? trainingWindowDays)
      : isCustomGroupMode
        ? trainingWindowDays
        : trainingGroupOverride?.trainingWindowDays ?? groupSchedule?.trainingWindowDays ?? card.player.club.trainingWindowDays ?? trainingWindowDays,
    timeZone: FIXED_TIME_ZONE,
    maxDays: TRAINING_SELECTION_WINDOW_DAYS,
  });
  const customDatesByGroup = new Map(scheduledCustomGroups.map((group) => [group.id, getConfiguredTrainingDates({
    trainingDates: group.trainingDates,
    weekdays: group.trainingWeekdays,
    windowDays: group.trainingWindowDays,
    timeZone: FIXED_TIME_ZONE,
    maxDays: TRAINING_SELECTION_WINDOW_DAYS,
  })]));
  const customUpcomingDates = [...new Set([...customDatesByGroup.values()].flat())].sort();
  const upcomingDates = [...new Set([...primaryUpcomingDates, ...customUpcomingDates])].sort();
  const scheduleDateTimes = hasCustomGroupSchedule
    ? mergeStoredTrainingDateTimes(scheduledCustomGroups, upcomingDates)
    : normalizeStoredTrainingDateTimes(
        hasCoachGroupSchedule
          ? primaryCoachGroup!.trainingDateTimes
          : isCustomGroupMode
            ? null
            : trainingGroupOverride?.trainingDateTimes ??
              groupSchedule?.trainingDateTimes ??
              card.player.club.trainingDateTimes,
        upcomingDates,
      );
  const scheduleFallbackTime = safeNormalizeTrainingTime(
    hasCoachGroupSchedule
      ? primaryCoachGroup!.trainingTime
      : hasCustomGroupSchedule
        ? primaryCustomGroup?.trainingTime
      : isCustomGroupMode
        ? null
        : trainingGroupOverride?.trainingTime ??
          groupSchedule?.trainingTime ??
          card.player.club.trainingTime ??
          null,
  );
  const scheduleDurationMinutes =
    hasCoachGroupSchedule
      ? primaryCoachGroup!.trainingDurationMinutes
      : hasCustomGroupSchedule
        ? primaryCustomGroup?.trainingDurationMinutes ?? card.player.club.trainingDurationMinutes
      : isCustomGroupMode
        ? card.player.club.trainingDurationMinutes
        : trainingGroupOverride?.trainingDurationMinutes ??
          groupSchedule?.trainingDurationMinutes ??
          card.player.club.trainingDurationMinutes;

  const scheduleFieldSource = hasCoachGroupSchedule
    ? primaryCoachGroup!
    : hasCustomGroupSchedule
      ? primaryCustomGroup!
    : isCustomGroupMode
      ? card.player.club
      : trainingGroupOverride ?? groupSchedule ?? card.player.club;

  return {
    cardCode: card.cardCode,
    playerId: card.playerId,
    playerName: card.player.fullName,
    clubId: card.player.clubId,
    clubSports: card.player.club.sports,
    requiresCheckIn: trainingRequiresCheckIn(card.player.club.paymentWorkflow),
    playerTeamGroup: card.player.teamGroup,
    playerCustomGroupIds: card.player.customTrainingGroups.map((g) => g.group.id),
    schedule2CustomGroups: isCustomGroupMode ? card.player.customTrainingGroups.map((g) => g.group) : [],
    playerCoachGroupIds: card.player.coachGroups.map((g) => g.id),
    activeScheduleScopeKey: hasCustomGroupSchedule || hasCoachGroupSchedule
      ? null
      : trainingGroupOverride
        ? `training_group:${trainingGroupOverride.id}`
        : card.player.teamGroup !== null && groupSchedule
          ? `team_group:${card.player.teamGroup}`
          : "club",
    scheduledCoachGroups,
    scheduledCustomGroups,
    hasCoachGroupSchedule,
    hasCustomGroupSchedule,
    trainingWeekdays,
    trainingWindowDays,
    upcomingDates,
    customUpcomingDates,
    customDatesByGroup,
    trainingDateTimes: scheduleDateTimes,
    fallbackTrainingTime: scheduleFallbackTime,
    trainingDurationMinutes: scheduleDurationMinutes,
    scheduleFieldId: scheduleFieldSource.trainingFieldId ?? null,
    scheduleFieldPieceIds: scheduleFieldSource.trainingFieldPieceIds ?? [],
    scheduleFieldSelections: scheduleFieldSource.trainingFieldSelections,
  };
}

function resolveFieldSelectionsForDate(
  fieldId: string | null,
  fieldPieceIds: string[],
  fieldSelections: unknown,
  date: string,
): { fieldId: string | null; fieldPieceIds: string[] } {
  if (fieldSelections && typeof fieldSelections === "object" && !Array.isArray(fieldSelections)) {
    const sel = (fieldSelections as Record<string, unknown>)[date];
    if (sel && typeof sel === "object" && !Array.isArray(sel)) {
      const s = sel as Record<string, unknown>;
      const id = typeof s.trainingFieldId === "string" && s.trainingFieldId.trim() ? s.trainingFieldId.trim() : null;
      const pieces = Array.isArray(s.trainingFieldPieceIds)
        ? (s.trainingFieldPieceIds as unknown[]).map((p) => String(p ?? "").trim()).filter(Boolean)
        : [];
      return { fieldId: id, fieldPieceIds: pieces };
    }
  }
  return { fieldId, fieldPieceIds };
}

type LimitedEventComputed = {
  scopeKey: string;
  id: string;
  maxSpots: number;
  isRegistered: boolean;
  isConfirmed: boolean;
  waitlistPosition: number | null;
  spotsRemaining: number;
};

type SessionItem = {
  id?: string;
  groupName?: string;
  optedOut?: boolean;
  optOutReasonCode?: string | null;
  optOutReasonText?: string | null;
  scopeKey: string;
  note: string;
  trainingTime: string;
  trainingDurationMinutes: number;
  trainingFieldName: string | null;
  trainingFieldType: string | null;
  trainingFieldPieces: string[];
  trainingFieldPieceNames: string[];
  limitedEvent: Omit<LimitedEventComputed, "scopeKey"> | null;
};

function buildGroupSession(
  group: CoachGroupSchedule,
  scopeKey: string,
  date: string,
  limitedEventsForDate: LimitedEventComputed[],
  fieldById: Map<string, { id: string; name: string; fieldType: string; pieces: { id: string; name: string }[] }>,
  noteByScopeDate: Map<string, string>,
): SessionItem {
  const groupDateTimes = normalizeStoredTrainingDateTimes(group.trainingDateTimes, group.trainingDates);
  const trainingTime = groupDateTimes[date] ?? safeNormalizeTrainingTime(group.trainingTime) ?? "";
  const sel = resolveFieldSelectionsForDate(
    group.trainingFieldId, group.trainingFieldPieceIds, group.trainingFieldSelections, date,
  );
  const field = sel.fieldId ? fieldById.get(sel.fieldId) : null;
  const allPieceNames = field?.pieces.map((p) => p.name) ?? [];
  const selectedPieceNames =
    field && sel.fieldPieceIds.length > 0
      ? sel.fieldPieceIds
          .map((pid) => field.pieces.find((p) => p.id === pid)?.name)
          .filter((n): n is string => Boolean(n))
      : [];
  const leRow = limitedEventsForDate.find((e) => e.scopeKey === scopeKey);
  const limitedEvent = leRow
    ? { id: leRow.id, maxSpots: leRow.maxSpots, isRegistered: leRow.isRegistered, isConfirmed: leRow.isConfirmed, waitlistPosition: leRow.waitlistPosition, spotsRemaining: leRow.spotsRemaining }
    : null;
  const note = noteByScopeDate.get(`${scopeKey}:${date}`) ?? noteByScopeDate.get(`club:${date}`) ?? "";
  return {
    scopeKey,
    groupName: group.name,
    note,
    trainingTime,
    trainingDurationMinutes: group.trainingDurationMinutes,
    trainingFieldName: field?.name ?? null,
    trainingFieldType: field?.fieldType ?? null,
    trainingFieldPieces: allPieceNames,
    trainingFieldPieceNames: selectedPieceNames,
    limitedEvent,
  };
}

function hasAnyStoredFieldSelection(fieldSelections: unknown) {
  if (!fieldSelections || typeof fieldSelections !== "object" || Array.isArray(fieldSelections)) {
    return false;
  }

  return Object.values(fieldSelections as Record<string, unknown>).some((rawSelection) => {
    if (!rawSelection || typeof rawSelection !== "object" || Array.isArray(rawSelection)) {
      return false;
    }
    const selection = rawSelection as Record<string, unknown>;
    return typeof selection.trainingFieldId === "string" && selection.trainingFieldId.trim().length > 0;
  });
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ cardCode: string }> },
) {
  const { cardCode } = await params;
  const context = await getMemberTrainingContext(cardCode);

  if (!context) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  const today = getTodayIsoDateInTimeZone(FIXED_TIME_ZONE);
  const end = isoDateToUtcMidnight(today);
  end.setUTCDate(end.getUTCDate() + TRAINING_SELECTION_WINDOW_DAYS);
  const customOccurrences = context.schedule2CustomGroups.length ? (await prisma.trainingSession.findMany({
    where: {
      clubId: context.clubId, scopeType: "customGroup", occurrenceKey: { not: "" },
      scopeId: { in: context.schedule2CustomGroups.map((group) => group.id) },
      status: "scheduled", removedFromSchedule: false,
      trainingDate: { gte: isoDateToUtcMidnight(today), lt: end },
    },
    include: { players: { where: { playerId: context.playerId } } },
  })).filter((row) => row.occurrenceKey === row.id) : [];
  const scheduledDates = [...new Set([
    ...context.upcomingDates, ...customOccurrences.map((row) => utcDateToIsoDate(row.trainingDate)),
  ])].sort();
  if (scheduledDates.length === 0) {
    return NextResponse.json({
      clubId: context.clubId,
      cardCode: context.cardCode,
      trainingWeekdays: context.trainingWeekdays,
      trainingWindowDays: context.trainingWindowDays,
      dates: [],
    });
  }

  const trainingDatesAsUtc = scheduledDates.map((value) => isoDateToUtcMidnight(value));

  // Build scope keys for this player to match limited training events
  const playerScopeKeys: string[] = [];
  if (context.playerTeamGroup !== null) {
    playerScopeKeys.push(`team_group:${context.playerTeamGroup}`);
  }
  for (const cgId of context.playerCustomGroupIds) {
    playerScopeKeys.push(`custom_group:${cgId}`);
  }
  for (const coachGId of context.playerCoachGroupIds) {
    playerScopeKeys.push(`coach_group:${coachGId}`);
  }
  if (context.activeScheduleScopeKey) {
    playerScopeKeys.push(context.activeScheduleScopeKey);
  }
  playerScopeKeys.push("club");
  const uniquePlayerScopeKeys = Array.from(new Set(playerScopeKeys));

  const [optOutRows, noteRows, legacySessionRows, cancelledSessionRows, limitedEventRows] = await Promise.all([
    prisma.trainingOptOut.findMany({
      where: {
        playerId: context.playerId,
        trainingDate: {
          in: trainingDatesAsUtc,
        },
      },
      select: {
        trainingDate: true,
        reasonCode: true,
        reasonText: true,
      },
    }),
    prisma.trainingNote.findMany({
      where: {
        clubId: context.clubId,
        trainingDate: {
          in: trainingDatesAsUtc,
        },
        OR: [
          { scopeKey: "club" },
          ...(uniquePlayerScopeKeys.length > 0 ? [{ scopeKey: { in: uniquePlayerScopeKeys } }] : []),
        ],
      },
      select: {
        trainingDate: true,
        note: true,
        scopeKey: true,
      },
      orderBy: { scopeKey: "asc" },
    }),
    prisma.trainingSession.findMany({
      where: {
        clubId: context.clubId,
        NOT: { scopeType: "customGroup", occurrenceKey: { not: "" } },
        status: {
          not: "cancelled",
        },
        trainingDate: {
          in: trainingDatesAsUtc,
        },
        OR: [
          { players: { some: { playerId: context.playerId } } },
          { scopeType: "coachGroup", scopeId: { in: context.playerCoachGroupIds } },
        ],
      },
      select: {
        id: true,
        createdAt: true,
        scopeKey: true,
        scopeType: true,
        scopeId: true,
        note: true,
        players: { where: { playerId: context.playerId }, select: { present: true, reasonCode: true, reasonText: true, attendanceRecorded: true } },
        trainingDate: true,
        trainingTime: true,
        trainingDurationMinutes: true,
        trainingFieldId: true,
        trainingFieldPieceIds: true,
      },
    }),
    prisma.trainingSession.findMany({
      where: {
        clubId: context.clubId,
        status: "cancelled",
        trainingDate: {
          in: trainingDatesAsUtc,
        },
        scopeKey: {
          in: uniquePlayerScopeKeys,
        },
      },
      select: {
        scopeKey: true,
        trainingDate: true,
      },
    }),
    uniquePlayerScopeKeys.length > 0
      ? prisma.limitedTrainingEvent.findMany({
          where: {
            clubId: context.clubId,
            OR: [
              { scopeKey: { in: [...uniquePlayerScopeKeys, ...customOccurrences.map((row) => row.scopeKey)] } },
              ...context.playerCoachGroupIds.map((id) => ({ scopeKey: { startsWith: `coach_group:${id}:session:` } })),
            ],
            trainingDate: { in: trainingDatesAsUtc },
          },
          select: {
            id: true,
            scopeKey: true,
            trainingDate: true,
            maxSpots: true,
            registrations: {
              select: { playerId: true },
              orderBy: { registeredAt: "asc" },
            },
          },
        })
      : Promise.resolve([]),
  ]);

  const sessionRows = [...legacySessionRows, ...customOccurrences];
  const sessionByDate = new Map(legacySessionRows.map((session) => [utcDateToIsoDate(session.trainingDate), session]));
  const cancelledSet = new Set(
    cancelledSessionRows.map((session) => `${session.scopeKey}|${utcDateToIsoDate(session.trainingDate)}`),
  );
  const limitedEventsByDate = new Map<string, LimitedEventComputed[]>();
  for (const e of limitedEventRows) {
    const dateKey = utcDateToIsoDate(e.trainingDate);
    const totalCount = e.registrations.length;
    const playerIndex = e.registrations.findIndex((r) => r.playerId === context.playerId);
    const position = playerIndex >= 0 ? playerIndex + 1 : null;
    const isRegistered = position !== null;
    const isConfirmed = isRegistered && position <= e.maxSpots;
    const waitlistPosition = isRegistered && !isConfirmed ? position - e.maxSpots : null;
    const spotsRemaining = Math.max(0, e.maxSpots - totalCount);
    const arr = limitedEventsByDate.get(dateKey) ?? [];
    arr.push({ scopeKey: e.scopeKey, id: e.id, maxSpots: e.maxSpots, isRegistered, isConfirmed, waitlistPosition, spotsRemaining });
    limitedEventsByDate.set(dateKey, arr);
  }
  const hasSessionFieldSelection = sessionRows.some((session) => Boolean(session.trainingFieldId));
  const hasAnyCoachGroupField = context.scheduledCoachGroups.some(
    (g) => Boolean(g.trainingFieldId) || hasAnyStoredFieldSelection(g.trainingFieldSelections),
  );
  const hasAnyCustomGroupField = context.scheduledCustomGroups.some(
    (g) => Boolean(g.trainingFieldId) || hasAnyStoredFieldSelection(g.trainingFieldSelections),
  );
  const clubFields =
    context.scheduleFieldId || hasAnyStoredFieldSelection(context.scheduleFieldSelections) || hasSessionFieldSelection || hasAnyCoachGroupField || hasAnyCustomGroupField
      ? await prisma.field.findMany({
          where: { clubId: context.clubId },
          select: {
            id: true,
            name: true,
            fieldType: true,
            pieces: {
              select: { id: true, name: true },
              orderBy: { sortOrder: "asc" },
            },
          },
        })
      : [];

  const fieldById = new Map(clubFields.map((f) => [f.id, f]));

  const optedOutByDate = new Map(
    optOutRows.map((item) => [
      utcDateToIsoDate(item.trainingDate),
      {
        reasonCode: item.reasonCode,
        reasonText: item.reasonText,
      },
    ] as const),
  );
  const noteByScopeDate = new Map<string, string>();
  const noteByDate = new Map<string, string>();
  for (const item of noteRows) {
    const date = utcDateToIsoDate(item.trainingDate);
    const note = item.note?.trim() ?? "";
    if (!note) continue;
    noteByScopeDate.set(`${item.scopeKey}:${date}`, note);
    const existing = noteByDate.get(date);
    if (!existing || item.scopeKey !== "club") {
      noteByDate.set(date, note);
    }
  }

  return NextResponse.json({
    clubId: context.clubId,
    clubSports: context.clubSports,
    cardCode: context.cardCode,
    trainingWeekdays: context.trainingWeekdays,
    trainingWindowDays: context.trainingWindowDays,
    dates: scheduledDates.flatMap((date) => {
      const weekday = getWeekdayMondayFirst(date, FIXED_TIME_ZONE);
      const limitedEventsForDate = limitedEventsByDate.get(date) ?? [];

      let sessions: SessionItem[] = [];

      if (context.hasCoachGroupSchedule) {
        sessions = sessionRows.filter((s) => s.scopeType === "coachGroup" && utcDateToIsoDate(s.trainingDate) === date && s.scopeId && context.playerCoachGroupIds.includes(s.scopeId)).map((s) => {
          const field = s.trainingFieldId ? fieldById.get(s.trainingFieldId) : null;
          const attendance = s.players[0];
          const original = sessionRows.filter((row) => row.scopeKey === s.scopeKey && utcDateToIsoDate(row.trainingDate) === date).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
          const limited = limitedEventsForDate.find((e) => e.scopeKey === `${s.scopeKey}:session:${s.id}`) ?? (original?.id === s.id ? limitedEventsForDate.find((e) => e.scopeKey === s.scopeKey) : null);
          return { id: s.id, scopeKey: s.scopeKey, groupName: context.scheduledCoachGroups.find((g) => g.id === s.scopeId)?.name, note: s.note ?? "", trainingTime: s.trainingTime ?? "", trainingDurationMinutes: s.trainingDurationMinutes,
            trainingFieldName: field?.name ?? null, trainingFieldType: field?.fieldType ?? null, trainingFieldPieces: field?.pieces.map((p) => p.name) ?? [], trainingFieldPieceNames: field?.pieces.filter((p) => s.trainingFieldPieceIds.includes(p.id)).map((p) => p.name) ?? [],
            optedOut: attendance ? !attendance.present : context.requiresCheckIn, optOutReasonCode: attendance?.reasonCode ?? null, optOutReasonText: attendance?.reasonText ?? null, limitedEvent: limited ? { id: limited.id, maxSpots: limited.maxSpots, isRegistered: limited.isRegistered, isConfirmed: limited.isConfirmed, waitlistPosition: limited.waitlistPosition, spotsRemaining: limited.spotsRemaining } : null };
        });
      }
      if (context.hasCustomGroupSchedule) {
        const matchingGroups = context.scheduledCustomGroups.filter(
          (g) =>
            context.customDatesByGroup.get(g.id)?.includes(date) &&
            !cancelledSet.has(`custom_group:${g.id}|${date}`),
        );
        sessions.push(...matchingGroups.map((g) => ({
          ...buildGroupSession(g, `custom_group:${g.id}`, date, limitedEventsForDate, fieldById, noteByScopeDate),
          ...(() => {
            const stored = sessionRows.find((s) => s.scopeKey === `custom_group:${g.id}` && utcDateToIsoDate(s.trainingDate) === date);
            const row = stored?.players[0];
            const attendance = context.requiresCheckIn || row?.attendanceRecorded ? row : undefined;
            return {
              id: stored?.id,
              trainingDurationMinutes: stored?.trainingDurationMinutes ?? g.trainingDurationMinutes,
              optedOut: attendance ? !attendance.present : optedOutByDate.has(date),
              optOutReasonCode: attendance ? attendance.reasonCode : optedOutByDate.get(date)?.reasonCode ?? null,
              optOutReasonText: attendance ? attendance.reasonText : optedOutByDate.get(date)?.reasonText ?? null,
            };
          })(),
        })));
      } else if (!context.hasCoachGroupSchedule && context.upcomingDates.includes(date)) {
        const singleScopeKey = context.activeScheduleScopeKey ?? (context.playerTeamGroup !== null ? `team_group:${context.playerTeamGroup}` : "club");
        const cancelled = cancelledSet.has(`${singleScopeKey}|${date}`) || cancelledSet.has(`club|${date}`);
        const session = sessionByDate.get(date);
        const scheduleFieldSelection = resolveFieldSelectionsForDate(
          context.scheduleFieldId, context.scheduleFieldPieceIds, context.scheduleFieldSelections, date,
        );
        const fieldId = session?.trainingFieldId ?? scheduleFieldSelection.fieldId;
        const fieldPieceIds = session?.trainingFieldPieceIds ?? scheduleFieldSelection.fieldPieceIds;
        const field = fieldId ? fieldById.get(fieldId) : null;
        const allPieceNames = field?.pieces.map((p) => p.name) ?? [];
        const selectedPieceNames =
          field && fieldPieceIds.length > 0
            ? fieldPieceIds.map((pid) => field.pieces.find((p) => p.id === pid)?.name).filter((n): n is string => Boolean(n))
            : [];
        const leRow = limitedEventsForDate[0] ?? null;
        if (!cancelled) sessions = [
          {
            id: session?.id,
            scopeKey: singleScopeKey === "club" ? "" : singleScopeKey,
            optedOut: (context.requiresCheckIn || session?.players[0]?.attendanceRecorded) && session?.players[0] ? !session.players[0].present : optedOutByDate.has(date),
            optOutReasonCode: (context.requiresCheckIn || session?.players[0]?.attendanceRecorded) && session?.players[0] ? session.players[0].reasonCode : optedOutByDate.get(date)?.reasonCode ?? null,
            optOutReasonText: (context.requiresCheckIn || session?.players[0]?.attendanceRecorded) && session?.players[0] ? session.players[0].reasonText : optedOutByDate.get(date)?.reasonText ?? null,
            note: noteByScopeDate.get(`${singleScopeKey}:${date}`) ?? noteByScopeDate.get(`club:${date}`) ?? "",
            trainingTime: session?.trainingTime ?? context.trainingDateTimes[date] ?? context.fallbackTrainingTime ?? "",
            trainingDurationMinutes: session?.trainingDurationMinutes ?? context.trainingDurationMinutes,
            trainingFieldName: field?.name ?? null,
            trainingFieldType: field?.fieldType ?? null,
            trainingFieldPieces: allPieceNames,
            trainingFieldPieceNames: selectedPieceNames,
            limitedEvent: leRow
              ? { id: leRow.id, maxSpots: leRow.maxSpots, isRegistered: leRow.isRegistered, isConfirmed: leRow.isConfirmed, waitlistPosition: leRow.waitlistPosition, spotsRemaining: leRow.spotsRemaining }
              : null,
          },
        ];
      }

      for (const row of customOccurrences) {
        if (utcDateToIsoDate(row.trainingDate) !== date) continue;
        const attendance = row.players[0];
        if (row.rosterLockedAt && !attendance) continue;
        const field = row.trainingFieldId ? fieldById.get(row.trainingFieldId) : null;
        const limited = limitedEventsForDate.find((event) => event.scopeKey === row.scopeKey);
        sessions.push({
          id: row.id, scopeKey: row.scopeKey,
          groupName: context.schedule2CustomGroups.find((group) => group.id === row.scopeId)?.name,
          note: row.note ?? "", trainingTime: row.trainingTime ?? "",
          trainingDurationMinutes: row.trainingDurationMinutes,
          trainingFieldName: field?.name ?? null, trainingFieldType: field?.fieldType ?? null,
          trainingFieldPieces: field?.pieces.map((piece) => piece.name) ?? [],
          trainingFieldPieceNames: field?.pieces.filter((piece) => row.trainingFieldPieceIds.includes(piece.id)).map((piece) => piece.name) ?? [],
          optedOut: attendance ? !attendance.present : context.requiresCheckIn || Boolean(limited && !limited.isConfirmed),
          optOutReasonCode: attendance?.reasonCode ?? null, optOutReasonText: attendance?.reasonText ?? null,
          limitedEvent: limited ?? null,
        });
      }

      if (sessions.length === 0) {
        return [];
      }

      if (sessions.length > 1) {
        sessions.sort((a, b) => (a.trainingTime || "").localeCompare(b.trainingTime || ""));
      }

      const firstSession = sessions[0]!;
      return [{
        date,
        weekday,
        optedOut: sessions.every((s) => s.optedOut),
        optOutReasonCode: optedOutByDate.get(date)?.reasonCode ?? null,
        optOutReasonText: optedOutByDate.get(date)?.reasonText ?? null,
        note: context.hasCoachGroupSchedule ? sessions.filter((s) => s.note).map((s) => `${s.trainingTime} · ${s.note}`).join("\n") : noteByDate.get(date) ?? "",
        // Top-level fields kept for backward compatibility (first session's values):
        trainingTime: firstSession.trainingTime,
        trainingDurationMinutes: firstSession.trainingDurationMinutes,
        trainingFieldName: firstSession.trainingFieldName,
        trainingFieldType: firstSession.trainingFieldType,
        trainingFieldPieces: firstSession.trainingFieldPieces,
        trainingFieldPieceNames: firstSession.trainingFieldPieceNames,
        limitedEvent: firstSession.limitedEvent,
        sessions,
      }];
    }),
  });
}

async function updateMemberSessionAttendance(context: NonNullable<Awaited<ReturnType<typeof getMemberTrainingContext>>>, body: Record<string, unknown>, optedOut: boolean) {
  let id = String(body.trainingSessionId ?? "");
  const scopeKey = String(body.trainingScopeKey ?? "");
  const selectedDate = String(body.trainingDate ?? "");
  const validCustomTarget = scopeKey.startsWith("custom_group:") && /^[0-9a-f-]{36}$/i.test(scopeKey.slice(13)) && isIsoDate(selectedDate) && context.upcomingDates.includes(selectedDate);
  if (id ? !/^[0-9a-f-]{36}$/i.test(id) : !validCustomTarget) return NextResponse.json({ error: "Select an individual training" }, { status: 400 });
  const reason = optedOut ? parseOptOutReason(body.reasonCode, body.reasonText) : { code: null, text: null };
  if ("error" in reason) return NextResponse.json({ error: reason.error }, { status: 400 });
  const attendance = { present: !optedOut, reasonCode: reason.code, reasonText: reason.text, attendanceRecorded: true };
  const result = await prisma.$transaction(async (tx) => {
    let customSession = null;
    if (!id) {
      // Match schedule writers' club lock, then recheck membership and the schedule.
      await tx.$queryRaw`SELECT id FROM clubs WHERE id = ${context.clubId}::uuid FOR UPDATE`;
      const group = await tx.clubCustomTrainingGroup.findFirst({ where: { id: scopeKey.slice(13), clubId: context.clubId, players: { some: { playerId: context.playerId } } } });
      if (!group || !(group.trainingDates.includes(selectedDate) || (!group.trainingDates.length && group.trainingWeekdays.includes(getWeekdayMondayFirst(selectedDate, FIXED_TIME_ZONE)))) || selectedDate < getTodayIsoDateInTimeZone(FIXED_TIME_ZONE)) {
        return { error: "Training not found", status: 404 } as const;
      }
      const field = resolveFieldSelectionsForDate(group.trainingFieldId, group.trainingFieldPieceIds, group.trainingFieldSelections, selectedDate);
      const times = group.trainingDateTimes as Record<string, string> | null;
      customSession = await tx.trainingSession.upsert({
        where: { clubId_scopeKey_trainingDate: { clubId: context.clubId, scopeKey, trainingDate: isoDateToUtcMidnight(selectedDate), occurrenceKey: "" } },
        update: {},
        create: { clubId: context.clubId, scopeKey, scopeType: "customGroup", scopeId: group.id, trainingDate: isoDateToUtcMidnight(selectedDate), trainingTime: times?.[selectedDate] ?? group.trainingTime, trainingDurationMinutes: group.trainingDurationMinutes, trainingFieldId: field.fieldId, trainingFieldPieceIds: field.fieldPieceIds },
        include: { players: { where: { playerId: context.playerId }, select: { playerId: true } } },
      });
      if (customSession.status !== "scheduled" || customSession.removedFromSchedule) return { error: "Training not found", status: 404 } as const;
      id = customSession.id;
    }
    // Serialize with schedule corrections before deciding whether enrollment is allowed.
    await tx.$queryRaw`SELECT id FROM training_sessions WHERE id = ${id}::uuid FOR UPDATE`;
    const row = customSession ?? await tx.trainingSession.findFirst({
      where: {
        id, clubId: context.clubId, status: "scheduled",
        trainingDate: { gte: isoDateToUtcMidnight(getTodayIsoDateInTimeZone(FIXED_TIME_ZONE)) },
        OR: [
          { scopeType: "coachGroup", scopeId: { in: context.playerCoachGroupIds } },
          { scopeType: { not: "coachGroup" }, occurrenceKey: "", players: { some: { playerId: context.playerId } } },
          { scopeType: "customGroup", occurrenceKey: id, scopeId: { in: context.schedule2CustomGroups.map((group) => group.id) }, removedFromSchedule: false },
        ],
      },
      include: { players: { where: { playerId: context.playerId }, select: { playerId: true } } },
    });
    if (!row) return { error: "Training not found", status: 404 } as const;
    if (row.rosterLockedAt && !row.players.some((player) => player.playerId === context.playerId)) return { error: "Не можете да променяте присъствието си за тази тренировка.", status: 403 } as const;
    if (row.scopeType === "customGroup" && row.occurrenceKey) {
      const limited = await tx.limitedTrainingEvent.findUnique({
        where: { clubId_scopeKey_trainingDate: { clubId: context.clubId, scopeKey: row.scopeKey, trainingDate: row.trainingDate } },
        select: { id: true },
      });
      if (limited) return { error: "Променете записването си за тази тренировка от списъка с места.", status: 403 } as const;
      if (!row.rosterLockedAt) {
        const member = await tx.player.findFirst({
          where: { id: context.playerId, clubId: context.clubId, isActive: true, customTrainingGroups: { some: { groupId: row.scopeId! } } },
          select: { createdAt: true, attendanceStartedAt: true, attendanceMemberships: true },
        });
        if (!member || !isEligibleForMembership(member, utcDateToIsoDate(row.trainingDate), row.trainingTime, row.scopeKey)) {
          return { error: "Не можете да променяте присъствието си за тази тренировка.", status: 403 } as const;
        }
      }
    }
    if (customSession && !row.rosterLockedAt) {
      const members = await getExpectedPlayersForScope(tx, context.clubId, { type: "customGroup", id: row.scopeId! });
      const date = utcDateToIsoDate(row.trainingDate);
      const eligible = members.filter((member) => isEligibleForMembership(member, date, row.trainingTime, row.scopeKey));
      const optOuts = await tx.trainingOptOut.findMany({ where: { playerId: { in: eligible.map((member) => member.id) }, trainingDate: row.trainingDate } });
      const optOutByPlayer = new Map(optOuts.map((optOut) => [optOut.playerId, optOut]));
      await tx.trainingSessionPlayer.createMany({
        data: eligible.map((member) => {
          const optOut = optOutByPlayer.get(member.id);
          return { trainingSessionId: row.id, playerId: member.id, playerName: member.fullName, teamGroup: member.teamGroup, present: !context.requiresCheckIn && !optOut, reasonCode: optOut?.reasonCode ?? null, reasonText: optOut?.reasonText ?? null };
        }),
        skipDuplicates: true,
      });
    }
    await tx.trainingSessionPlayer.upsert({ where: { trainingSessionId_playerId: { trainingSessionId: id, playerId: context.playerId } }, update: attendance, create: { trainingSessionId: id, playerId: context.playerId, playerName: context.playerName, teamGroup: context.playerTeamGroup, ...attendance } });
    return { row };
  });
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
  const { row } = result;
  const date = utcDateToIsoDate(row.trainingDate);
  let coachGroupId: string | null;
  if (row.scopeType === "coachGroup") {
    coachGroupId = row.scopeId;
  } else if (row.scopeType === "customGroup" && row.occurrenceKey) {
    coachGroupId = context.schedule2CustomGroups.find((group) => group.id === row.scopeId)?.coachGroupId ?? null;
  } else {
    coachGroupId = resolveNotificationCoachGroupForDate({
      customGroups: context.scheduledCustomGroups.filter((group) => row.scopeKey === `custom_group:${group.id}`),
      coachGroups: context.scheduledCoachGroups,
      date,
      weekday: getWeekdayMondayFirst(date, FIXED_TIME_ZONE),
    });
  }
  const payload = buildCoachAttendancePayload({ clubId: context.clubId, playerName: context.playerName, trainingDate: date, optedOut, optOutReasonCode: reason.code, optOutReasonText: reason.text, coachGroupId });
  payload.body += ` · ${row.trainingTime ?? ""}`;
  payload.tag = `training-attendance-${id}-${context.playerId}`;
  await Promise.allSettled([
    saveAdminNotificationHistory({ clubId: context.clubId, playerId: context.playerId, coachGroupId, type: "training_attendance", payload }),
    sendPushToClubAdmins(context.clubId, payload, coachGroupId),
  ]);
  publishTrainingAttendanceUpdated(context.clubId, date);
  return NextResponse.json({ success: true, trainingSessionId: id, optedOut });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ cardCode: string }> },
) {
  const { cardCode } = await params;
  const context = await getMemberTrainingContext(cardCode);

  if (!context) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => ({}));
  if (body.trainingSessionId || body.trainingScopeKey || (context.hasCoachGroupSchedule && !context.customUpcomingDates.includes(String(body.trainingDate ?? "")))) return updateMemberSessionAttendance(context, body, true);
  const trainingDate = String((body as { trainingDate?: unknown }).trainingDate ?? "").trim();
  if (context.scheduledCustomGroups.filter((group) => group.trainingDates.includes(trainingDate) || (isIsoDate(trainingDate) && group.trainingWeekdays.includes(getWeekdayMondayFirst(trainingDate, FIXED_TIME_ZONE)))).length > 1) {
    return NextResponse.json({ error: "Select an individual training" }, { status: 400 });
  }

  const parsedReason = parseOptOutReason(
    (body as { reasonCode?: unknown }).reasonCode,
    (body as { reasonText?: unknown }).reasonText,
  );

  if (!isIsoDate(trainingDate)) {
    return NextResponse.json({ error: "Invalid trainingDate" }, { status: 400 });
  }
  if (!context.upcomingDates.includes(trainingDate)) {
    return NextResponse.json({ error: "Date is outside configured training window" }, { status: 400 });
  }
  if ("error" in parsedReason) {
    return NextResponse.json({ error: parsedReason.error }, { status: 400 });
  }

  await prisma.$transaction(async (tx) => {
    await tx.trainingOptOut.upsert({
      where: {
        playerId_trainingDate: {
          playerId: context.playerId,
          trainingDate: isoDateToUtcMidnight(trainingDate),
        },
      },
      update: {
        reasonCode: parsedReason.code,
        reasonText: parsedReason.text,
      },
      create: {
        playerId: context.playerId,
        trainingDate: isoDateToUtcMidnight(trainingDate),
        reasonCode: parsedReason.code,
        reasonText: parsedReason.text,
      },
    });
    await updateTrainingSessionPlayerAttendance({
      tx,
      clubId: context.clubId,
      playerId: context.playerId,
      trainingDate,
      optedOut: true,
      reasonCode: parsedReason.code,
      reasonText: parsedReason.text,
    });
  });

  const optOutWeekday = getWeekdayMondayFirst(trainingDate, FIXED_TIME_ZONE);
  const optOutCoachGroupId = resolveNotificationCoachGroupForDate({
    customGroups: context.scheduledCustomGroups,
    coachGroups: context.scheduledCoachGroups,
    date: trainingDate,
    weekday: optOutWeekday,
  });

  let coachPush: PushResult = { total: 0, sent: 0, failed: 0, deactivated: 0 };
  const coachPayload = buildCoachAttendancePayload({
    clubId: context.clubId,
    playerName: context.playerName,
    trainingDate,
    optedOut: true,
    optOutReasonCode: parsedReason.code,
    optOutReasonText: parsedReason.text,
    coachGroupId: optOutCoachGroupId,
  });

  const history = { historySaved: 0, historySkipped: 0, historyFailed: 0 };
  try {
    const saved = await saveAdminNotificationHistory({
      clubId: context.clubId,
      playerId: context.playerId,
      coachGroupId: optOutCoachGroupId,
      type: "training_attendance",
      payload: coachPayload,
    });
    history.historySaved = saved ? 1 : 0;
    history.historySkipped = saved ? 0 : 1;
  } catch (error) {
    history.historyFailed = 1;
    console.error("Coach attendance history save error (opt-out):", error);
  }

  try {
    coachPush = await sendPushToClubAdmins(context.clubId, coachPayload, optOutCoachGroupId);
    if (coachPush.deliveryDisabled) Object.assign(coachPush, history);
  } catch (error) {
    if (!deliveryAllowed("web-push")) coachPush = suppressedPushResult(null, history);
    else console.error("Coach attendance push send error (opt-out):", error);
  }
  publishTrainingAttendanceUpdated(context.clubId, trainingDate);

  return NextResponse.json({
    success: true,
    trainingDate,
    optedOut: true,
    reasonCode: parsedReason.code,
    reasonText: parsedReason.text,
    coachPush,
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ cardCode: string }> },
) {
  const { cardCode } = await params;
  const context = await getMemberTrainingContext(cardCode);

  if (!context) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }
  if (context.requiresCheckIn) {
    return NextResponse.json({ error: "Присъствието се отчита от треньор чрез чекиране на тренировка." }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  if (body.trainingSessionId || body.trainingScopeKey || (context.hasCoachGroupSchedule && !context.customUpcomingDates.includes(String(body.trainingDate ?? "")))) return updateMemberSessionAttendance(context, body, false);
  const trainingDate = String((body as { trainingDate?: unknown }).trainingDate ?? "").trim();
  if (context.scheduledCustomGroups.filter((group) => group.trainingDates.includes(trainingDate) || (isIsoDate(trainingDate) && group.trainingWeekdays.includes(getWeekdayMondayFirst(trainingDate, FIXED_TIME_ZONE)))).length > 1) {
    return NextResponse.json({ error: "Select an individual training" }, { status: 400 });
  }


  if (!isIsoDate(trainingDate)) {
    return NextResponse.json({ error: "Invalid trainingDate" }, { status: 400 });
  }

  await prisma.$transaction(async (tx) => {
    await tx.trainingOptOut.deleteMany({
      where: {
        playerId: context.playerId,
        trainingDate: isoDateToUtcMidnight(trainingDate),
      },
    });
    await updateTrainingSessionPlayerAttendance({
      tx,
      clubId: context.clubId,
      playerId: context.playerId,
      trainingDate,
      optedOut: false,
    });
  });

  const optInWeekday = getWeekdayMondayFirst(trainingDate, FIXED_TIME_ZONE);
  const optInCoachGroupId = resolveNotificationCoachGroupForDate({
    customGroups: context.scheduledCustomGroups,
    coachGroups: context.scheduledCoachGroups,
    date: trainingDate,
    weekday: optInWeekday,
  });

  let coachPush: PushResult = { total: 0, sent: 0, failed: 0, deactivated: 0 };
  const coachPayload = buildCoachAttendancePayload({
    clubId: context.clubId,
    playerName: context.playerName,
    trainingDate,
    optedOut: false,
    coachGroupId: optInCoachGroupId,
  });

  const history = { historySaved: 0, historySkipped: 0, historyFailed: 0 };
  try {
    const saved = await saveAdminNotificationHistory({
      clubId: context.clubId,
      playerId: context.playerId,
      coachGroupId: optInCoachGroupId,
      type: "training_attendance",
      payload: coachPayload,
    });
    history.historySaved = saved ? 1 : 0;
    history.historySkipped = saved ? 0 : 1;
  } catch (error) {
    history.historyFailed = 1;
    console.error("Coach attendance history save error (opt-in):", error);
  }

  try {
    coachPush = await sendPushToClubAdmins(context.clubId, coachPayload, optInCoachGroupId);
    if (coachPush.deliveryDisabled) Object.assign(coachPush, history);
  } catch (error) {
    if (!deliveryAllowed("web-push")) coachPush = suppressedPushResult(null, history);
    else console.error("Coach attendance push send error (opt-in):", error);
  }
  publishTrainingAttendanceUpdated(context.clubId, trainingDate);

  return NextResponse.json({ success: true, trainingDate, optedOut: false, coachPush });
}
