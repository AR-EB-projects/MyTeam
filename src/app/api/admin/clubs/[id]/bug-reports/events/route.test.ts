import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  clubFind: vi.fn(),
  groupFind: vi.fn(),
}));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("@/lib/db", () => ({
  prisma: { club: { findUnique: mocks.clubFind }, coachGroup: { findFirst: mocks.groupFind } },
}));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: vi.fn() }));

import { publishBugReportChanged } from "@/lib/bugReportEvents";
import { GET } from "./route";

const BASE = "http://localhost";
const CLUB_ID = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
const GROUP_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const REPORT_ID = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";

function eventsRequest(query = "", cookie: string | null = "admin_session=token") {
  const controller = new AbortController();
  const request = new NextRequest(`${BASE}/api/admin/clubs/${CLUB_ID}/bug-reports/events${query}`, {
    headers: cookie ? { cookie } : {},
    signal: controller.signal,
  });
  return { args: [request, { params: Promise.resolve({ id: CLUB_ID }) }] as const, controller };
}

describe("GET /api/admin/clubs/[id]/bug-reports/events", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"] });
    mocks.clubFind.mockResolvedValue({ id: CLUB_ID });
    mocks.groupFind.mockResolvedValue({ id: GROUP_ID });
  });

  it("rejects a request without a session or with another role", async () => {
    expect((await GET(...eventsRequest("", null).args)).status).toBe(401);
    mocks.session.mockResolvedValue({ sub: "x", roles: ["viewer"] });
    expect((await GET(...eventsRequest().args)).status).toBe(403);
  });

  it("rejects a group of another club and a club that does not exist", async () => {
    mocks.groupFind.mockResolvedValue(null);
    expect((await GET(...eventsRequest(`?coachGroupId=${GROUP_ID}`).args)).status).toBe(404);
    expect(mocks.groupFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id: GROUP_ID, clubId: CLUB_ID } }));
    mocks.clubFind.mockResolvedValue(null);
    expect((await GET(...eventsRequest().args)).status).toBe(404);
  });

  it("streams only the changes of its scope and stops when the page closes", async () => {
    const { args, controller } = eventsRequest(`?coachGroupId=${GROUP_ID}`);
    const response = await GET(...args);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toContain("no-store");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const next = async () => JSON.parse(decoder.decode((await reader.read()).value).replace(/^data: /, "").trim());

    expect(await next()).toMatchObject({ type: "connected" });
    // A club-level change is not for the group page.
    publishBugReportChanged("updated", "other", { clubId: CLUB_ID, coachGroupId: null });
    publishBugReportChanged("updated", REPORT_ID, { clubId: CLUB_ID, coachGroupId: GROUP_ID });
    expect(await next()).toEqual({ type: "club-bug-report-changed", reportId: REPORT_ID, timestamp: expect.any(Number) });

    controller.abort();
    expect((await reader.read()).done).toBe(true);
    expect(() => publishBugReportChanged("updated", REPORT_ID, { clubId: CLUB_ID, coachGroupId: GROUP_ID })).not.toThrow();
  });
});
