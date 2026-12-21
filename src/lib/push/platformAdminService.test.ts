import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  update: vi.fn(),
  upsert: vi.fn(),
  sendNotification: vi.fn(),
  setVapidDetails: vi.fn(),
}));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.sendNotification, setVapidDetails: mocks.setVapidDetails } }));
vi.mock("@/lib/push/vapid", () => ({ getVapidConfig: () => ({ subject: "mailto:test@example.com", publicKey: "pub", privateKey: "priv" }) }));
vi.mock("@/lib/db", () => ({
  prisma: { platformAdminPushSubscription: { findMany: mocks.findMany, count: mocks.count, update: mocks.update, upsert: mocks.upsert } },
}));

import {
  savePlatformAdminPushSubscription,
  sendPushToPlatformAdmins,
  shouldDeactivatePlatformAdminSubscription,
} from "./platformAdminService";

const OLD = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
const NEW = new Date();
const row = (id: string, createdAt = OLD) => ({ id, endpoint: `https://push.example/${id}`, p256dh: "p", auth: "a", createdAt });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.update.mockResolvedValue({});
});

// A reported stop must have no effect on existing subscriptions in Phase 2a.
beforeEach(() => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("PUSH_DELIVERY", "off");
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("platform admin push", () => {
  it("sends nothing when no device is turned on", async () => {
    mocks.findMany.mockResolvedValue([]);
    expect(await sendPushToPlatformAdmins({ title: "Нов сигнал", body: "x" })).toEqual({ total: 0, sent: 0, failed: 0, deactivated: 0 });
    expect(mocks.sendNotification).not.toHaveBeenCalled();
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isActive: true } }));
  });

  it("sends to each device and turns off only a removed one", async () => {
    mocks.findMany.mockResolvedValue([row("ok"), row("gone"), row("young404", NEW), row("down")]);
    mocks.sendNotification.mockImplementation(async (subscription: { endpoint: string }) => {
      if (subscription.endpoint.endsWith("gone")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      if (subscription.endpoint.endsWith("young404")) throw Object.assign(new Error("nf"), { statusCode: 404 });
      if (subscription.endpoint.endsWith("down")) throw Object.assign(new Error("down"), { statusCode: 500 });
      return {};
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendPushToPlatformAdmins({ title: "Нов сигнал", body: "x" })).toEqual({ total: 4, sent: 1, failed: 3, deactivated: 1 });
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "gone" }, data: { isActive: false } });
  });

  it("turns off a device after 404 only when it is older than one day", () => {
    expect(shouldDeactivatePlatformAdminSubscription(410, NEW)).toBe(true);
    expect(shouldDeactivatePlatformAdminSubscription(404, NEW)).toBe(false);
    expect(shouldDeactivatePlatformAdminSubscription(404, OLD)).toBe(true);
    expect(shouldDeactivatePlatformAdminSubscription(500, OLD)).toBe(false);
  });

  it("saves a device again as active, by its endpoint", async () => {
    mocks.upsert.mockResolvedValue({ id: "s1", isActive: true });
    const subscription = { endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } };
    await savePlatformAdminPushSubscription({ userId: "admin-1", subscription, userAgent: "UA", device: "Desktop" });
    expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { endpoint: "https://push.example/1" },
      update: expect.objectContaining({ isActive: true, userId: "admin-1" }),
    }));
  });
});

it("suppresses platform admin pushes without loading endpoints", async () => {
  vi.stubEnv("APP_ENV", "staging");
  mocks.count.mockResolvedValue(3);
  expect(await sendPushToPlatformAdmins({ title: "Synthetic", body: "Synthetic" })).toMatchObject({
    total: 3, suppressed: 3, failed: 0, sent: 0, deliveryDisabled: true, deviceCountErrors: 0,
  });
  expect(mocks.findMany).not.toHaveBeenCalled();
  expect(mocks.sendNotification).not.toHaveBeenCalled();
  expect(mocks.setVapidDetails).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});
