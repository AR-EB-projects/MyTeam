import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as notifyCoaches } from "@/app/api/admin/members/notify-coaches/route";
import { POST as manual } from "@/app/api/admin/notifications/send/route";
import { POST as notify } from "@/app/api/admin/members/notify/route";
import { POST as players } from "@/app/api/admin/notifications/send-to-players/route";
import { POST as coaches } from "@/app/api/admin/notifications/send-to-coaches/route";
import { POST as pushTest } from "@/app/api/members/[cardCode]/push-test/route";
import { DELETE as removePayment } from "@/app/api/members/[cardCode]/payment/route";
import { POST as createMatch } from "@/app/api/admin/clubs/[id]/matches/route";
import { sendTrainingScheduleNotifications } from "./trainingScheduleNotifications";

const clubId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const mocks = vi.hoisted(() => ({
  send: vi.fn(), vapid: vi.fn(), count: vi.fn(), findMany: vi.fn(),
  roster: vi.fn(), customRoster: vi.fn(), memberHistory: vi.fn(), adminHistory: vi.fn(),
  senderHistory: vi.fn(), findCard: vi.fn(), create: vi.fn(),
  deletePayment: vi.fn(), paymentLogs: vi.fn(), updatePlayer: vi.fn(),
}));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.send, setVapidDetails: mocks.vapid } }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: async () => ({ roles: ["admin"], sub: "synthetic" }) }));
vi.mock("@/lib/push/history", () => ({ saveMemberNotificationHistory: mocks.memberHistory }));
vi.mock("@/lib/push/adminHistory", () => ({ saveAdminNotificationHistory: mocks.adminHistory }));
vi.mock("@/lib/push/trainingPause", () => ({ isTrainingNotificationPaused: async () => false }));
vi.mock("@/lib/sentMessages", () => ({ recordSentMessage: mocks.senderHistory }));
vi.mock("@/lib/matchConflicts", () => ({ getMatchOverlapWarnings: async () => [] }));
vi.mock("@/lib/db", () => {
  const subscriptions = { count: mocks.count, findMany: mocks.findMany };
  const db = {
    player: { findMany: mocks.roster, update: mocks.updatePlayer },
    card: { findFirst: mocks.findCard },
    club: { findMany: vi.fn(async () => [{ id: clubId, coachGroups: [{ id: otherId }] }]), findUnique: vi.fn(async () => ({ id: clubId })) },
    pushSubscription: subscriptions, adminPushSubscription: subscriptions,
    paymentLog: { findMany: mocks.paymentLogs, deleteMany: mocks.deletePayment },
    paymentWaiver: { findMany: async () => [] },
    coachGroup: { findMany: async () => [{ id: otherId }, { id: memberId }] },
    clubMatch: { create: mocks.create },
    clubCustomTrainingGroupPlayer: { findMany: mocks.customRoster },
    $transaction: (callback: (tx: unknown) => Promise<unknown>) => callback(db),
  };
  return { prisma: db, withPrismaPoolRetry: (operation: () => Promise<unknown>) => operation() };
});

const member = { id: memberId, fullName: "Synthetic One", clubId, cards: [{ cardCode: "CARD" }] };
function request(body: unknown, method = "POST") {
  return new NextRequest("http://localhost/api/test", {
    method, headers: { cookie: "admin_session=test", "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ENV", "ci");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected synthetic network attempt")));
  mocks.roster.mockResolvedValue([member, { ...member, id: otherId }]);
  mocks.memberHistory.mockResolvedValue({ id: "synthetic" });
  mocks.adminHistory.mockResolvedValue({ id: "synthetic" });
  mocks.senderHistory.mockResolvedValue("failed");
  mocks.count.mockResolvedValue(2);
  mocks.findCard.mockResolvedValue({ playerId: memberId, player: { ...member, firstBillingMonth: new Date("2026-10-01"), club: { paymentWorkflow: "monthly" } } });
});
afterEach(() => {
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.vapid).not.toHaveBeenCalled();
  expect(mocks.findMany).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(["trainer", "broadcast"] as const)("uses real member sends with partial inbox success and an unknown count for %s", async kind => {
  mocks.memberHistory.mockRejectedValueOnce(new Error("synthetic write failure"));
  mocks.count.mockResolvedValueOnce(2).mockRejectedValueOnce(new Error("synthetic count failure"));
  const response = kind === "trainer"
    ? await notify(request({ clubId, memberIds: [memberId, otherId], message: "Synthetic" }))
    : await players(request({ audience: "all", message: "Synthetic" }));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.senderHistory).toBe("failed");
  expect(kind === "trainer" ? body : body.summary).toMatchObject({
    total: null, suppressed: null, knownTotal: 2, knownSuppressed: 2, deviceCountErrors: 1,
    deliveryDisabled: true, historySaved: 1, historyFailed: 1, sent: 0, failed: 0,
  });
  expect(mocks.memberHistory).toHaveBeenCalledTimes(2);
  expect(mocks.senderHistory).toHaveBeenCalledOnce();
  expect(mocks.count).toHaveBeenCalledTimes(2);
});

it("uses real coach scope sends and reports zero inbox saves", async () => {
  mocks.adminHistory.mockRejectedValue(new Error("synthetic write failure"));
  mocks.count.mockResolvedValue(0);
  const response = await coaches(request({ clubIds: [clubId], message: "Synthetic", includeCoachGroupPages: true }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    total: 0, suppressed: 0, historySaved: 0, historyFailed: 2, senderHistory: "skipped",
    deliveryDisabled: true, sent: 0, failed: 0,
  });
  expect(mocks.adminHistory).toHaveBeenCalledTimes(2);
  expect(mocks.senderHistory).not.toHaveBeenCalled();
  expect(mocks.count).toHaveBeenCalledTimes(2);
});

it("reports an explicit push refusal with a real device count", async () => {
  const response = await pushTest(request({}), { params: Promise.resolve({ cardCode: "CARD" }) });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ deliveryDisabled: true, total: 2, suppressed: 2, sent: 0 });
  expect(mocks.count).toHaveBeenCalledOnce();
  expect(mocks.memberHistory).not.toHaveBeenCalled();
});

