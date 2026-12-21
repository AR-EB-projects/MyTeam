import { summarizePushResults, pushHistoryCounts, withPushHistory, type PushResult } from "@/lib/push/deliveryResult";
import { deliveryAllowed, disabledResponse, disabledErrorResponse } from "@/lib/externalDeliveryPolicy.server";
import { NextRequest, NextResponse } from "next/server";
import { uploadMessageImage } from "@/lib/uploadMessageImage";
import { prisma } from "@/lib/db";
import { verifyAdminToken } from "@/lib/adminAuth";
import { buildNotificationPayload } from "@/lib/push/templates";
import { sendPushToClubAdmins } from "@/lib/push/adminService";
import { saveAdminNotificationHistory } from "@/lib/push/adminHistory";
import { recordSentMessage } from "@/lib/sentMessages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const token = request.cookies.get("admin_session")?.value;
  const session = token ? await verifyAdminToken(token) : null;
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!session.roles.includes("admin")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body: unknown;
  let image: File | null = null;
  try {
    if (request.headers.get("content-type")?.includes("multipart/form-data")) {
      const form = await request.formData();
      body = JSON.parse(String(form.get("payload") ?? "{}"));
      const attachment = form.get("image");
      if (attachment !== null) {
        if (!(attachment instanceof File) || !["image/jpeg", "image/png", "image/webp"].includes(attachment.type) ||
            attachment.size === 0 || attachment.size > 9 * 1024 * 1024) {
          return NextResponse.json({ error: "Изберете JPG, PNG или WebP снимка до 9 MB." }, { status: 400 });
        }
        image = attachment;
      }
    } else {
      body = await request.json();
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid body" }, { status: 400 });

  const payload = body as { clubIds?: unknown; message?: unknown; includeCoachGroupPages?: unknown };

  if (typeof payload.message !== "string" || !payload.message.trim()) {
    return NextResponse.json({ error: "message is required" }, { status: 400 });
  }

  const rawClubIds = Array.isArray(payload.clubIds)
    ? payload.clubIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim())
    : [];

  if (rawClubIds.length === 0) {
    return NextResponse.json({ error: "clubIds is required" }, { status: 400 });
  }

  const message = payload.message.trim();
  const includeCoachGroupPages = payload.includeCoachGroupPages === true;

  const clubs = await prisma.club.findMany({
    where: { id: { in: rawClubIds } },
    select: {
      id: true,
      coachGroups: {
        select: { id: true },
      },
    },
  });
  if (clubs.length === 0) {
    return NextResponse.json({ error: "No clubs found" }, { status: 404 });
  }

  let attachment: { imageUrl: string; imagePublicId: string } | undefined;
  if (image) {
      if (!deliveryAllowed("cloudinary")) return disabledResponse("cloudinary");
    try {
      attachment = await uploadMessageImage(image);
    } catch (error) {
      const disabled = disabledErrorResponse(error);
      if (disabled) return disabled;
      return NextResponse.json({ error: "Неуспешно качване на снимката. Проверете файла и опитайте отново." }, { status: 400 });
    }
  }

  // Wait for every scope, so that the history records the delivered part when another scope fails.
  const deliveredClubIds = new Set<string>();
  const savedClubIds = new Set<string>();
  const settledClubs = await Promise.allSettled(
    clubs.map(async (club) => {
      const scopes: Array<{ coachGroupId: string | null; url: string }> = [
        {
          coachGroupId: null,
          url: `/admin/members?clubId=${encodeURIComponent(club.id)}`,
        },
        ...(includeCoachGroupPages
          ? club.coachGroups.map((group) => ({
              coachGroupId: group.id,
              url: `/admin/members?clubId=${encodeURIComponent(club.id)}&coachGroupId=${encodeURIComponent(group.id)}`,
            }))
          : []),
      ];

      const settledScopes = await Promise.allSettled(
        scopes.map(async (scope) => {
          const pushPayload = buildNotificationPayload({
            type: "admin_message",
            trainerMessage: message,
            url: scope.url,
          });
          const sendResult = await sendPushToClubAdmins(
            club.id,
            pushPayload,
            scope.coachGroupId,
          );
          if (sendResult.sent > 0) deliveredClubIds.add(club.id);
          try {
            const saved = await saveAdminNotificationHistory({
            clubId: club.id,
            type: "myteam_message",
            payload: pushPayload,
            coachGroupId: scope.coachGroupId,
            ...attachment,
          });
            if (saved) savedClubIds.add(club.id);
            if (saved || !sendResult.deliveryDisabled) deliveredClubIds.add(club.id);
            return withPushHistory(sendResult, { historySaved: saved ? 1 : 0, historySkipped: saved ? 0 : 1, historyFailed: 0 });
          } catch (error) {
            if (!sendResult.deliveryDisabled) throw error;
            return { ...sendResult, historySaved: 0, historySkipped: 0, historyFailed: 1 };
          }
        }),
      );
      const failedScope = settledScopes.find((result) => result.status === "rejected");
      if (failedScope) throw failedScope.reason;
      const scopeResults = settledScopes.map((result) => (result as PromiseFulfilledResult<Awaited<ReturnType<typeof sendPushToClubAdmins>>>).value);

      const sendResult = summarizePushResults(scopeResults);

      return withPushHistory({ clubId: club.id, ...sendResult }, pushHistoryCounts(sendResult));
    }),
  );

  const recordedClubIds = clubs.map((club) => club.id).filter((id) => deliveredClubIds.has(id));
  let senderHistory = "skipped";
  if (recordedClubIds.length) {
    senderHistory = await recordSentMessage({
      senderUserId: session.sub,
      audience: "coaches",
      body: message,
      imageUrl: attachment?.imageUrl,
      clubIds: recordedClubIds,
      recipientCount: recordedClubIds.length,
    });
  }

  // Keep the previous error behavior: a failed scope fails the request.
  const failedClub = settledClubs.find((result) => result.status === "rejected");
  if (failedClub) throw failedClub.reason;
  const results = settledClubs.map((result) => (result as PromiseFulfilledResult<PushResult & { clubId: string }>).value);
  const summary = summarizePushResults(results);

  return NextResponse.json({ success: true, ...summary, results, ...(summary.deliveryDisabled ? { senderHistory, historySavedClubs: savedClubIds.size } : {}) });
}
