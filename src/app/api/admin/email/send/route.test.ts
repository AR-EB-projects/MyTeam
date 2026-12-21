import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: vi.fn(async () => ({ roles: ["admin"] })) }));

beforeEach(() => {
  vi.stubEnv("BREVO_API_KEY", "synthetic");
  vi.stubEnv("BREVO_SENDER_EMAIL", "sender@example.invalid");
  vi.stubEnv("APP_BASE_URL", "http://localhost");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function request(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/admin/email/send", {
    method: "POST", headers: { cookie: "admin_session=test" }, body: JSON.stringify({ email: "test@example.invalid", ...body }),
  });
}

it.each([{ template: "manual", subject: "Synthetic", message: "Synthetic" }, { template: "confirmation", name: "Synthetic" }])("blocks both templates and preserves successful production requests", async body => {
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("APP_ENV", "ci");
  const blocked = await POST(request(body));
  expect(blocked.status).toBe(503);
  expect(await blocked.json()).toMatchObject({ code: "INTEGRATION_DISABLED", success: false });
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv("APP_ENV", "production");
  expect(await (await POST(request(body))).json()).toEqual({ success: true });
  expect(fetch).toHaveBeenCalledOnce();
});

it("keeps local validation first only on the disabled path", async () => {
  vi.stubEnv("BREVO_API_KEY", undefined);
  vi.stubEnv("APP_ENV", "ci");
  expect((await POST(request({ template: "manual" }))).status).toBe(400);
  vi.stubEnv("APP_ENV", "production");
  expect((await POST(request({ template: "manual" }))).status).toBe(500);
});
