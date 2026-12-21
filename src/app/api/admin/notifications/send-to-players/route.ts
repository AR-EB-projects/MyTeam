import { summarizePushResults, pushHistoryCounts, suppressedPushResult, type PushResult } from "@/lib/push/deliveryResult";
import { deliveryAllowed, disabledResponse, disabledErrorResponse } from "@/lib/externalDeliveryPolicy.server";
import { readNotificationMessage } from "@/lib/notificationMessageRequest";
import { uploadMessageImage } from "@/lib/uploadMessageImage";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminToken } from "@/lib/adminAuth";
import { prisma } from "@/lib/db";
import { buildNotificationPayload } from "@/lib/push/templates";
import { sendPushToMember } from "@/lib/push/service";
import { recordSentMessage } from "@/lib/sentMessages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const token = request.cookies.get("admin_session")?.value;
  const session = token ? await verifyAdminToken(token) : null;
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!session.roles.includes("admin")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  let body: unknown;
  let image: File | null;
  try { ({ body, image } = await readNotificationMessage(request)); }
  catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Невалидни данни." }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const { message, audience, clubIds } = body as Record<string, unknown>;
  if (typeof message !== "string" || !message.trim()) {
    return NextResponse.json({ error: "Въведете съобщение." }, { status: 400 });
  }
  if (audience !== "all" && audience !== "clubs") {
    return NextResponse.json({ error: "Изберете получатели." }, { status: 400 });
  }
  if (audience === "clubs" && (!Array.isArray(clubIds) || !clubIds.length ||
      clubIds.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)))) {
    return NextResponse.json({ error: "Изберете поне един валиден клуб." }, { status: 400 });
  }

  try {
    const selectedIds = audience === "clubs" ? [...new Set(clubIds as string[])] : [];
    if (audience === "clubs") {
      const count = await prisma.club.count({ where: { id: { in: selectedIds } } });
      if (count !== selectedIds.length) {
        return NextResponse.json({ error: "Избран клуб не съществува." }, { status: 400 });
      }
    }
    const players = await prisma.player.findMany({
      where: audience === "clubs" ? { clubId: { in: selectedIds } } : {},
      select: { id: true, fullName: true, clubId: true, cards: { where: { isActive: true }, orderBy: { createdAt: "desc" }, take: 1, select: { cardCode: true } } },
    });
    if (!players.length) return NextResponse.json({ error: "Няма състезатели в избрания обхват." }, { status: 404 });
    let attachment: Awaited<ReturnType<typeof uploadMessageImage>> | undefined;
    if (image) {
      if (!deliveryAllowed("cloudinary")) return disabledResponse("cloudinary");
      try { attachment = await uploadMessageImage(image); }
      catch (error) {
        const disabled = disabledErrorResponse(error);
        if (disabled) return disabled;
        return NextResponse.json({ error: "Неуспешно качване на снимката. Проверете файла и опитайте отново." }, { status: 400 });
      }
    }

    const results: PushResult[] = [];
    let failedPlayers = 0;
    // Bound concurrency when broadcasting across every club.
    for (let offset = 0; offset < players.length; offset += 20) {
      await Promise.all(players.slice(offset, offset + 20).map(async player => {
        try {
          const payload = buildNotificationPayload({ type: "myteam_message", trainerMessage: message.trim(),
            url: player.cards[0] ? `/member/${player.cards[0].cardCode}` : "/" });
          if (attachment) Object.assign(payload, { image: attachment.imageUrl, imagePublicId: attachment.imagePublicId });
          const result = await sendPushToMember(player.id, payload, "myteam_message");
          results.push(result);

        } catch (error) {
          if (!deliveryAllowed("web-push")) results.push(suppressedPushResult(null));
          else failedPlayers += 1;
          console.error("Player notification send error:", error);
        }
      }));
    }
    const senderHistory = await recordSentMessage({
      senderUserId: session.sub,
      audience: "players",
      body: message.trim(),
      imageUrl: attachment?.imageUrl,
      clubIds: players.map(player => player.clubId),
      recipients: players.map(player => ({ playerId: player.id, playerName: player.fullName })),
    });
    const summary = summarizePushResults(results);
    if (summary.deliveryDisabled) failedPlayers += results.filter(result => pushHistoryCounts(result).historyFailed > 0 || (result.deviceCountErrors ?? 0) > 0).length;
    return NextResponse.json({ targetedPlayers: players.length, failedPlayers, summary, ...(summary.deliveryDisabled ? { senderHistory } : {}) });
  } catch (error) {
    console.error("Admin player broadcast error:", error);
    return NextResponse.json({ error: "Неуспешно изпращане на известия." }, { status: 500 });
  }
}
