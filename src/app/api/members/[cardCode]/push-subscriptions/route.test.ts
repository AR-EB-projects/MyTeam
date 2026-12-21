import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  card: vi.fn(),
  existing: vi.fn(),
  save: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: {
  card: { findFirst: mocks.card },
  pushSubscription: { findUnique: mocks.existing },
} }));
vi.mock("@/lib/push/service", () => ({
  savePushSubscription: mocks.save,
  deactivatePushSubscription: vi.fn(),
  hasOtherActivePushSubscriptions: vi.fn(),
}));
vi.mock("@/lib/push/notifyMemberPushEnabled", () => ({ notifyMemberPushEnabled: mocks.notify }));

import { POST } from "./route";

const subscription = { endpoint: "https://push.example/new", keys: { p256dh: "key", auth: "auth" } };

function post(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/members/card/push-subscriptions", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ cardCode: "card" }) },
  );
}

describe("member push subscription save", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ENV", "production");
    vi.clearAllMocks();
    mocks.card.mockResolvedValue({ playerId: "player-1" });
    mocks.existing.mockResolvedValue(null);
    mocks.save.mockResolvedValue({ id: "row-new", isActive: true });
  });

  it("passes the replaced endpoint of this browser to the save", async () => {
    const response = await post({ subscription, previousEndpoint: " https://push.example/old " });

    expect(response.status).toBe(200);
    expect(mocks.card).toHaveBeenCalledWith(expect.objectContaining({ where: { cardCode: "CARD", isActive: true } }));
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      memberId: "player-1",
      replacesEndpoint: "https://push.example/old",
    }));
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["not a string", 42],
    ["not https", "http://push.example/old"],
    ["too long", `https://push.example/${"a".repeat(2100)}`],
  ])("ignores a previous endpoint that is %s", async (_label, previousEndpoint) => {
    const response = await post({ subscription, previousEndpoint });

    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ replacesEndpoint: null }));
  });
});

afterEach(() => vi.unstubAllEnvs());
