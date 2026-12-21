import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ session: vi.fn(), save: vi.fn(), deactivate: vi.fn(), isActive: vi.fn() }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("@/lib/push/platformAdminService", () => ({
  savePlatformAdminPushSubscription: mocks.save,
  deactivatePlatformAdminPushSubscription: mocks.deactivate,
  isPlatformAdminPushSubscriptionActive: mocks.isActive,
}));

import { DELETE, GET, POST } from "./route";

const BASE = "http://localhost/api/admin/bug-reports/push-subscription";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc";
const subscription = { endpoint: ENDPOINT, keys: { p256dh: "p", auth: "a" } };

function send(method: "POST" | "DELETE", body: unknown, origin: string | null = "http://localhost") {
  const headers: Record<string, string> = { "content-type": "application/json", cookie: "admin_session=token", "user-agent": "Mozilla/5.0 (Windows NT 10.0)" };
  if (origin) headers.origin = origin;
  return new NextRequest(BASE, { method, headers, body: JSON.stringify(body) });
}

beforeEach(() => {
    vi.stubEnv("APP_ENV", "production");
  vi.resetAllMocks();
  vi.stubEnv("APP_BASE_URL", "");
  mocks.session.mockResolvedValue({ sub: "admin-1", roles: ["admin"] });
  mocks.save.mockResolvedValue({ id: "s1", isActive: true });
  mocks.deactivate.mockResolvedValue({ count: 1 });
  mocks.isActive.mockResolvedValue(true);
});

describe("bug report push subscription API", () => {
  it("returns 401 without a session and 403 for a coach", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await GET(new NextRequest(`${BASE}?endpoint=${ENDPOINT}`))).status).toBe(401);
    mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"] });
    expect((await GET(new NextRequest(`${BASE}?endpoint=${ENDPOINT}`, { headers: { cookie: "admin_session=t" } }))).status).toBe(403);
    expect((await POST(send("POST", { subscription }))).status).toBe(403);
    expect((await DELETE(send("DELETE", { endpoint: ENDPOINT }))).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.deactivate).not.toHaveBeenCalled();
  });

  it("tells if this device is turned on", async () => {
    const response = await GET(new NextRequest(`${BASE}?endpoint=${encodeURIComponent(ENDPOINT)}`, { headers: { cookie: "admin_session=t" } }));
    expect(await response.json()).toEqual({ isActive: true });
    expect(mocks.isActive).toHaveBeenCalledWith(ENDPOINT);
    expect((await GET(new NextRequest(BASE, { headers: { cookie: "admin_session=t" } }))).status).toBe(400);
  });

  it("saves the device with the admin user", async () => {
    const response = await POST(send("POST", { subscription }));
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin-1", subscription: expect.objectContaining({ endpoint: ENDPOINT }) }));
  });

  it("rejects another origin, a bad body, and an endpoint that is not HTTPS", async () => {
    expect((await POST(send("POST", { subscription }, "https://evil.example"))).status).toBe(403);
    expect((await POST(send("POST", { subscription }, null))).status).toBe(403);
    expect((await POST(send("POST", { subscription: { endpoint: ENDPOINT } }))).status).toBe(400);
    expect((await POST(send("POST", { subscription: { ...subscription, endpoint: "http://10.0.0.1/x" } }))).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("turns off only this device", async () => {
    expect((await DELETE(send("DELETE", { endpoint: ENDPOINT }))).status).toBe(200);
    expect(mocks.deactivate).toHaveBeenCalledWith(ENDPOINT);
    expect((await DELETE(send("DELETE", {}))).status).toBe(400);
    expect((await DELETE(send("DELETE", { endpoint: ENDPOINT }, "https://evil.example"))).status).toBe(403);
  });
});

afterEach(() => vi.unstubAllEnvs());

it("blocks registration while preserving active status and authorized deletion", async () => {
  vi.stubEnv("APP_ENV", "ci");
  expect((await GET(new NextRequest(BASE + "?statusOnly=1", { headers: { cookie: "admin_session=t" } }))).status).toBe(400);
  const response = await GET(new NextRequest(`${BASE}?endpoint=${encodeURIComponent(ENDPOINT)}`, { headers: { cookie: "admin_session=t" } }));
  expect(await response.json()).toEqual({ isActive: true, deliveryDisabled: true });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect((await POST(send("POST", { subscription }))).status).toBe(503);
  expect(mocks.save).not.toHaveBeenCalled();
  expect((await DELETE(send("DELETE", { endpoint: ENDPOINT }))).status).toBe(200);
  expect(mocks.deactivate).toHaveBeenCalledWith(ENDPOINT);
});
