import { beforeEach, describe, expect, it, vi } from "vitest";
import { savePushSubscription } from "./service";

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("web-push", () => ({ default: { sendNotification: vi.fn(), setVapidDetails: vi.fn() } }));
vi.mock("@/lib/db", () => ({ prisma: {
  pushSubscription: { upsert: mocks.upsert, updateMany: mocks.updateMany },
  $transaction: mocks.transaction,
} }));
vi.mock("@/lib/push/history", () => ({ saveMemberNotificationHistory: vi.fn() }));
vi.mock("@/lib/push/trainingPause", () => ({ isTrainingNotificationPaused: async () => false }));

const subscription = {
  endpoint: "https://push.example/new",
  keys: { p256dh: "key", auth: "auth" },
};

describe("savePushSubscription", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.upsert.mockResolvedValue({ id: "row-new", isActive: true });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.transaction.mockImplementation((operations: Promise<unknown>[]) => Promise.all(operations));
  });

  it("deactivates the endpoint that the same browser replaced, only for this player", async () => {
    const saved = await savePushSubscription({
      memberId: "player-1",
      subscription,
      replacesEndpoint: "https://push.example/old",
    });

    expect(saved).toEqual({ id: "row-new", isActive: true });
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { playerId: "player-1", endpoint: "https://push.example/old", isActive: true },
      data: { isActive: false },
    });
  });

  it("does not deactivate anything when the endpoint did not change", async () => {
    await savePushSubscription({
      memberId: "player-1",
      subscription,
      replacesEndpoint: subscription.endpoint,
    });

    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledOnce();
  });

  it("does not deactivate anything without a replaced endpoint", async () => {
    await savePushSubscription({ memberId: "player-1", subscription });

    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledOnce();
  });
});
