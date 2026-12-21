import { afterEach, expect, it, vi } from "vitest";
import AdminMembersPage from "./page";

const mocks = vi.hoisted(() => ({ after: vi.fn(), club: vi.fn(), session: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "synthetic" }) }) }));
vi.mock("@/lib/db", () => ({ prisma: { club: { findUnique: mocks.club } } }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("./page.client", () => ({ default: () => null }));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("passes the runtime decision and checks again inside the deferred coach callback", async () => {
  vi.stubEnv("APP_ENV", "production");
  vi.stubEnv("N8N_WEBHOOK_URL", "https://example.invalid/webhook");
  mocks.club.mockResolvedValue({ name: "Synthetic", notifyOnCoachVisit: true });
  mocks.session.mockResolvedValue({ roles: ["coach"] });
  const fetch = vi.fn(async () => new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetch);
  const page = await AdminMembersPage({ searchParams: Promise.resolve({ clubId: "synthetic" }) });
  expect(page.props.deliveryDisabled).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv("APP_ENV", "ci");
  await mocks.after.mock.calls[0][0]();
  expect(fetch).not.toHaveBeenCalled();
  const blockedPage = await AdminMembersPage({ searchParams: Promise.resolve({ clubId: "synthetic" }) });
  expect(blockedPage.props.deliveryDisabled).toBe(true);
  await mocks.after.mock.calls[1][0]();
  expect(fetch).not.toHaveBeenCalled();
});
