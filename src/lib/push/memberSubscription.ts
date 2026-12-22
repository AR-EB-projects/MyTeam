import { hasExplicitFailure, PushDeliveryDisabledError, throwIfPushDisabled } from "./deliveryDisplay";
import { getCompatiblePushSubscription } from "./browser";

/**
 * Why notifications stopped on a device where the member turned them on before.
 * - `permission-denied`: the browser or the phone blocks notifications for the site.
 * - `permission-default`: the permission was reset (for example by Chrome), so the site must ask again.
 * - `endpoint-rejected`: the browser keeps an endpoint that the push service rejected (410/404).
 * - `subscription-missing`: the permission is granted, but the browser has no subscription.
 * - `subscription-replaced`: the browser has a different subscription than the saved one.
 */
export type MemberPushLostReason =
  | "permission-denied"
  | "permission-default"
  | "endpoint-rejected"
  | "subscription-missing"
  | "subscription-replaced";

export interface MemberPushReconcileResult {
  endpoint: string | null;
  lostReason: MemberPushLostReason | null;
  deliveryDisabled?: true;
  storedActive?: boolean;
}

export async function reconcileMemberPushSubscription<T extends { endpoint: string }>(
  operations: {
    read: () => Promise<T | null>;
    isActive: (endpoint: string) => Promise<boolean | { isActive: boolean; deliveryDisabled?: boolean }>;
    subscribe: () => Promise<T>;
    save: (subscription: T) => Promise<void>;
  },
  permission: NotificationPermission,
  previousEndpoint: string | null,
  canRestore = true,
  deliveryDisabled?: boolean,
): Promise<MemberPushReconcileResult> {
  if (deliveryDisabled !== false) {
    const current = await operations.read();
    const status = current ? await operations.isActive(current.endpoint) : false;
    return { endpoint: null, lostReason: null, deliveryDisabled: true, storedActive: typeof status === "boolean" ? status : status.isActive };
  }
  if (permission !== "granted") {
    return {
      endpoint: null,
      lostReason: previousEndpoint
        ? permission === "denied" ? "permission-denied" : "permission-default"
        : null,
    };
  }

  const current = await operations.read();
  if (current) {
    const status = await operations.isActive(current.endpoint);
    if (typeof status === "object" && status.deliveryDisabled) {
      return { endpoint: null, lostReason: null, deliveryDisabled: true, storedActive: status.isActive };
    }
    if (typeof status === "boolean" ? status : status.isActive) return { endpoint: current.endpoint, lostReason: null };
  }

  if (!previousEndpoint) {
    return { endpoint: null, lostReason: null };
  }

  if (current?.endpoint === previousEndpoint) {
    return { endpoint: null, lostReason: "endpoint-rejected" };
  }

  const lostReason = current ? "subscription-replaced" : "subscription-missing";
  if (!canRestore) {
    return { endpoint: null, lostReason };
  }

  try {
    const replacement = current ?? await operations.subscribe();
    await operations.save(replacement);
    return { endpoint: replacement.endpoint, lostReason };
  } catch (error) {
    if (error instanceof PushDeliveryDisabledError) return { endpoint: null, lostReason: null, deliveryDisabled: true };
    throw error;
  }
}

export function readMemberPushEndpoint(memberId: string): string | null {
  try {
    return localStorage.getItem(`member-push:${memberId}`);
  } catch {
    return null;
  }
}

export function rememberMemberPushEndpoint(memberId: string, endpoint: string | null) {
  try {
    const key = `member-push:${memberId}`;
    localStorage.setItem(key, endpoint ?? "");
  } catch {
    // The browser can block local storage.
  }
}

/**
 * Returns true one time for each lost subscription of a device, so that a page
 * that opens many times sends one diagnostic report only.
 */
export function claimMemberPushLossReport(
  memberId: string,
  reason: MemberPushLostReason,
  previousEndpoint: string,
): boolean {
  try {
    const key = `member-push-lost:${memberId}`;
    const value = `${reason}|${previousEndpoint}`;
    if (localStorage.getItem(key) === value) return false;
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export async function withMemberPushLock(operation: () => Promise<void>): Promise<void> {
  await (navigator.locks?.request("myteam-member-push", operation) ?? operation());
}

export async function subscribeMemberBrowser(
  registration: ServiceWorkerRegistration,
  signal?: AbortSignal,
  options: { replaceExisting?: boolean } = {},
) {
  const response = await fetch("/api/push/public-key", { cache: "no-store", signal });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throwIfPushDisabled(payload);
    throw new Error(
      typeof payload.error === "string" ? payload.error : "Missing VAPID server configuration.",
    );
  }

  const { publicKey } = (await response.json()) as { publicKey: string };
  signal?.throwIfAborted();
  if (options.replaceExisting) {
    // The push service rejected this endpoint, so the browser must make a new one.
    await (await registration.pushManager.getSubscription())?.unsubscribe();
    signal?.throwIfAborted();
  }
  return await getCompatiblePushSubscription(registration, publicKey);
}

export async function saveMemberBrowserSubscription(
  url: string,
  subscription: PushSubscription,
  previousEndpoint?: string | null,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subscription: subscription.toJSON(),
      ...(previousEndpoint && previousEndpoint !== subscription.endpoint
        ? { previousEndpoint }
        : {}),
    }),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok || hasExplicitFailure(payload) || payload?.isActive !== true) {
    throwIfPushDisabled(payload);
    throw new Error(
      typeof payload?.error === "string" ? payload.error : "Failed to enable push notifications.",
    );
  }
}

export async function deleteMemberBrowserSubscription(
  url: string,
  endpoint: string,
  memberId: string | undefined,
  existingSubscription: PushSubscription | null | undefined,
) {
  const deleteResponse = await fetch(url, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });

  const deletePayload = await deleteResponse.json().catch(() => null);
  if (!deleteResponse.ok || hasExplicitFailure(deletePayload) ||
      typeof deletePayload?.shouldUnsubscribeBrowser !== "boolean") {
    throw new Error(
      typeof deletePayload?.error === "string"
        ? deletePayload.error
        : "Failed to disable push notifications.",
    );
  }

  if (memberId) rememberMemberPushEndpoint(memberId, null);
  if (deletePayload.shouldUnsubscribeBrowser === true) {
    await existingSubscription?.unsubscribe();
  }
}
