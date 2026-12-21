import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ card: vi.fn(), lookup: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/memberPayment", () => ({ resolveMemberPaymentIntent: async () => ({ paidFor: new Date("2026-12-01"), paidThrough: null, paidDates: [new Date("2026-12-01")] }) }));
vi.mock("@/lib/db", () => ({ prisma: { card: { findFirst: mocks.card }, irisPayment: { findFirst: mocks.lookup, create: mocks.create } } }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("validates date and member ownership before blocking saved-link reuse", async () => {
  vi.stubEnv("APP_ENV", "ci");
  const post = (body: unknown) => POST(new NextRequest("http://localhost/api/members/CARD/irispay/payment", {
    method: "POST", body: JSON.stringify(body),
  }), { params: Promise.resolve({ cardCode: "CARD" }) });
  expect((await post({})).status).toBe(400);
  mocks.card.mockResolvedValueOnce(null);
  expect((await post({ paidFor: "2026-12-01" })).status).toBe(404);
  mocks.card.mockResolvedValueOnce({ player: { clubId: "synthetic" } });
  const response = await post({ paidFor: "2026-12-01" });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: "INTEGRATION_DISABLED" });
  expect(mocks.lookup).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it.each([false, true])("reuses a saved link without dispatch or writes (late denial: %s)", async lateDenial => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("IRISPAY_CLUB_ID", "synthetic");
  vi.stubEnv("IRISPAY_ENABLED", "true");
  vi.stubEnv("IRISPAY_REPAYABLE", "true");
  vi.stubGlobal("fetch", vi.fn());
  mocks.card.mockResolvedValueOnce({ player: {
    id: "player", clubId: "synthetic", fullName: "Synthetic", paymentAmount: "20",
    club: { paymentWorkflow: "monthly", defaultPaymentAmount: "20" },
  } });
  mocks.lookup.mockImplementationOnce(async () => {
    if (lateDenial) vi.stubEnv("APP_ENV", "ci");
    return { id: "link", orderId: "order", paymentHash: "hash", paymentLink: "https://example.invalid/link", amount: "20", status: "WAITING", currency: "EUR", rawCreatePayload: { createOptions: { repayable: true } } };
  });
  const result = await POST(new NextRequest("http://localhost/api/members/CARD/irispay/payment", {
    method: "POST", body: JSON.stringify({ paidFor: "2026-12-01" }),
  }), { params: Promise.resolve({ cardCode: "CARD" }) });
  expect(result.status).toBe(lateDenial ? 503 : 200);
  expect(await result.json()).toMatchObject(lateDenial ? { code: "INTEGRATION_DISABLED" } : { success: true, payment: { id: "link", paymentHash: "hash" } });
  expect(mocks.lookup).toHaveBeenCalledOnce();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
