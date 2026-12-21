import { deliveryAllowed, disabledResponse } from "@/lib/externalDeliveryPolicy.server";
import { NextRequest, NextResponse } from "next/server";
import { verifyAdminToken } from "@/lib/adminAuth";
import { inferDeviceLabel } from "@/lib/push/device";
import {
  deactivatePlatformAdminPushSubscription,
  isPlatformAdminPushSubscriptionActive,
  savePlatformAdminPushSubscription,
} from "@/lib/push/platformAdminService";
import { parseBrowserPushSubscription } from "@/lib/push/validation";
import { hasTrustedOrigin } from "@/lib/requestOrigin";
import { requirePlatformAdmin } from "../auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ENDPOINT_LENGTH = 2048;

function endpointOrNull(value: unknown) {
  const endpoint = typeof value === "string" ? value.trim() : "";
  return endpoint && endpoint.length <= MAX_ENDPOINT_LENGTH ? endpoint : null;
}

/** `?endpoint=`: tells if this device gets a push for new reports. */
export async function GET(request: NextRequest) {
  const denied = await requirePlatformAdmin(request);
  if (denied) return denied;

  const endpoint = endpointOrNull(request.nextUrl.searchParams.get("endpoint"));
  if (!endpoint) return NextResponse.json({ error: "Невалидна заявка." }, { status: 400 });
  try {
    const isActive = await isPlatformAdminPushSubscriptionActive(endpoint);
    return NextResponse.json({ isActive, ...(!deliveryAllowed("web-push") ? { deliveryDisabled: true } : {}) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Bug report push state error:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Състоянието на известията не беше заредено." }, { status: 500 });
  }
}

/** Turns on the push for new reports on this device. */
export async function POST(request: NextRequest) {
  if (!hasTrustedOrigin(request, true)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const denied = await requirePlatformAdmin(request);
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as { subscription?: unknown } | null;
  const subscription = parseBrowserPushSubscription(body?.subscription);
  // The server sends requests to this URL later, so accept only a short HTTPS URL.
  if (!subscription || subscription.endpoint.length > MAX_ENDPOINT_LENGTH || !subscription.endpoint.startsWith("https://")) {
    return NextResponse.json({ error: "Невалидна заявка." }, { status: 400 });
  }

  if (!deliveryAllowed("web-push")) return disabledResponse("web-push");
  try {
    const token = request.cookies.get("admin_session")?.value;
    const session = token ? await verifyAdminToken(token) : null;
    const userAgent = request.headers.get("user-agent")?.slice(0, 500) ?? null;
    if (!deliveryAllowed("web-push")) return disabledResponse("web-push");
    const saved = await savePlatformAdminPushSubscription({
      userId: session?.sub ?? null,
      subscription,
      userAgent,
      device: inferDeviceLabel(userAgent),
    });
    return NextResponse.json({ isActive: saved.isActive });
  } catch (error) {
    console.error("Bug report push save error:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Известията не бяха включени. Опитайте отново." }, { status: 500 });
  }
}

/** Turns off the push for new reports on this device. The browser subscription stays for other features. */
export async function DELETE(request: NextRequest) {
  if (!hasTrustedOrigin(request, true)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const denied = await requirePlatformAdmin(request);
  if (denied) return denied;

  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
  const endpoint = endpointOrNull(body?.endpoint);
  if (!endpoint) return NextResponse.json({ error: "Невалидна заявка." }, { status: 400 });

  try {
    await deactivatePlatformAdminPushSubscription(endpoint);
    return NextResponse.json({ isActive: false });
  } catch (error) {
    console.error("Bug report push delete error:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ error: "Известията не бяха изключени. Опитайте отново." }, { status: 500 });
  }
}
