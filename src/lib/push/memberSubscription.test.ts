import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteMemberBrowserSubscription, reconcileMemberPushSubscription, subscribeMemberBrowser, saveMemberBrowserSubscription } from "./memberSubscription";

const original = { endpoint: "https://push.example/original" };
const replacement = { endpoint: "https://push.example/replacement" };

function setup(subscription = original as typeof original | null) {
  return {
    read: vi.fn().mockResolvedValue(subscription),
    isActive: vi.fn().mockResolvedValue(false),
    subscribe: vi.fn().mockResolvedValue(replacement),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

describe("member push subscription status", () => {
  it("reports a status request failure separately from disabled", async () => {
    const operations = setup();
    operations.isActive.mockRejectedValue(new Error("offline"));
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
      .rejects.toThrow("offline");
    expect(operations.save).not.toHaveBeenCalled();
  });

  it("saves a replacement for a profile that previously opted in", async () => {
    const operations = setup(replacement);
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
      .resolves.toEqual({ endpoint: replacement.endpoint, lostReason: "subscription-replaced" });
    expect(operations.save).toHaveBeenCalledWith(replacement);
    expect(operations.subscribe).not.toHaveBeenCalled();
  });

  it("allows a failed replacement save to be retried", async () => {
    const operations = setup(replacement);
    operations.save.mockRejectedValueOnce(new Error("offline"));
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
      .rejects.toThrow("offline");
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
      .resolves.toEqual({ endpoint: replacement.endpoint, lostReason: "subscription-replaced" });
    expect(operations.save).toHaveBeenCalledTimes(2);
  });

  it("recreates a missing subscription when permission is still granted", async () => {
    const operations = setup(null);
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
      .resolves.toEqual({ endpoint: replacement.endpoint, lostReason: "subscription-missing" });
    expect(operations.subscribe).toHaveBeenCalledOnce();
    expect(operations.save).toHaveBeenCalledWith(replacement);
  });

  it("does not restore a subscription after permission is lost", async () => {
    const operations = setup(null);
    await expect(reconcileMemberPushSubscription(operations, "denied", original.endpoint, true, false))
      .resolves.toEqual({ endpoint: null, lostReason: "permission-denied" });
    expect(operations.read).not.toHaveBeenCalled();
    expect(operations.subscribe).not.toHaveBeenCalled();
  });

  it("does not enroll another profile or reactivate the same rejected endpoint", async () => {
    const operations = setup();
    await expect(reconcileMemberPushSubscription(operations, "granted", null, true, false))
      .resolves.toEqual({ endpoint: null, lostReason: null });
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
      .resolves.toEqual({ endpoint: null, lostReason: "endpoint-rejected" });
    expect(operations.save).not.toHaveBeenCalled();
  });

  it("recognizes an existing active subscription without saving it again", async () => {
    const operations = setup();
    operations.isActive.mockResolvedValue(true);
    await expect(reconcileMemberPushSubscription(operations, "granted", null, true, false))
      .resolves.toEqual({ endpoint: original.endpoint, lostReason: null });
    expect(operations.save).not.toHaveBeenCalled();
  });

  it("reports a reset permission only for a device that opted in", async () => {
    const operations = setup();
    await expect(reconcileMemberPushSubscription(operations, "default", original.endpoint, true, false))
      .resolves.toEqual({ endpoint: null, lostReason: "permission-default" });
    await expect(reconcileMemberPushSubscription(operations, "default", null, true, false))
      .resolves.toEqual({ endpoint: null, lostReason: null });
    await expect(reconcileMemberPushSubscription(operations, "denied", "", true, false))
      .resolves.toEqual({ endpoint: null, lostReason: null });
    expect(operations.read).not.toHaveBeenCalled();
  });

  it("reports a lost subscription without restoring it when restore is not allowed", async () => {
    const operations = setup(null);
    await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, false, false))
      .resolves.toEqual({ endpoint: null, lostReason: "subscription-missing" });
    expect(operations.subscribe).not.toHaveBeenCalled();
    expect(operations.save).not.toHaveBeenCalled();
  });
});

