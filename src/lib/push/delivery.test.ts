import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendPushToMember } from "./service";
import { sendPushToAllClubAdminScopes, sendPushToClubAdmins } from "./adminService";
import { MAX_PUSH_PAYLOAD_BYTES } from "./payload";

const mocks = vi.hoisted(() => ({ subscriptions: vi.fn(), count: vi.fn(), history: vi.fn(), send: vi.fn(), deactivate: vi.fn() }));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.send, setVapidDetails: vi.fn() } }));
vi.mock("@/lib/db", () => ({ prisma: {
  pushSubscription: { findMany: mocks.subscriptions, count: mocks.count },
  adminPushSubscription: { findMany: mocks.subscriptions, count: mocks.count, update: mocks.deactivate },
} }));
vi.mock("@/lib/push/vapid", () => ({ getVapidConfig: () => ({ subject: "mailto:test@example.com", publicKey: "public", privateKey: "private" }) }));
vi.mock("@/lib/push/history", () => ({ saveMemberNotificationHistory: mocks.history }));
vi.mock("@/lib/push/trainingPause", () => ({ isTrainingNotificationPaused: async () => false }));

// A reported stop must have no effect on existing subscriptions in Phase 2a.
beforeEach(() => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("PUSH_DELIVERY", "off");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("long message delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscriptions.mockResolvedValue([{ id: "subscription", endpoint: "https://example.com/push", p256dh: "key", auth: "auth", createdAt: new Date() }]);
    mocks.send.mockResolvedValue({});
  });

  it("saves the complete member message and sends only a preview", async () => {
    const payload = { title: "Message", body: "А".repeat(10000), url: "/member/ABC" };
    const result = await sendPushToMember("member", payload, "trainer_message");
    expect(result.sent).toBe(1);
    expect(mocks.history).toHaveBeenCalledWith("member", "trainer_message", payload);
    const serialized = mocks.send.mock.calls[0][1];
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD_BYTES);
    expect(JSON.parse(serialized).body.length).toBeLessThan(payload.body.length);
    expect(payload.body).toBe("А".repeat(10000));
  });

  it("targets only active club-level devices for a subscription fee notification", async () => {
    const payload = { title: "Промяна на абонамента", body: "10.00 EUR → 15.00 EUR", url: "/admin/members?clubId=club" };
    await sendPushToClubAdmins("club", payload, null);
    expect(mocks.subscriptions.mock.calls[0][0].where).toEqual({ clubId: "club", isActive: true, coachGroupId: null });
    expect(JSON.parse(mocks.send.mock.calls[0][1]).url).toBe("/admin/members?clubId=club");
  });

  it.each([sendPushToClubAdmins, sendPushToAllClubAdminScopes])("limits admin pushes while preserving the caller's payload", async send => {
    const payload = { title: "Message", body: "😀".repeat(10000), url: "/admin/members?clubId=club" };
    expect((await send("club", payload)).sent).toBe(1);
    const serialized = mocks.send.mock.calls[0][1];
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThanOrEqual(MAX_PUSH_PAYLOAD_BYTES);
    expect(JSON.parse(serialized).url).toBe(payload.url);
    expect(payload.body).toBe("😀".repeat(10000));
  });
});

describe("admin push cleanup failures", () => {
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.subscriptions.mockResolvedValue([
      { id: "delivered", endpoint: "https://example.com/ok", p256dh: "key", auth: "auth", createdAt: old },
      { id: "expired", endpoint: "https://example.com/gone", p256dh: "key", auth: "auth", createdAt: old },
    ]);
    mocks.send.mockImplementation(async (subscription: { endpoint: string }) => {
      if (subscription.endpoint.endsWith("/gone")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      return {};
    });
  });

  it.each([sendPushToClubAdmins, sendPushToAllClubAdminScopes])("reports delivered devices when deactivating an expired device fails", async send => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.deactivate.mockRejectedValue(new Error("database unavailable"));
    await expect(send("club", { title: "T", body: "B", url: "/" }, null)).resolves.toEqual({ total: 2, sent: 1, failed: 1, deactivated: 0 });
    expect(mocks.deactivate).toHaveBeenCalledWith({ where: { id: "expired" }, data: { isActive: false } });
  });

  it.each([sendPushToClubAdmins, sendPushToAllClubAdminScopes])("counts an expired device that was deactivated", async send => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.deactivate.mockResolvedValue({});
    await expect(send("club", { title: "T", body: "B", url: "/" }, null)).resolves.toEqual({ total: 2, sent: 1, failed: 1, deactivated: 1 });
  });
});

describe("suppressed delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("APP_ENV", "ci");
    mocks.count.mockResolvedValue(2);
    mocks.history.mockResolvedValue({ id: "synthetic" });
  });

  it("counts member devices without selecting credentials and confirms inbox save", async () => {
    expect(await sendPushToMember("member", { title: "Test", body: "Test" }, "trainer_message")).toMatchObject({
      total: 2, sent: 0, failed: 0, deactivated: 0, suppressed: 2, deliveryDisabled: true,
      deviceCountErrors: 0, historySaved: 1, historySkipped: 0, historyFailed: 0,
    });
    expect(mocks.count).toHaveBeenCalledWith({ where: { playerId: "member", isActive: true } });
    expect(mocks.subscriptions).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("reports history failure separately from known suppressed devices", async () => {
    mocks.history.mockRejectedValueOnce(new Error("synthetic db failure"));
    expect(await sendPushToMember("member", { title: "Test", body: "Test" }, "trainer_message")).toMatchObject({
      total: 2, sent: 0, failed: 0, suppressed: 2, historySaved: 0, historyFailed: 1,
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each([sendPushToClubAdmins, sendPushToAllClubAdminScopes])("reports an unknown device count without sending", async send => {
    mocks.count.mockRejectedValueOnce(new Error("synthetic db failure"));
    expect(await send("club", { title: "Test", body: "Test" })).toMatchObject({
      total: null, sent: 0, failed: 0, suppressed: null, deliveryDisabled: true, deviceCountErrors: 1,
    });
    expect(mocks.subscriptions).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.deactivate).not.toHaveBeenCalled();
  });
});

it("checks again immediately before each device dispatch", async () => {
  vi.clearAllMocks();
  vi.stubEnv("APP_ENV", "production");
  mocks.subscriptions.mockResolvedValue([
    { id: "one", endpoint: "https://example.invalid/one", p256dh: "key", auth: "auth", createdAt: new Date() },
    { id: "two", endpoint: "https://example.invalid/two", p256dh: "key", auth: "auth", createdAt: new Date() },
  ]);
  mocks.send.mockImplementation(async () => { vi.stubEnv("APP_ENV", "ci"); return {}; });
  expect(await sendPushToClubAdmins("club", { title: "Test", body: "Test" })).toMatchObject({
    total: 2, sent: 1, suppressed: 1, failed: 0, deactivated: 0, deliveryDisabled: true,
  });
  expect(mocks.send).toHaveBeenCalledOnce();
});
