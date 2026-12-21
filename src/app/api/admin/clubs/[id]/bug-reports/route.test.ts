import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  clubFind: vi.fn(),
  groupFind: vi.fn(),
  playerFind: vi.fn(),
  list: vi.fn(),
  count: vi.fn(),
  markDone: vi.fn(),
  publish: vi.fn(),
  after: vi.fn(),
  notifyResolved: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/lib/bugReportPush", () => ({ notifyReporterOfResolvedBugReport: mocks.notifyResolved }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("@/lib/db", () => ({
  prisma: { club: { findUnique: mocks.clubFind }, coachGroup: { findFirst: mocks.groupFind }, player: { findFirst: mocks.playerFind } },
}));
vi.mock("@/lib/clubBugReports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clubBugReports")>()),
  listClubBugReports: mocks.list,
  countClubBugReports: mocks.count,
  markClubBugReportDone: mocks.markDone,
}));
vi.mock("@/lib/bugReportEvents", () => ({ publishBugReportChanged: mocks.publish }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: vi.fn() }));

import { BugReportError } from "@/lib/bugReports";
import { GET } from "./route";
import { PATCH } from "./[reportId]/route";

const BASE = "http://localhost";
const CLUB_ID = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
const GROUP_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const REPORT_ID = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";

function getRequest(query = "", cookie: string | null = "admin_session=token") {
  return [
    new NextRequest(`${BASE}/api/admin/clubs/${CLUB_ID}/bug-reports${query}`, { headers: cookie ? { cookie } : {} }),
    { params: Promise.resolve({ id: CLUB_ID }) },
  ] as const;
}

function patchRequest(body: unknown, init: { origin?: string | null; reportId?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", cookie: "admin_session=token" };
  if (init.origin !== null) headers.origin = init.origin ?? BASE;
  const reportId = init.reportId ?? REPORT_ID;
  return [
    new NextRequest(`${BASE}/api/admin/clubs/${CLUB_ID}/bug-reports/${reportId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: CLUB_ID, reportId }) },
  ] as const;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("APP_BASE_URL", "");
  mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"] });
  mocks.clubFind.mockResolvedValue({ id: CLUB_ID });
  mocks.groupFind.mockResolvedValue({ id: GROUP_ID });
  mocks.list.mockResolvedValue({ items: [], counts: { active: 0, resolved: 0 } });
  mocks.count.mockResolvedValue({ active: 2, resolved: 1 });
  mocks.markDone.mockResolvedValue({ report: { id: REPORT_ID }, changed: true });
});

describe("GET /api/admin/clubs/[id]/bug-reports", () => {
  it("returns 401 without a session", async () => {
    mocks.session.mockResolvedValue(null);
    const response = await GET(...getRequest("", null));
    expect(response.status).toBe(401);
  });

  it("lists the active reports of the club level for a coach", async () => {
    const response = await GET(...getRequest());
    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith({ clubId: CLUB_ID, coachGroupId: null }, "active", 1);
  });

  it("passes the page number and sends a bad one to page 1", async () => {
    await GET(...getRequest("?page=3"));
    expect(mocks.list).toHaveBeenLastCalledWith({ clubId: CLUB_ID, coachGroupId: null }, "active", 3);
    await GET(...getRequest("?page=abc"));
    expect(mocks.list).toHaveBeenLastCalledWith({ clubId: CLUB_ID, coachGroupId: null }, "active", 1);
  });

  it("lists the resolved reports of a group", async () => {
    await GET(...getRequest(`?view=resolved&coachGroupId=${GROUP_ID}`));
    expect(mocks.groupFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id: GROUP_ID, clubId: CLUB_ID } }));
    expect(mocks.list).toHaveBeenCalledWith({ clubId: CLUB_ID, coachGroupId: GROUP_ID }, "resolved", 1);
  });

  it("returns only the counts for the button", async () => {
    const response = await GET(...getRequest("?view=count"));
    expect(await response.json()).toEqual({ counts: { active: 2, resolved: 1 } });
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("returns 404 for a group of another club", async () => {
    mocks.groupFind.mockResolvedValue(null);
    const response = await GET(...getRequest(`?coachGroupId=${GROUP_ID}`));
    expect(response.status).toBe(404);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("returns 404 for a club that does not exist or a bad group ID", async () => {
    mocks.clubFind.mockResolvedValue(null);
    expect((await GET(...getRequest())).status).toBe(404);
    expect((await GET(...getRequest("?coachGroupId=abc"))).status).toBe(404);
  });
});

describe("PATCH /api/admin/clubs/[id]/bug-reports/[reportId]", () => {
  it("marks the report as done in the group scope and sends a live event", async () => {
    const response = await PATCH(...patchRequest({ done: true, coachGroupId: GROUP_ID }));
    expect(response.status).toBe(200);
    expect(mocks.markDone).toHaveBeenCalledWith(REPORT_ID, { clubId: CLUB_ID, coachGroupId: GROUP_ID });
    // The live event goes to the admin page and to the club page of this scope.
    expect(mocks.publish).toHaveBeenCalledWith("updated", REPORT_ID, { clubId: CLUB_ID, coachGroupId: GROUP_ID });
  });

  it.each([null, GROUP_ID])("refreshes the shared report scopes when completed from %s", async (coachGroupId) => {
    const report = { id: REPORT_ID, reporterType: "player", status: "resolved" };
    mocks.markDone.mockResolvedValue({ report, changed: true, sharedPlayerId: "player-1" });
    mocks.playerFind.mockResolvedValue({ coachGroups: [{ id: GROUP_ID }, { id: "another-group" }] });

    const response = await PATCH(...patchRequest({ done: true, coachGroupId }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ report });
    expect(mocks.playerFind).toHaveBeenCalledWith({
      where: { id: "player-1", clubId: CLUB_ID },
      select: { coachGroups: { where: { clubId: CLUB_ID }, select: { id: true } } },
    });
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith("updated", REPORT_ID, {
      clubId: CLUB_ID, coachGroupId: null, additionalCoachGroupIds: [GROUP_ID, "another-group"],
    });
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });

  it("tells the reporter after the response that the club resolved the report", async () => {
    const response = await PATCH(...patchRequest({ done: true, coachGroupId: GROUP_ID }));
    expect(response.status).toBe(200);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.notifyResolved).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.notifyResolved).toHaveBeenCalledWith(REPORT_ID, "club");
  });

  it("sends no event and no push when the report was already done", async () => {
    mocks.markDone.mockResolvedValue({ report: { id: REPORT_ID }, changed: false });
    const response = await PATCH(...patchRequest({ done: true, coachGroupId: null }));
    expect(response.status).toBe(200);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("rejects a request from another origin", async () => {
    const response = await PATCH(...patchRequest({ done: true }, { origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(mocks.markDone).not.toHaveBeenCalled();
  });

  it("rejects a body without done: true and a bad report ID", async () => {
    expect((await PATCH(...patchRequest({ done: false }))).status).toBe(400);
    expect((await PATCH(...patchRequest({ done: true }, { reportId: "abc" }))).status).toBe(404);
    expect(mocks.markDone).not.toHaveBeenCalled();
  });

  it("returns the domain error and sends no event", async () => {
    mocks.markDone.mockRejectedValue(new BugReportError("Сигналът вече не е за клуба. Обновете списъка.", 409));
    const response = await PATCH(...patchRequest({ done: true }));
    expect(response.status).toBe(409);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });
});
