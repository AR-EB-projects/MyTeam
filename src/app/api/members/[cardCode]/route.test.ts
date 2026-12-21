import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  card: vi.fn(),
  discounts: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    card: { findFirst: mocks.card },
    playerNotification: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
    paymentLog: { findMany: vi.fn().mockResolvedValue([]) },
    paymentWaiver: { findMany: vi.fn().mockResolvedValue([]) },
    teamDiscountConfig: { findMany: mocks.discounts },
  },
}));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: vi.fn().mockResolvedValue(null) }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/memberEvents", () => ({ publishMemberUpdated: vi.fn() }));
vi.mock("@/lib/irispay", () => ({ isIrisPayEnabledForClub: vi.fn().mockReturnValue(false) }));

import { GET } from "./route";

const clubId = "11111111-1111-4111-8111-111111111111";

function discountConfig(id: string, name: string) {
  return {
    id: `config-${id}`,
    discount: {
      id,
      name,
      logoUrl: null,
      badgeText: "-10%",
      code: "CODE",
      storeUrl: null,
      phoneNumber: null,
      callButtonText: null,
      storeButtonText: null,
      terms: [],
      themeColor: "#000000",
    },
  };
}

describe("GET /api/members/[cardCode]", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns group discounts, then club discounts once each, without writing them to the log", async () => {
    mocks.card.mockResolvedValue({
      cardCode: "ABC123",
      isActive: true,
      player: {
        id: "22222222-2222-4222-8222-222222222222",
        clubId,
        fullName: "Player",
        teamGroup: 2015,
        status: "paid",
        remainingTrainingCredits: 0,
        firstBillingMonth: null,
        lastPaymentDate: null,
        images: [],
        club: { id: clubId, name: "Club", paymentWorkflow: "calendar_month", playerFields: [], imageUrl: null, emblemUrl: null },
      },
    });
    mocks.discounts
      .mockResolvedValueOnce([discountConfig("group", "Group partner")])
      .mockResolvedValueOnce([discountConfig("group", "Group partner"), discountConfig("club", "Club partner")]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const response = await GET(new NextRequest("http://localhost/api/members/abc123"), {
      params: Promise.resolve({ cardCode: "abc123" }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.discounts.map((item: { name: string }) => item.name)).toEqual(["Group partner", "Club partner"]);
    expect(log).not.toHaveBeenCalled();
  });
});
