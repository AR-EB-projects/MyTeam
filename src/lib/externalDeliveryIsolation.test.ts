import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sendBrevoEmail } from "@/lib/email";
import { syncBrevoContact } from "@/lib/brevoContacts";
import { fireN8nWebhook } from "@/lib/n8nWebhook";
import { exchangeFacebookCode } from "@/lib/facebook/connection";
import { publishBirthdayPhoto } from "@/lib/facebook/birthday";
import { getGoogleServiceAccountToken } from "@/lib/googleAuth";
import { createIrisPayment, deactivateIrisPayment, getIrisPaymentStatus, getIrisQrImage } from "@/lib/irispay";
import { uploadCloudinaryStream, destroyCloudinaryImage } from "@/lib/cloudinary";
import { sendPushToMember } from "@/lib/push/service";
import { sendPushToClubAdmins, sendPushToAllClubAdminScopes } from "@/lib/push/adminService";
import { sendPushToPlatformAdmins } from "@/lib/push/platformAdminService";
import { GET as adminIcon } from "@/app/api/manifest/admin/members/icon/[size]/route";
import { GET as memberIcon } from "@/app/api/manifest/[cardCode]/icon/[size]/route";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), upload: vi.fn(), destroy: vi.fn(), cloudinaryConfig: vi.fn(),
  send: vi.fn(), vapid: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn(),
}));
vi.mock("cloudinary", () => ({ v2: { config: mocks.cloudinaryConfig, uploader: { upload_stream: mocks.upload, destroy: mocks.destroy } } }));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.send, setVapidDetails: mocks.vapid } }));
vi.mock("@/lib/push/vapid", () => ({ getVapidConfig: () => ({ subject: "mailto:test@example.invalid", publicKey: "synthetic", privateKey: "synthetic" }) }));
vi.mock("@/lib/push/history", () => ({ saveMemberNotificationHistory: vi.fn(async () => ({ id: "synthetic" })) }));
vi.mock("@/lib/push/trainingPause", () => ({ isTrainingNotificationPaused: async () => false }));
vi.mock("@/lib/db", () => {
  const logo = { imageUrl: "https://example.invalid/logo.png" };
  const subscriptions = { findMany: mocks.findMany, count: mocks.count, update: mocks.update };
  return { prisma: {
    pushSubscription: subscriptions, adminPushSubscription: subscriptions, platformAdminPushSubscription: subscriptions,
    club: { findUnique: async () => logo }, card: { findFirst: async () => ({ player: { club: logo } }) },
  } };
});

