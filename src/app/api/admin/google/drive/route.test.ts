import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

const token = vi.hoisted(() => vi.fn(async () => "synthetic"));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: async () => ({ roles: ["admin"] }) }));
vi.mock("@/lib/googleAuth", () => ({ getGoogleServiceAccountToken: token }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each(["photos", "sheets"])("keeps the picker mode and refuses a blocked listing", async mode => {
  const request = new NextRequest(`http://localhost/api/admin/google/drive?mode=${mode}`, { headers: { cookie: "admin_session=test" } });
  const fetch = vi.fn(async (_url: string) => Response.json({ files: [] }));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("APP_ENV", "ci");
  expect((await GET(request)).status).toBe(503);
  expect(fetch).not.toHaveBeenCalled();
  expect(token).not.toHaveBeenCalled();
  vi.stubEnv("APP_ENV", "production");
  expect(await (await GET(request)).json()).toEqual({ folders: [], sheets: [], images: [] });
  expect(fetch).toHaveBeenCalledOnce();
  const url = new URL(fetch.mock.calls[0][0]);
  expect(url.searchParams.get("q")).toContain(mode === "photos" ? "image/" : "spreadsheet");
});
