import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { summarizePushResults, suppressedPushResult, type PushResult } from "@/lib/push/deliveryResult";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminToken } from "@/lib/adminAuth";
import { prisma } from "@/lib/db";
import { buildNotificationPayload } from "@/lib/push/templates";
import { saveAdminNotificationHistory } from "@/lib/push/adminHistory";
import { sendPushToClubAdmins } from "@/lib/push/adminService";
import { recordSentMessage } from "@/lib/sentMessages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);

export async function POST(request: NextRequest) {
  const token = request.cookies.get("admin_session")?.value;
  const session = token ? await verifyAdminToken(token) : null;
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!session.roles.some(role => role === "admin" || role === "coach")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  let body: unknown;
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Невалидни данни" }, { status: 400 });
  const raw = body as { clubId?: unknown; coachGroupIds?: unknown; message?: unknown };
  if (!isUuid(raw.clubId) || !Array.isArray(raw.coachGroupIds) || !raw.coachGroupIds.length ||
      raw.coachGroupIds.length > 500 || !raw.coachGroupIds.every(isUuid)) {
    return NextResponse.json({ error: "Изберете валиден клуб и треньорски групи" }, { status: 400 });
  }
  if (typeof raw.message !== "string" || !raw.message.trim()) {
    return NextResponse.json({ error: "Въведете съобщение" }, { status: 400 });
  }
  const clubId = raw.clubId;
  const notificationType = session.roles.includes("admin") ? "myteam_message" : "admin_message";
  const groupIds = [...new Set(raw.coachGroupIds as string[])];
  const groups = await prisma.coachGroup.findMany({ where: { clubId, id: { in: groupIds } }, select: { id: true } });
  if (groups.length !== groupIds.length) {
    return NextResponse.json({ error: "Треньорската група не принадлежи на този клуб" }, { status: 400 });
  }
  let delivered = 0;
  let sent = 0;
  let failed = 0;
  let pushFailed = 0;
  const deliveredGroupIds: string[] = [];
  const results: PushResult[] = [];
  let historySaved = 0;
  let historyFailed = 0;
  let localFailedGroups = 0;
  let senderHistory = "skipped";
  for (const group of groups) {
    const payload = buildNotificationPayload({
      type: "admin_message", trainerMessage: raw.message.trim(),
      url: `/admin/members?clubId=${encodeURIComponent(clubId)}&coachGroupId=${encodeURIComponent(group.id)}`,
    });
    payload.title = "Съобщение до треньори";
    // Store the page message even when no device is subscribed or push fails.
    try {
      const saved = await saveAdminNotificationHistory({ clubId, coachGroupId: group.id, type: notificationType, payload });
      if (saved) historySaved++;
      else if (!deliveryAllowed("web-push")) continue;
      delivered += 1;
      deliveredGroupIds.push(group.id);
    } catch {
      failed += 1;
      historyFailed++;
      localFailedGroups++;
      continue;
    }
    try {
      const result = await sendPushToClubAdmins(clubId, payload, group.id);
      results.push(result);
      if ((result.deviceCountErrors ?? 0) > 0) localFailedGroups++;
      sent += result.sent;
      pushFailed += result.failed;
    } catch {
      if (!deliveryAllowed("web-push")) {
        results.push(suppressedPushResult(null));
        localFailedGroups++;
      } else pushFailed += 1;
    }
  }
  if (deliveredGroupIds.length) {
    senderHistory = await recordSentMessage({
      senderUserId: session.sub,
      audience: "coaches",
      body: raw.message.trim(),
      clubIds: [clubId],
      coachGroupIds: deliveredGroupIds,
      recipientCount: deliveredGroupIds.length,
    });
  }
  const summary = summarizePushResults(results);
  if (summary.deliveryDisabled) return NextResponse.json({
    success: historyFailed === 0, delivered: 0, ...summary, historySaved,
    historySkipped: groups.length - historySaved - historyFailed, historyFailed, localFailedGroups, senderHistory,
  });
  return NextResponse.json({ success: failed === 0, delivered, sent, failed, pushFailed });
}
