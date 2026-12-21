import { describe, expect, it, vi } from "vitest";
import { reconcileMemberPushSubscription } from "./memberSubscription";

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
