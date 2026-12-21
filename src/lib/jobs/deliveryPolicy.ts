import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";

export interface SkippedNotificationJob {
  success: true;
  skipped: true;
  reason: "INTEGRATION_DISABLED";
  deliveryDisabled: true;
  suppressed: 0;
}

export function skippedNotificationJob(): SkippedNotificationJob | null {
  if (deliveryAllowed("notification-job")) return null;
  console.info("[integrations] notification-job skipped");
  return { success: true, skipped: true, reason: "INTEGRATION_DISABLED", deliveryDisabled: true, suppressed: 0 };
}
