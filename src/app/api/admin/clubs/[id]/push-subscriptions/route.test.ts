import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST, DELETE } from "./route";

const mocks = vi.hoisted(() => ({ session: vi.fn(), club: vi.fn(), group: vi.fn(), active: vi.fn(), save: vi.fn(), deactivate: vi.fn() }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("@/lib/db", () => ({ prisma: { club: { findUnique: mocks.club }, coachGroup: { findFirst: mocks.group } } }));
vi.mock("@/lib/push/adminService", () => ({
  isAdminPushSubscriptionActive: mocks.active, saveAdminPushSubscription: mocks.save, deactivateAdminPushSubscription: mocks.deactivate,
}));
const clubId = "synthetic";
const groupId = "11111111-1111-4111-8111-111111111111";
const endpoint = "https://example.invalid/synthetic";
const base = "http://localhost/api/admin/clubs/synthetic/push-subscriptions";
const context = { params: Promise.resolve({ id: clubId }) };
const headers = { cookie: "admin_session=test" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_ENV", "ci");
  mocks.session.mockResolvedValue({ roles: ["coach"] });
  mocks.club.mockResolvedValue({ id: clubId });
  mocks.group.mockResolvedValue({ id: groupId });
  mocks.active.mockResolvedValue(true);
});
afterEach(() => vi.unstubAllEnvs());

it("preserves authorization, validation and local subscription state while blocked", async () => {
  expect((await GET(new NextRequest(base + "?statusOnly=1"), context)).status).toBe(401);
  expect((await GET(new NextRequest(base + "?statusOnly=1", { headers }), context)).status).toBe(400);
  const url = base + "?" + new URLSearchParams({ endpoint, coachGroupId: groupId });
  const result = await GET(new NextRequest(url, { headers }), context);
  expect(await result.json()).toEqual({ success: true, isActive: true, deliveryDisabled: true });
  expect(mocks.active).toHaveBeenCalledWith(clubId, endpoint, groupId);
  expect(result.headers.get("cache-control")).toBe("no-store");
  const registration = await POST(new NextRequest(base, { method: "POST", headers,
    body: JSON.stringify({ subscription: { endpoint, keys: { p256dh: "key", auth: "auth" } }, coachGroupId: groupId }),
  }), context);
  expect(registration.status).toBe(503);
  expect(mocks.save).not.toHaveBeenCalled();
  const removed = await DELETE(new NextRequest(base, { method: "DELETE", headers, body: JSON.stringify({ endpoint }) }), context);
  expect(removed.status).toBe(200);
  expect(mocks.deactivate).toHaveBeenCalledWith(clubId, endpoint);
});

it("keeps the production endpoint response and missing endpoint error", async () => {
  vi.stubEnv("APP_ENV", "production");
  const response = await GET(new NextRequest(base + "?endpoint=" + encodeURIComponent(endpoint), { headers }), context);
  expect(await response.json()).toEqual({ success: true, isActive: true });
  expect(response.headers.get("cache-control")).toBeNull();
  expect((await GET(new NextRequest(base + "?statusOnly=1", { headers }), context)).status).toBe(400);
});