it("keeps activity separate from a blocked page decision", async () => {
  const operations = setup();
  operations.isActive.mockResolvedValue({ isActive: true, deliveryDisabled: true });
  await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, true))
    .resolves.toEqual({ endpoint: null, lostReason: null, deliveryDisabled: true, storedActive: true });
  expect(operations.save).not.toHaveBeenCalled();
  expect(operations.subscribe).not.toHaveBeenCalled();
});

it("stops a replacement save when an endpoint check denies delivery", async () => {
  const operations = setup(replacement);
  operations.isActive.mockResolvedValue({ isActive: false, deliveryDisabled: true });
  await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint, true, false))
    .resolves.toMatchObject({ deliveryDisabled: true, lostReason: null });
  expect(operations.save).not.toHaveBeenCalled();
  expect(operations.subscribe).not.toHaveBeenCalled();
});

it("does not restore a missing subscription without an explicit allow decision", async () => {
  const operations = setup(null);
  await expect(reconcileMemberPushSubscription(operations, "granted", original.endpoint))
    .resolves.toMatchObject({ deliveryDisabled: true, lostReason: null });
  expect(operations.isActive).not.toHaveBeenCalled();
  expect(operations.subscribe).not.toHaveBeenCalled();
  expect(operations.save).not.toHaveBeenCalled();
});

afterEach(() => vi.unstubAllGlobals());

it.each(["allowed", "key", "registration"] as const)("checks the restoration request and browser sequence (%s)", async denial => {
  const operations: string[] = [];
  const subscription = { endpoint: replacement.endpoint, toJSON: () => ({ endpoint: replacement.endpoint, keys: { p256dh: "synthetic", auth: "synthetic" } }) };
  const registry = { pushManager: {
    getSubscription: async () => { operations.push("read"); return null; },
    subscribe: async () => { operations.push("subscribe"); return subscription; },
  } } as unknown as ServiceWorkerRegistration;
  vi.stubGlobal("window", { atob });
  const fetch = vi.fn(async (url: string) => {
    const keyRequest = url === "/api/push/public-key";
    operations.push(keyRequest ? "key" : "registration");
    if (denial === (keyRequest ? "key" : "registration")) {
      return Response.json({ code: "INTEGRATION_DISABLED" }, { status: 503 });
    }
    return Response.json(keyRequest ? { publicKey: "AQID" } : { success: true, isActive: true });
  });
  vi.stubGlobal("fetch", fetch);
  const result = await reconcileMemberPushSubscription({
    read: async () => null,
    isActive: async () => false,
    subscribe: () => subscribeMemberBrowser(registry),
    save: value => saveMemberBrowserSubscription("/api/members/CARD/push-subscriptions", value, original.endpoint),
  }, "granted", original.endpoint, true, false);
  expect(operations).toEqual(denial === "key" ? ["key"] : ["key", "read", "subscribe", "registration"]);
  if (denial === "allowed") {
    expect(result).toEqual({ endpoint: replacement.endpoint, lostReason: "subscription-missing" });
  } else {
    expect(result).toEqual({ endpoint: null, lostReason: null, deliveryDisabled: true });
  }
});

it.each(["allowed", "key", "registration"] as const)("checks explicit replacement and late denial (%s)", async denial => {
  const operations: string[] = [];
  let existing: { endpoint: string; unsubscribe: () => Promise<void> } | null = { endpoint: original.endpoint, unsubscribe: async () => { operations.push("unsubscribe"); existing = null; } };
  const subscription = { endpoint: replacement.endpoint, toJSON: () => ({ endpoint: replacement.endpoint }) };
  const registry = { pushManager: {
    getSubscription: async () => { operations.push("read"); return existing; },
    subscribe: async () => { operations.push("subscribe"); return subscription; },
  } } as unknown as ServiceWorkerRegistration;
  vi.stubGlobal("window", { atob });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const keyRequest = url === "/api/push/public-key";
    const operation = keyRequest ? "key" : "registration";
    operations.push(operation);
    if (denial === operation) return Response.json({ code: "INTEGRATION_DISABLED" }, { status: 503 });
    return Response.json(keyRequest ? { publicKey: "AQID" } : { success: true, isActive: true });
  }));
  const restore = async () => {
    const newSubscription = await subscribeMemberBrowser(registry, undefined, { replaceExisting: true });
    await saveMemberBrowserSubscription("/api/members/CARD/push-subscriptions", newSubscription, original.endpoint);
  };
  if (denial === "allowed") await restore();
  else await expect(restore()).rejects.toMatchObject({ name: "Error", message: expect.stringContaining("Push известията са изключени") });
  expect(operations).toEqual(denial === "key" ? ["key"] : ["key", "read", "unsubscribe", "read", "subscribe", "registration"]);
});