it("preserves payment removal with the real guarded send", async () => {
  mocks.paymentLogs.mockResolvedValueOnce([{ paidFor: new Date("2026-10-01") }]).mockResolvedValueOnce([]);
  mocks.deletePayment.mockResolvedValue({ count: 1 });
  const response = await removePayment(request({ paidFor: ["2026-10-01"] }, "DELETE"), { params: Promise.resolve({ cardCode: "CARD" }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ success: true, deletedCount: 1,
    push: { total: 2, suppressed: 2, historySaved: 1, deliveryDisabled: true, sent: 0 } });
  expect(mocks.deletePayment).toHaveBeenCalledOnce();
  expect(mocks.updatePlayer).toHaveBeenCalledOnce();
  expect(mocks.memberHistory).toHaveBeenCalledOnce();
  expect(mocks.count).toHaveBeenCalledOnce();
});

it.each([false, true])("retains a committed match and reports failed recipient selection (custom group: %s)", async custom => {
  mocks.roster.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("synthetic roster failure"));
  mocks.customRoster.mockRejectedValueOnce(new Error("synthetic group roster failure"));
  mocks.create.mockImplementation(async ({ data }) => ({ id: "match", ...data }));
  const response = await createMatch(request({ category: "friendly", eventType: "competition", matchDate: "2026-12-23", matchTime: "15:00", durationMinutes: 90, opponent: "Synthetic", location: "Synthetic", ...(custom ? { customGroupId: otherId } : {}) }), { params: Promise.resolve({ id: clubId }) });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ match: { id: "match" }, notifications: { deliveryDisabled: true, total: null, suppressed: null, targetedMembers: null, deviceCountErrors: 1, historySaved: 0 } });
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.roster).toHaveBeenCalledTimes(custom ? 1 : 2);
  expect(mocks.customRoster).toHaveBeenCalledTimes(custom ? 1 : 0);
  expect(mocks.memberHistory).not.toHaveBeenCalled();
  expect(mocks.count).not.toHaveBeenCalled();
});

it("reports a failed training roster lookup after the schedule is saved", async () => {
  mocks.roster.mockRejectedValueOnce(new Error("synthetic roster failure"));
  const input = { clubId, teamGroups: [2015], previousDates: [], trainingDates: ["2026-12-23"] };
  expect(await sendTrainingScheduleNotifications(input)).toMatchObject({
    deliveryDisabled: true, total: null, suppressed: null, targetedMembers: null, deviceCountErrors: 1, historySaved: 0,
  });
  vi.stubEnv("APP_ENV", "production");
  mocks.roster.mockRejectedValueOnce(new Error("synthetic roster failure"));
  await expect(sendTrainingScheduleNotifications(input)).rejects.toThrow("synthetic roster failure");
});

it("counts only coach pages whose inbox write succeeded", async () => {
  mocks.adminHistory.mockRejectedValueOnce(new Error("synthetic group write failure"));
  const response = await notifyCoaches(request({ clubId, coachGroupIds: [otherId, memberId], message: "Synthetic" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    success: false, deliveryDisabled: true, historySaved: 1, historyFailed: 1, localFailedGroups: 1,
    total: 2, suppressed: 2, sent: 0, failed: 0, senderHistory: "failed",
  });
  expect(mocks.adminHistory).toHaveBeenCalledTimes(2);
  expect(mocks.count).toHaveBeenCalledExactlyOnceWith({ where: { clubId, coachGroupId: memberId, isActive: true } });
  expect(mocks.senderHistory).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ coachGroupIds: [memberId] }));
});

it("returns a complete blocked summary for manual notifications", async () => {
  const response = await manual(request({ type: "trainer_message", memberIds: [memberId, otherId], trainerMessage: "Synthetic" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ summary: {
    deliveryDisabled: true, historySaved: 2, historyFailed: 0, historySkipped: 0,
    total: 4, suppressed: 4, deviceCountErrors: 0, sent: 0, failed: 0,
  } });
  expect(mocks.memberHistory).toHaveBeenCalledTimes(2);
  expect(mocks.count).toHaveBeenCalledTimes(2);
});
