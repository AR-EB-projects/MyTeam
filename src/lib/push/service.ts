import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import { countSuppressedPush, suppressedPushResult, dispatchPush, completePushResult, type PushResult } from "@/lib/push/deliveryResult";
import webpush from "web-push";
import { prisma } from "@/lib/db";
import { subscriptionKeyId } from "@/lib/push/subscriptionKeyId";
import { getVapidConfig } from "@/lib/push/vapid";
import { serializePushPayload } from "@/lib/push/payload";
import { saveMemberNotificationHistory } from "@/lib/push/history";
import { isTrainingNotificationPaused } from "@/lib/push/trainingPause";
import type {
  BrowserPushSubscription,
  PushNotificationPayload,
  NotificationTemplateType,
} from "@/lib/push/types";

let isWebPushConfigured = false;
const MIN_AGE_FOR_404_DEACTIVATION_MS = 24 * 60 * 60 * 1000;

function ensureWebPushConfigured() {
  if (isWebPushConfigured) {
    return;
  }

  const vapid = getVapidConfig();
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  isWebPushConfigured = true;
}

function getPushErrorStatusCode(error: unknown) {
  if (!error || typeof error !== "object") {
    return null;
  }

  const maybeError = error as { statusCode?: number };
  return typeof maybeError.statusCode === "number" ? maybeError.statusCode : null;
}

function shouldDeactivateSubscription(statusCode: number | null, createdAt: Date) {
  if (statusCode === 410) {
    return true;
  }

  if (statusCode === 404) {
    return Date.now() - createdAt.getTime() >= MIN_AGE_FOR_404_DEACTIVATION_MS;
  }

  return false;
}

export interface SavePushSubscriptionInput {
  memberId: string;
  subscription: BrowserPushSubscription;
  userAgent?: string | null;
  device?: string | null;
  /** The endpoint that this browser used before, for the same player. */
  replacesEndpoint?: string | null;
}

export async function savePushSubscription(input: SavePushSubscriptionInput) {
  const upsert = prisma.pushSubscription.upsert({
    where: {
      playerId_endpoint: {
        playerId: input.memberId,
        endpoint: input.subscription.endpoint,
      },
    },
    update: {
      p256dh: input.subscription.keys.p256dh,
      auth: input.subscription.keys.auth,
      userAgent: input.userAgent ?? undefined,
      device: input.device ?? undefined,
      isActive: true,
    },
    create: {
      vapidKeyId: subscriptionKeyId(),
      playerId: input.memberId,
      endpoint: input.subscription.endpoint,
      p256dh: input.subscription.keys.p256dh,
      auth: input.subscription.keys.auth,
      userAgent: input.userAgent ?? undefined,
      device: input.device ?? undefined,
      isActive: true,
    },
  });

  const replacesEndpoint = input.replacesEndpoint?.trim();
  if (!replacesEndpoint || replacesEndpoint === input.subscription.endpoint) {
    return await upsert;
  }

  // A browser has one subscription for each service worker. When it gives a new
  // endpoint, the old endpoint of the same browser cannot get pushes again.
  const [saved] = await prisma.$transaction([
    upsert,
    prisma.pushSubscription.updateMany({
      where: { playerId: input.memberId, endpoint: replacesEndpoint, isActive: true },
      data: { isActive: false },
    }),
  ]);
  return saved;
}

export async function deactivatePushSubscription(endpoint: string, memberId?: string) {
  return await prisma.pushSubscription.updateMany({
    where: {
      endpoint,
      ...(memberId ? { playerId: memberId } : {}),
    },
    data: {
      isActive: false,
    },
  });
}

export async function hasOtherActivePushSubscriptions(endpoint: string, memberId: string) {
  const count = await prisma.pushSubscription.count({
    where: {
      endpoint,
      isActive: true,
      playerId: {
        not: memberId,
      },
    },
  });

  return count > 0;
}

export type SendPushResult = PushResult;

export async function sendPushToMember(
  memberId: string,
  payload: PushNotificationPayload,
  notificationType?: NotificationTemplateType
): Promise<SendPushResult> {
  let paused: boolean;
  try {
    paused = await isTrainingNotificationPaused(memberId, payload, notificationType);
  } catch (error) {
    if (!deliveryAllowed("web-push")) return suppressedPushResult(null);
    throw error;
  }
  if (paused) {
    if (!deliveryAllowed("web-push")) return suppressedPushResult(0, { historySkipped: notificationType ? 1 : 0 });
    return completePushResult({ total: 0, sent: 0, failed: 0, deactivated: 0 }, 0, { historySkipped: notificationType ? 1 : 0 });
  }
  const history = { historySaved: 0, historySkipped: 0, historyFailed: 0 };

  // Always save to notification history when a type is given, regardless of push subscription status
  if (notificationType) {
    try {
      const saved = await saveMemberNotificationHistory(memberId, notificationType, payload);
      if (saved) history.historySaved++;
      else history.historySkipped++;
    } catch (error) {
      history.historyFailed++;
      if (deliveryAllowed("web-push")) console.error("Failed to save notification history:", error);
      else console.error("[integrations] web-push history save failed");
    }
  }

  const where = { playerId: memberId, isActive: true };
  if (!deliveryAllowed("web-push")) return countSuppressedPush(() => prisma.pushSubscription.count({ where }), history);
  const subscriptions = await prisma.pushSubscription.findMany({
    where,
    select: {
      id: true,
      endpoint: true,
      p256dh: true,
      auth: true,
      createdAt: true,
    },
  });

  if (!deliveryAllowed("web-push")) return suppressedPushResult(subscriptions.length, history);
  if (subscriptions.length === 0) {
    return completePushResult({ total: 0, sent: 0, failed: 0, deactivated: 0 }, 0, history);
  }

  ensureWebPushConfigured();

  let sent = 0;
  let failed = 0;
  let deactivated = 0;
  let suppressed = 0;
  const body = serializePushPayload(payload);

  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        const delivered = await dispatchPush(
          {
            endpoint: subscription.endpoint,
            keys: {
              p256dh: subscription.p256dh,
              auth: subscription.auth,
            },
          },
          body
        );
        if (delivered) sent += 1;
        else suppressed += 1;
      } catch (error) {
        failed += 1;
        const statusCode = getPushErrorStatusCode(error);

        if (shouldDeactivateSubscription(statusCode, subscription.createdAt)) {
          deactivated += 1;
          await prisma.pushSubscription.update({
            where: { id: subscription.id },
            data: { isActive: false },
          });
        } else if (statusCode === 404) {
          console.warn(
            "Push endpoint returned 404 but was kept active because it is too new:",
            subscription.id
          );
        }

        console.error("Push delivery error:", error);
      }
    })
  );

  return completePushResult({ total: subscriptions.length, sent, failed, deactivated }, suppressed, history);
}
