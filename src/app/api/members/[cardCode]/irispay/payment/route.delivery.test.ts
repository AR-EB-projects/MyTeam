import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ card: vi.fn(), lookup: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { card: { findFirst: mocks.card }, irisPayment: { findFirst: mocks.lookup, create: mocks.create } } }));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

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
