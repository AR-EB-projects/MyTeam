import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { summarizePushResults, suppressedPushResult, type PushResult } from "@/lib/push/deliveryResult";
import { prisma } from "@/lib/db";
import { saveMemberNotificationHistory } from "@/lib/push/history";
import { sendPushToMember } from "@/lib/push/service";
import type { PushNotificationPayload } from "@/lib/push/types";

const MEMBER_PROCESSING_CONCURRENCY = 4;

export interface MatchScheduleNotificationSummary extends PushResult {
  targetedMembers: number | null;
  historySaved: number;
}

export interface MatchScheduleSnapshot {
  eventType?: string;
  maxSpots?: number | null;
  opponent: string;
  location: string;
  matchDate: string;
  matchTime: string;
  isHome: boolean;
}

function emptySummary(): MatchScheduleNotificationSummary {
  return {
    targetedMembers: 0,
    ...summarizePushResults([]),
    historySaved: 0,
  };
}

function formatBgDate(iso: string) {
  return new Date(`${iso}T00:00:00.000Z`).toLocaleDateString("bg-BG", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatMatchDateTime(match: MatchScheduleSnapshot) {
  return `${formatBgDate(match.matchDate)} от ${match.matchTime}`;
}

function formatVenue(match: MatchScheduleSnapshot) {
  const venueType = match.isHome ? "домакински" : "гостуващ";
  return `${venueType} мач, ${match.location}`;
}

function buildCreatedMessage(match: MatchScheduleSnapshot) {
  if (match.eventType === "competition") return `Насрочено е състезание на ${formatMatchDateTime(match)}, ${match.location}.${match.maxSpots != null ? " Местата са ограничени — запишете се навреме!" : ""}`;
  return `Насрочен е мач срещу ${match.opponent} на ${formatMatchDateTime(match)} (${formatVenue(match)}).`;
}

function buildUpdatedMessage(previous: MatchScheduleSnapshot, next: MatchScheduleSnapshot) {
  if (next.eventType === "competition") return `Промяна в състезанието: ${formatMatchDateTime(next)}, ${next.location}.`;
  const base = `Промяна в графика за мачове: мачът срещу ${previous.opponent} на ${formatMatchDateTime(previous)}`;

  const dateOrTimeChanged = previous.matchDate !== next.matchDate || previous.matchTime !== next.matchTime;
  const opponentChanged = previous.opponent !== next.opponent;
  const locationChanged = previous.location !== next.location || previous.isHome !== next.isHome;

  if (dateOrTimeChanged && !opponentChanged && !locationChanged) {
    return `${base} беше преместен на ${formatMatchDateTime(next)}.`;
  }

  if (!dateOrTimeChanged && locationChanged && !opponentChanged) {
    return `${base} е с променено място: ${formatVenue(next)}.`;
  }

  if (!dateOrTimeChanged && opponentChanged && !locationChanged) {
    return `${base} е с нов съперник: ${next.opponent}.`;
  }

  return `${base} е обновен. Нови данни: срещу ${next.opponent}, ${formatMatchDateTime(next)} (${formatVenue(next)}).`;
}

function buildMatchSchedulePayload(input: {
  action: "created" | "updated";
  previousMatch?: MatchScheduleSnapshot;
  match: MatchScheduleSnapshot;
}): PushNotificationPayload {
  const body =
    input.action === "updated" && input.previousMatch
      ? buildUpdatedMessage(input.previousMatch, input.match)
      : buildCreatedMessage(input.match);

  return {
    title: input.match.eventType === "competition" ? "График за състезания" : "График за мачове",
    body,
    icon: "/myteam-logo.webp",
    badge: "/myteam-logo.webp",
    tag: "match-schedule-updated",
    data: { type: "match_schedule" },
  };
}

export function hasMatchScheduleChanged(previous: MatchScheduleSnapshot, next: MatchScheduleSnapshot) {
  return (
    previous.eventType !== next.eventType ||
    previous.opponent !== next.opponent ||
    previous.location !== next.location ||
    previous.matchDate !== next.matchDate ||
    previous.matchTime !== next.matchTime ||
    previous.isHome !== next.isHome
  );
}

export async function sendMatchScheduleNotifications(input: {
  clubId: string;
  action: "created" | "updated";
  previousMatch?: MatchScheduleSnapshot;
  match: MatchScheduleSnapshot;
  playerIds?: string[];
  teamGroups?: number[];
}): Promise<MatchScheduleNotificationSummary> {
  const playerFilter =
    input.playerIds !== undefined
      ? { id: { in: input.playerIds } }
      : input.teamGroups && input.teamGroups.length > 0
        ? { teamGroup: { in: input.teamGroups } }
        : {};

  const members = await prisma.player.findMany({
    where: {
      clubId: input.clubId,
      isActive: true,
      ...playerFilter,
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
  }).catch(error => {
    if (deliveryAllowed("web-push")) throw error;
    console.error("[integrations] match schedule notification recipient lookup failed", { deviceCountErrors: 1 });
    return null;
  });
  if (!members) return { ...suppressedPushResult(null), targetedMembers: null, historySaved: 0 };

  const summary = emptySummary();
  summary.targetedMembers = members.length;

  if (members.length === 0) {
    return summary;
  }

  const payloadTemplate = buildMatchSchedulePayload(input);

  const deliveryResults: PushResult[] = [];
  for (let index = 0; index < members.length; index += MEMBER_PROCESSING_CONCURRENCY) {
    const batch = members.slice(index, index + MEMBER_PROCESSING_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (member) => {
        const payload: PushNotificationPayload = {
          ...payloadTemplate,
          url: member.cards[0] ? `/member/${member.cards[0].cardCode}` : "/",
        };

        let historySaved = 0;
        let historySkipped = 0;
        let historyFailed = 0;
        try {
          const saved = await saveMemberNotificationHistory(member.id, "match_schedule", payload);
          historySaved = saved || deliveryAllowed("web-push") ? 1 : 0;
          historySkipped = saved ? 0 : 1;
        } catch (error) {
          historyFailed = 1;
          console.error("Match schedule notification history save failed:", error);
        }

        try {
          const push = await sendPushToMember(member.id, payload);
          return { ...push, historySaved, historySkipped, historyFailed };
        } catch (error) {
          console.error("Match schedule push send failed:", error);
          if (!deliveryAllowed("web-push")) return suppressedPushResult(null, { historySaved, historySkipped, historyFailed });
          return {
            total: 0,
            sent: 0,
            failed: 1,
            deactivated: 0,
            historySaved,
          };
        }
      }),
    );

    deliveryResults.push(...results);

  }

  return { ...summary, ...summarizePushResults(deliveryResults), historySaved: deliveryResults.reduce((count, result) => count + (result.historySaved ?? 0), 0) };
}
