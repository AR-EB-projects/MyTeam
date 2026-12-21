import { summarizePushResults, pushHistoryCounts, withPushHistory } from "@/lib/push/deliveryResult";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { verifyAdminToken } from "@/lib/adminAuth";
import { buildNotificationPayload } from "@/lib/push/templates";
import { sendPushToMember } from "@/lib/push/service";
import type { NotificationTemplateType } from "@/lib/push/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPPORTED_TYPES = new Set<NotificationTemplateType>([
  "visit_registered",
  "membership_almost_finished",
  "training_reminder",
  "trainer_message",
  "birthday",
]);

function normalizeMemberIds(payload: {
  memberId?: unknown;
  memberIds?: unknown;
}): string[] {
  const single = typeof payload.memberId === "string" ? payload.memberId.trim() : "";
  const list = Array.isArray(payload.memberIds)
    ? payload.memberIds
        .filter((entry): entry is string => typeof entry === "string")
        .map((id) => id.trim())
        .filter(Boolean)
    : [];

  return Array.from(new Set([single, ...list].filter(Boolean)));
}

export async function POST(request: NextRequest) {
  const token = request.cookies.get("admin_session")?.value;
  if (!token || !(await verifyAdminToken(token))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const payload = body as {
    type?: unknown;
    memberId?: unknown;
    memberIds?: unknown;
    broadcast?: unknown;
    url?: unknown;
    trainingDate?: unknown;
    trainerMessage?: unknown;
  };

  if (typeof payload.type !== "string") {
    return NextResponse.json({ error: "type is required" }, { status: 400 });
  }

  const type = payload.type as NotificationTemplateType;
  if (!SUPPORTED_TYPES.has(type)) {
    return NextResponse.json(
      { error: "Unsupported notification type" },
      { status: 400 }
    );
  }

  const broadcast = payload.broadcast === true;
  const rawCustomUrl =
    typeof payload.url === "string" && payload.url.trim()
      ? payload.url.trim()
      : "";
  const customUrl =
    rawCustomUrl && rawCustomUrl !== "/" && !rawCustomUrl.startsWith("/admin")
      ? rawCustomUrl
      : null;
  let memberIds = normalizeMemberIds(payload);

  if (broadcast) {
    const subscribedMembers = await prisma.pushSubscription.findMany({
      where: { isActive: true },
      distinct: ["playerId"],
      select: { playerId: true },
    });
    memberIds = subscribedMembers.map((item) => item.playerId);
  }

  if (memberIds.length === 0) {
    return NextResponse.json(
      { error: "memberId/memberIds is required unless broadcast=true" },
      { status: 400 }
    );
  }

  const members = await prisma.player.findMany({
    where: { id: { in: memberIds } },
    select: {
      id: true,
      fullName: true,
      cards: {
        select: { cardCode: true },
        where: { isActive: true },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (members.length === 0) {
    return NextResponse.json({ error: "No members found" }, { status: 404 });
  }

  try {
    const results = await Promise.all(
      members.map(async (member) => {
        const memberName = member.fullName.trim();
        const fallbackUrl = member.cards[0]
          ? `/member/${member.cards[0].cardCode}`
          : "/";
        const url = customUrl ?? fallbackUrl;
        const trainingDate =
          typeof payload.trainingDate === "string" && payload.trainingDate.trim()
            ? payload.trainingDate.trim()
            : undefined;
        const trainerMessage =
          typeof payload.trainerMessage === "string" && payload.trainerMessage.trim()
            ? payload.trainerMessage.trim()
            : undefined;

        const cardCode = member.cards[0]?.cardCode;
        const pushPayload = buildNotificationPayload({
          type,
          memberName,
          trainingDate,
          trainerMessage,
          url,
          cardCode,
        });

        const sendResult = await sendPushToMember(member.id, pushPayload, type);

        return withPushHistory({ memberId: member.id, ...sendResult }, pushHistoryCounts(sendResult));
      })
    );

    const summary = summarizePushResults(results);
    if (summary.deliveryDisabled) {
      summary.historySkipped = (summary.historySkipped ?? 0) + memberIds.length - members.length;
      for (const result of results) Object.assign(result, pushHistoryCounts(result));
    }

    return NextResponse.json({
      success: true,
      type,
      targetedMembers: members.length,
      summary,
      results,
    });
  } catch (error) {
    console.error("Admin push send error:", error);
    return NextResponse.json(
      { error: "Failed to send push notifications" },
      { status: 500 }
    );
  }
}