it("rejects an explicit failure on a successful HTTP response when saving a subscription", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: false })));
  const subscription = { endpoint: replacement.endpoint, toJSON: () => ({ endpoint: replacement.endpoint }) } as PushSubscription;
  await expect(saveMemberBrowserSubscription("/api/members/CARD/push-subscriptions", subscription)).rejects.toThrow("Failed to enable push notifications.");
});

describe("member push subscription deletion", () => {
  const url = "/api/members/CARD/push-subscriptions";
  const memberId = "synthetic-member";

  function mockDeletion(response: Response) {
    const fetch = vi.fn(async () => response);
    const unsubscribe = vi.fn(async () => true);
    const setItem = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("localStorage", { setItem });
    const subscription = { endpoint: original.endpoint, unsubscribe } as unknown as PushSubscription;
    return {
      fetch, unsubscribe, setItem,
      remove: () => deleteMemberBrowserSubscription(url, original.endpoint, memberId, subscription),
    };
  }

  it.each(["null", "unreadable", "{}", '{"shouldUnsubscribeBrowser":"true"}'])(
    "keeps the subscription when the delete response is %s", async body => {
      const { remove, unsubscribe, setItem } = mockDeletion(new Response(body));
      await expect(remove()).rejects.toThrow("Failed to disable push notifications.");
      expect(unsubscribe).not.toHaveBeenCalled();
      expect(setItem).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])("honors the confirmed browser unsubscribe instruction %s", async shouldUnsubscribeBrowser => {
    const { remove, fetch, unsubscribe, setItem } = mockDeletion(Response.json({ success: true, shouldUnsubscribeBrowser }));
    await remove();
    expect(fetch).toHaveBeenCalledWith(url, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: original.endpoint }),
    });
    expect(setItem).toHaveBeenCalledWith(`member-push:${memberId}`, "");
    expect(unsubscribe).toHaveBeenCalledTimes(shouldUnsubscribeBrowser ? 1 : 0);
  });

  it.each([{ error: "Rejected" }, { ok: false }, { code: "REJECTED" }])("rejects contradictory member DELETE response %j", async failure => {
    const { remove, unsubscribe, setItem } = mockDeletion(Response.json({ success: true, shouldUnsubscribeBrowser: true, ...failure }));
    await expect(remove()).rejects.toThrow(failure.error ?? "Failed to disable push notifications.");
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it("keeps the subscription when the server reports failure", async () => {
    const { remove, unsubscribe, setItem } = mockDeletion(Response.json({
      success: false, error: "Synthetic failure", shouldUnsubscribeBrowser: true,
    }));
    await expect(remove()).rejects.toThrow("Synthetic failure");
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });
});

it.each(['{"success":true,"isActive":true}', '{"success":false,"isActive":true}', '{"success":true,"isActive":false}', '{"success":true}', 'null', 'unreadable'])("checks member activation response %s", async body => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
  const subscription = { endpoint: replacement.endpoint, toJSON: () => ({ endpoint: replacement.endpoint }) } as PushSubscription;
  const save = saveMemberBrowserSubscription("/api/members/CARD/push-subscriptions", subscription);
  if (body === '{"success":true,"isActive":true}') await expect(save).resolves.toBeUndefined();
  else await expect(save).rejects.toThrow("Failed to enable push notifications.");
});

it.each([
  [{ code: "INTEGRATION_DISABLED", error: "Delivery disabled" }, "Push известията са изключени"],
  [{ error: "Rejected" }, "Rejected"],
  [{ code: "REJECTED" }, "Failed to enable push notifications."],
  [{ ok: false }, "Failed to enable push notifications."],
] as const)("rejects a contradictory member POST response %j", async (failure, message) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ success: true, isActive: true, ...failure })));
  const subscription = { endpoint: replacement.endpoint, toJSON: () => ({ endpoint: replacement.endpoint }) } as PushSubscription;
  await expect(saveMemberBrowserSubscription("/api/members/CARD/push-subscriptions", subscription)).rejects.toThrow(message);
});
