import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

const payment = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ prisma: { irisPayment: { findUnique: payment } } }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("checks QR ownership first and never fetches a disabled QR image", async () => {
  vi.stubEnv("APP_ENV", "ci");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const get = () => GET(new NextRequest("http://localhost/api/members/CARD/irispay/payment/synthetic/qr"),
    { params: Promise.resolve({ cardCode: "CARD", paymentHash: "synthetic" }) });
  payment.mockResolvedValueOnce({ player: { cards: [] } });
  expect((await get()).status).toBe(404);
  payment.mockResolvedValueOnce({ clubId: "synthetic", player: { cards: [{ cardCode: "CARD" }] } });
  expect((await get()).status).toBe(503);
  expect(fetch).not.toHaveBeenCalled();
});
