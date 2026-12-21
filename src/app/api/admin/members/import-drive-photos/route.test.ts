import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";
const mocks = vi.hoisted(() => ({ token: vi.fn(), players: vi.fn(), upload: vi.fn(), destroy: vi.fn(), transaction: vi.fn(), deleteImages: vi.fn(), createImage: vi.fn() }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: async () => ({ roles: ["admin"] }) }));
vi.mock("@/lib/googleAuth", () => ({ getGoogleServiceAccountToken: mocks.token }));
vi.mock("@/lib/db", () => ({ prisma: { player: { findMany: mocks.players }, image: { deleteMany: mocks.deleteImages, create: mocks.createImage }, $transaction: mocks.transaction } }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { upload_stream: mocks.upload, destroy: mocks.destroy } } }));

beforeEach(() => { vi.resetAllMocks(); mocks.token.mockResolvedValue("synthetic"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function request(folderId: string, overwrite = false) {
  return new NextRequest("http://localhost/api/admin/members/import-drive-photos", {
    method: "POST", headers: { cookie: "admin_session=test" }, body: JSON.stringify({ folderId, overwrite }),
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

it.each([false, true])("downloads, uploads and replaces photos in order (late denial: %s)", async lateDenial => {
  vi.stubEnv("APP_ENV", "production");
  const operations: string[] = [];
  const files = [{ id: "a", name: "Synthetic One.png" }, { id: "b", name: "Synthetic Two.png" }];
  const fetch = vi.fn(async (url: string) => {
    if (!url.includes("alt=media")) return Response.json({ files });
    operations.push("download");
    return new Response("synthetic image", { headers: { "content-type": "image/png" } });
  });
  vi.stubGlobal("fetch", fetch);
  mocks.players.mockResolvedValue([
    { id: "a", fullName: "Synthetic One", images: [{ imageUrl: "players/old.webp", isAdminView: true }] },
    { id: "b", fullName: "Synthetic Two", images: [] },
  ]);
  mocks.upload.mockImplementation((_options, callback) => ({
    end: (buffer: Buffer) => {
      expect(buffer.toString()).toBe("synthetic image");
      operations.push("upload");
      callback(null, { secure_url: "https://res.cloudinary.com/synthetic/image/upload/v1/players/new.webp" });
    },
  }));
  mocks.transaction.mockImplementation(async () => {
    operations.push("replace");
  });
  mocks.destroy.mockImplementation(async () => {
    operations.push("cleanup");
    if (lateDenial) vi.stubEnv("APP_ENV", "ci");
    return { result: "ok" };
  });
  const response = await POST(request("synthetic", true));
  expect(response.status).toBe(lateDenial ? 503 : 200);
  expect(await response.json()).toMatchObject({ updated: lateDenial ? 1 : 2 });
  expect(operations).toEqual(["download", "upload", "replace", "cleanup", ...(lateDenial ? [] : ["download", "upload", "replace"])]);
  expect(mocks.transaction).toHaveBeenCalledTimes(lateDenial ? 1 : 2);
  expect(mocks.createImage).toHaveBeenCalledTimes(lateDenial ? 1 : 2);
  expect(mocks.deleteImages).toHaveBeenCalledTimes(lateDenial ? 1 : 2);
  expect(mocks.destroy).toHaveBeenCalledExactlyOnceWith("players/old", { resource_type: "image", invalidate: true });
  expect(fetch).toHaveBeenCalledTimes(lateDenial ? 2 : 3);
});
