import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { countSuppressedPush, suppressedPushResult, dispatchPush, completePushResult, type PushResult } from "@/lib/push/deliveryResult";
import webpush from "web-push";
import { prisma } from "@/lib/db";
import { subscriptionKeyId } from "@/lib/push/subscriptionKeyId";
import { getVapidConfig } from "@/lib/push/vapid";
import { serializePushPayload } from "@/lib/push/payload";
import type { BrowserPushSubscription, PushNotificationPayload } from "@/lib/push/types";

/**
 * Push for platform admins (the MyTeam team). These devices are not bound to a club,
 * so they use their own table and not "admin_push_subscriptions".
 */

const MIN_AGE_FOR_404_DEACTIVATION_MS = 24 * 60 * 60 * 1000;
let isWebPushConfigured = false;

function ensureWebPushConfigured() {
  if (isWebPushConfigured) return;
  const vapid = getVapidConfig();
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  isWebPushConfigured = true;
}

function pushErrorStatusCode(error: unknown) {
  if (!error || typeof error !== "object") return null;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" ? statusCode : null;
}

/** 410: the browser removed the subscription. 404: only when the subscription is old enough. */
export function shouldDeactivatePlatformAdminSubscription(statusCode: number | null, createdAt: Date, now = Date.now()) {
  if (statusCode === 410) return true;
  return statusCode === 404 && now - createdAt.getTime() >= MIN_AGE_FOR_404_DEACTIVATION_MS;
}

export async function savePlatformAdminPushSubscription(input: {
  userId: string | null;
  subscription: BrowserPushSubscription;
  userAgent: string | null;
  device: string | null;
}) {
  const keys = { p256dh: input.subscription.keys.p256dh, auth: input.subscription.keys.auth };
  return prisma.platformAdminPushSubscription.upsert({
    where: { endpoint: input.subscription.endpoint },
    update: { ...keys, userId: input.userId, userAgent: input.userAgent, device: input.device, isActive: true },
    create: {
      ...keys,
      vapidKeyId: subscriptionKeyId(),
      endpoint: input.subscription.endpoint,
      userId: input.userId,
      userAgent: input.userAgent,
      device: input.device,
    },
    select: { id: true, isActive: true },
  });
}

export async function deactivatePlatformAdminPushSubscription(endpoint: string) {
  return prisma.platformAdminPushSubscription.updateMany({ where: { endpoint }, data: { isActive: false } });
}

export async function isPlatformAdminPushSubscriptionActive(endpoint: string) {
  const row = await prisma.platformAdminPushSubscription.findUnique({ where: { endpoint }, select: { isActive: true } });
  return Boolean(row?.isActive);
}

export type PlatformAdminPushResult = PushResult;

/** Sends to each active device. One failed device does not stop the others. */
export async function sendPushToPlatformAdmins(payload: PushNotificationPayload): Promise<PlatformAdminPushResult> {
  const where = { isActive: true };
  if (!deliveryAllowed("web-push")) return countSuppressedPush(() => prisma.platformAdminPushSubscription.count({ where }));
  const subscriptions = await prisma.platformAdminPushSubscription.findMany({
    where,
    select: { id: true, endpoint: true, p256dh: true, auth: true, createdAt: true },
  });
  if (!deliveryAllowed("web-push")) return suppressedPushResult(subscriptions.length);
  if (subscriptions.length === 0) return { total: 0, sent: 0, failed: 0, deactivated: 0 };

  ensureWebPushConfigured();
  const body = serializePushPayload(payload);
  let sent = 0;
  let failed = 0;
  let deactivated = 0;
  let suppressed = 0;

  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        const delivered = await dispatchPush(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          body,
        );
        if (delivered) sent += 1;
        else suppressed += 1;
      } catch (error) {
        failed += 1;
        const statusCode = pushErrorStatusCode(error);
        console.error("Platform admin push delivery error:", subscription.id, statusCode ?? "no status");
        if (shouldDeactivatePlatformAdminSubscription(statusCode, subscription.createdAt)) {
          try {
            await prisma.platformAdminPushSubscription.update({ where: { id: subscription.id }, data: { isActive: false } });
            deactivated += 1;
          } catch {
            console.error("Platform admin push subscription deactivation error:", subscription.id);
          }
        }
      }
    }),
  );

  return completePushResult({ total: subscriptions.length, sent, failed, deactivated }, suppressed);
}