const email = {
  senderEmail: "sender@example.invalid", senderName: "Synthetic", toEmail: "test@example.invalid", subject: "Synthetic",
  htmlContent: "Synthetic", textContent: "Synthetic",
};
const iris = { amount: "20", description: "Synthetic", hookUrl: "http://localhost", redirectUrl: "http://localhost", orderId: "synthetic" };
const facebook = { pageId: "123", pageName: "Synthetic", accessToken: "synthetic", apiVersion: "v26.0" };
const push = { title: "Synthetic", body: "Synthetic", url: "/" };
const denied = { code: "INTEGRATION_DISABLED" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockRejectedValue(new Error("Unexpected synthetic transport attempt"));
  mocks.count.mockResolvedValue(2);
  mocks.findMany.mockResolvedValue([{ id: "synthetic", endpoint: "https://example.invalid/device", p256dh: "synthetic", auth: "synthetic", createdAt: new Date() }]);
  mocks.send.mockResolvedValue({});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const blockedEnvironments = [undefined, "", " ", "ci", "development", "test", "staging", "invalid", "Production", " production", "production ", " production "];
const combinations = blockedEnvironments.flatMap(appEnv => (["production", "development", "test"] as const).flatMap(nodeEnv =>
  [false, true].map(enabled => ({ appEnv, nodeEnv, enabled }))));

it.each(combinations)("denies all guarded provider boundaries ($appEnv / $nodeEnv / flags $enabled)", async ({ appEnv, nodeEnv, enabled }) => {
  vi.stubEnv("APP_ENV", appEnv);
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.stubEnv("BREVO_SYNC_CONTACTS", String(enabled));
  vi.stubEnv("IRISPAY_ENABLED", String(enabled));
  vi.stubEnv("PUSH_DELIVERY", enabled ? "staging-test" : "off");
  vi.stubEnv("PUSH_TEST_EXPIRES_AT", "2026-12-22T00:00:00Z");
  vi.stubEnv("N8N_WEBHOOK_URL", "https://example.invalid/hook");
  vi.stubEnv("FACEBOOK_APP_ID", "123");
  vi.stubEnv("GOOGLE_SERVICE_ACCOUNT_EMAIL", "synthetic@example.invalid");
  vi.stubEnv("IRISPAY_MERCHANT_KEY", "synthetic");
  await expect(sendBrevoEmail("synthetic", email)).rejects.toMatchObject(denied);
  expect(await syncBrevoContact("synthetic", "Test", "Test", email.toEmail, "0888888888", "1")).toBe(false);
  expect(await fireN8nWebhook({})).toEqual({ suppressed: true });
  await expect(exchangeFacebookCode("synthetic")).rejects.toMatchObject(denied);
  await expect(publishBirthdayPhoto(facebook, "Synthetic", "https://example.invalid/photo")).rejects.toMatchObject(denied);
  await expect(getGoogleServiceAccountToken()).rejects.toMatchObject(denied);
  await expect(createIrisPayment(iris)).rejects.toMatchObject(denied);
  await expect(getIrisPaymentStatus("synthetic", enabled)).rejects.toMatchObject(denied);
  await expect(getIrisQrImage("synthetic")).rejects.toMatchObject(denied);
  await expect(deactivateIrisPayment("synthetic")).rejects.toMatchObject(denied);
  expect(() => uploadCloudinaryStream({}, vi.fn())).toThrow("INTEGRATION_DISABLED");
  expect(await destroyCloudinaryImage("synthetic", { resource_type: "image", invalidate: true })).toEqual({ suppressed: true });
  const result = await Promise.all([
    sendPushToMember("synthetic", push, "trainer_message"), sendPushToClubAdmins("synthetic", push),
    sendPushToAllClubAdminScopes("synthetic", push), sendPushToPlatformAdmins(push),
  ]);
  for (const item of result) expect(item).toMatchObject({ total: 2, suppressed: 2, sent: 0, failed: 0, deactivated: 0, deviceCountErrors: 0, deliveryDisabled: true });
  const icons = await Promise.all([
    adminIcon(new Request("http://localhost/icon?clubId=synthetic"), { params: Promise.resolve({ size: "192" }) }),
    memberIcon(new Request("http://localhost/icon"), { params: Promise.resolve({ cardCode: "synthetic", size: "192" }) }),
  ]);
  for (const icon of icons) {
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/png");
    expect(icon.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(Buffer.from(await icon.arrayBuffer())).toEqual(await readFile("public/myteam-logo.webp"));
  }
  for (const mock of [mocks.fetch, mocks.upload, mocks.destroy, mocks.cloudinaryConfig, mocks.send, mocks.vapid, mocks.findMany, mocks.update]) expect(mock).not.toHaveBeenCalled();
});

it.each([undefined, "", "off", "on", "staging-test", "test", "invalid"])("keeps all production Web Push scopes enabled for the report mode %s", async mode => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("PUSH_DELIVERY", mode);
  const results = await Promise.all([
    sendPushToMember("synthetic", push), sendPushToClubAdmins("synthetic", push, null),
    sendPushToAllClubAdminScopes("synthetic", push), sendPushToPlatformAdmins(push),
  ]);
  for (const result of results) expect(result).toEqual({ total: 1, sent: 1, failed: 0, deactivated: 0 });
  expect(mocks.send).toHaveBeenCalledTimes(4);
});
