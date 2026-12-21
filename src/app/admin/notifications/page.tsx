import { deliveryAllowed } from "@/lib/externalDeliveryPolicy.server";
import AdminNotificationsPageClient from "./page.client";

export const dynamic = "force-dynamic";

export default function AdminNotificationsPage() {
  return <AdminNotificationsPageClient deliveryDisabled={!deliveryAllowed("web-push")} />;
}
