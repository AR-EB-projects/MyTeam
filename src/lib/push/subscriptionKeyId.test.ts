import { afterEach, describe, expect, it, vi } from "vitest";
import { savePushSubscription } from "./service";
import { saveAdminPushSubscription } from "./adminService";
import { savePlatformAdminPushSubscription } from "./platformAdminService";

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: {
  pushSubscription: { upsert },
  adminPushSubscription: { upsert },
  platformAdminPushSubscription: { upsert },
} }));

const subscription = {
  endpoint: "https://synthetic.invalid/device",
  keys: { p256dh: "key", auth: "auth" },
  vapidKeyId: "client-value",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe.each([
  ["member", () => savePushSubscription({ memberId: "member", subscription })],
  ["club", () => saveAdminPushSubscription({ clubId: "club", subscription, coachGroupId: "coach" })],
  ["platform", () => savePlatformAdminPushSubscription({ userId: null, userAgent: null, device: null, subscription })],
] as const)("%s subscription", (_, save) => {
  it("writes the server key on insert only, including retries and reactivation", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "BGsX0fLhLEJH-Lzm5WOkQPJ3A32BLeszoPShOUXYmMKWT-NC4v4af5uO5-tKfA-eFivOM1drMV7Oy7ZAaDe_UfU");
    await save();
    await save();
    expect(upsert).toHaveBeenCalledTimes(2);
    for (const [{ create, update }] of upsert.mock.calls) {
      expect(create.vapidKeyId).toBe("698bea63dc44a344663ff1429aea1084");
      expect(update).not.toHaveProperty("vapidKeyId");
      expect(update.isActive).toBe(true);
    }
  });

  it("keeps saving when the key is missing", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", undefined);
    await save();
    expect(upsert.mock.calls[0][0].create.vapidKeyId).toBeNull();
    expect(upsert.mock.calls[0][0].update).not.toHaveProperty("vapidKeyId");
  });
});
