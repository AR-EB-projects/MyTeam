import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";
const mocks = vi.hoisted(() => ({ token: vi.fn(), players: vi.fn(), upload: vi.fn(), destroy: vi.fn() }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: async () => ({ roles: ["admin"] }) }));
vi.mock("@/lib/googleAuth", () => ({ getGoogleServiceAccountToken: mocks.token }));
vi.mock("@/lib/db", () => ({ prisma: { player: { findMany: mocks.players } } }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { upload_stream: mocks.upload, destroy: mocks.destroy } } }));

beforeEach(() => { vi.resetAllMocks(); mocks.token.mockResolvedValue("synthetic"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function request(folderId: string) {
  return new NextRequest("http://localhost/api/admin/members/import-drive-photos", {
    method: "POST", headers: { cookie: "admin_session=test" }, body: JSON.stringify({ folderId }),
  });
}

it("validates the folder and stops before OAuth when disabled", async () => {
  vi.stubEnv("APP_ENV", "ci");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect((await POST(request(""))).status).toBe(400);
  const response = await POST(request("synthetic"));
  expect(response.status).toBe(503);
  expect(mocks.token).not.toHaveBeenCalled();
  expect(mocks.players).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("checks policy between Drive listing pages", async () => {
  vi.stubEnv("APP_ENV", "production");
  const fetch = vi.fn(async () => {
    vi.stubEnv("APP_ENV", "ci");
    return Response.json({ files: [], nextPageToken: "synthetic" });
  });
  vi.stubGlobal("fetch", fetch);
  expect((await POST(request("synthetic"))).status).toBe(503);
  expect(fetch).toHaveBeenCalledOnce();
  expect(mocks.players).not.toHaveBeenCalled();
  expect(mocks.upload).not.toHaveBeenCalled();
});
