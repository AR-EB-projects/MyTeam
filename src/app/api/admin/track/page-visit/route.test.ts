import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: vi.fn(async () => ({ roles: ["coach"] })) }));
vi.mock("@/lib/db", () => ({ prisma: { club: { findUnique: vi.fn(async () => ({ name: "Synthetic" })) } } }));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each(["ci", "production"])("checks the runtime before the visit transport", async appEnv => {
  vi.stubEnv("APP_ENV", appEnv);
  vi.stubEnv("N8N_WEBHOOK_URL", "https://example.invalid/webhook");
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  const response = await POST(new NextRequest("http://localhost/api/admin/track/page-visit", {
    method: "POST", headers: { cookie: "admin_session=test" }, body: JSON.stringify({ clubId: "synthetic" }),
  }));
  expect(await response.json()).toEqual(appEnv === "production" ? { success: true } : { success: true, webhookSent: false, suppressed: true });
  expect(fetch).toHaveBeenCalledTimes(appEnv === "production" ? 1 : 0);
});
