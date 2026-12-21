import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  list: vi.fn(),
  clubs: vi.fn(),
  allClubs: vi.fn(),
  update: vi.fn(),
  playerFind: vi.fn(),
  after: vi.fn(),
  notifyResolved: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/lib/bugReportPush", () => ({ notifyReporterOfResolvedBugReport: mocks.notifyResolved }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("@/lib/bugReportAdmin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bugReportAdmin")>();
  return { ...actual, listBugReports: mocks.list, listBugReportClubs: mocks.clubs, listAllClubsForBugReports: mocks.allClubs, updateBugReport: mocks.update };
});
vi.mock("@/lib/db", () => ({ prisma: { player: { findFirst: mocks.playerFind } } }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: vi.fn() }));

import { GET } from "./route";
import { PATCH } from "./[id]/route";
import { GET as GET_CLUBS } from "./clubs/route";
import { GET as GET_EVENTS } from "./events/route";
import { subscribeAdminNotificationEvents } from "@/lib/adminNotificationEvents";
import { subscribeBugReportEvents, subscribeClubBugReportEvents } from "@/lib/bugReportEvents";

const REPORT_ID = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const BASE = "http://localhost";

function getRequest(query = "", cookie = "admin_session=token") {
  return new NextRequest(`${BASE}/api/admin/bug-reports${query}`, { headers: cookie ? { cookie } : {} });
}

function patchRequest(body: unknown, init: { id?: string; origin?: string | null; cookie?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", cookie: init.cookie ?? "admin_session=token" };
  if (init.origin !== null) headers.origin = init.origin ?? BASE;
  const id = init.id ?? REPORT_ID;
  return [
    new NextRequest(`${BASE}/api/admin/bug-reports/${id}`, {
      method: "PATCH",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  ] as const;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Compare the origin with the request URL, not with the local .env value.
  vi.stubEnv("APP_BASE_URL", "");
  mocks.session.mockResolvedValue({ sub: "admin-1", roles: ["admin"] });
  mocks.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10, statusCounts: {} });
  mocks.update.mockResolvedValue({ report: { id: REPORT_ID, status: "resolved" }, resolvedNow: false });
});

describe("GET /api/admin/bug-reports", () => {
  it("lists reports for a platform admin with parsed filters", async () => {
    const response = await GET(getRequest("?status=resolved&kind=problem&page=2"));
    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ status: "resolved", kind: "problem", clubId: null, page: 2 }));
  });

  it("rejects requests without a session", async () => {
    const response = await GET(getRequest("", ""));
    expect(response.status).toBe(401);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("rejects coaches, also when they are coaches of the club in the filter", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"], defaultClubId: "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10" });
    const response = await GET(getRequest("?clubId=8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10"));
    expect(response.status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("hides database errors", async () => {
    mocks.list.mockRejectedValue(new Error("connection lost"));
    const response = await GET(getRequest());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Сигналите не бяха заредени." });
  });
});

describe("PATCH /api/admin/bug-reports/[id]", () => {
  it("saves the status and the note", async () => {
    const response = await PATCH(...patchRequest({ status: "resolved", adminNote: " готово " }));
    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith(REPORT_ID, { status: "resolved", adminNote: "готово" });
    expect(await response.json()).toEqual({ report: { id: REPORT_ID, status: "resolved" } });
  });

  it("tells the reporter after the response only when the save resolves the report", async () => {
    mocks.update.mockResolvedValueOnce({ report: { id: REPORT_ID, status: "resolved" }, resolvedNow: true });
    expect((await PATCH(...patchRequest({ status: "resolved" }))).status).toBe(200);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await mocks.after.mock.calls[0][0]();
    expect(mocks.notifyResolved).toHaveBeenCalledWith(REPORT_ID, "myteam");

    // A note on a report that is already resolved sends nothing.
    expect((await PATCH(...patchRequest({ status: "resolved", adminNote: "ok" }))).status).toBe(200);
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });

  it("sends a live event after a save, and none when the save fails", async () => {
    const events: unknown[] = [];
    const unsubscribe = subscribeBugReportEvents((event) => events.push(event));
    try {
      expect((await PATCH(...patchRequest({ status: "resolved" }))).status).toBe(200);
      expect(events).toEqual([expect.objectContaining({ change: "updated", reportId: REPORT_ID })]);
      expect((await PATCH(...patchRequest({ status: "deleted" }))).status).toBe(400);
      expect(events).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });

  it("sends the live event to the club page of the report scope only", async () => {
    const CLUB = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
    const GROUP = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    mocks.update.mockResolvedValueOnce({ report: { id: REPORT_ID, status: "club_issue", clubId: CLUB, coachGroupId: GROUP }, resolvedNow: false });
    const group: unknown[] = [];
    const clubLevel: unknown[] = [];
    const stopGroup = subscribeClubBugReportEvents(CLUB, GROUP, (event) => group.push(event));
    const stopClub = subscribeClubBugReportEvents(CLUB, null, (event) => clubLevel.push(event));
    try {
      expect((await PATCH(...patchRequest({ status: "club_issue" }))).status).toBe(200);
      expect(group).toEqual([expect.objectContaining({ type: "club-bug-report-changed", reportId: REPORT_ID })]);
      expect(clubLevel).toEqual([]);
    } finally {
      stopGroup();
      stopClub();
    }
  });

  it("refreshes the club page and the current group page when the team assigns a player report", async () => {
    const clubId = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
    const groupId = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    mocks.update.mockResolvedValueOnce({
      report: { id: REPORT_ID, reporterType: "player", playerId: "player-1", clubId, coachGroupId: null },
      resolvedNow: false,
      notifiedClubId: clubId,
    });
    mocks.playerFind.mockResolvedValueOnce({ coachGroups: [{ id: groupId }] });
    const onClub = vi.fn();
    const onGroup = vi.fn();
    const stopClub = subscribeClubBugReportEvents(clubId, null, onClub);
    const stopGroup = subscribeClubBugReportEvents(clubId, groupId, onGroup);
    try {
      expect((await PATCH(...patchRequest({ status: "club_issue" }))).status).toBe(200);
      for (const listener of [onClub, onGroup]) {
        expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reportId: REPORT_ID }));
      }
    } finally {
      stopClub();
      stopGroup();
    }
  });

  it("refreshes the assigned club bell only when the save creates a notification", async () => {
    const clubId = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
    const report = { id: REPORT_ID, status: "club_issue", clubId };
    mocks.update.mockResolvedValueOnce({ report, resolvedNow: false, notifiedClubId: clubId });
    mocks.update.mockResolvedValueOnce({ report, resolvedNow: false, notifiedClubId: null });
    const onClubEvent = vi.fn();
    const onOtherClubEvent = vi.fn();
    const stopClub = subscribeAdminNotificationEvents(clubId, onClubEvent);
    const stopOtherClub = subscribeAdminNotificationEvents("other-club", onOtherClubEvent);
    try {
      expect((await PATCH(...patchRequest({ status: "club_issue" }))).status).toBe(200);
      expect((await PATCH(...patchRequest({ status: "club_issue" }))).status).toBe(200);
      expect(onClubEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "notification-created", clubId }));
      expect(onOtherClubEvent).not.toHaveBeenCalled();
    } finally {
      stopClub();
      stopOtherClub();
    }
  });

  it("passes a status conflict through as 409", async () => {
    const { BugReportError } = await import("@/lib/bugReports");
    mocks.update.mockRejectedValueOnce(new BugReportError("Друг човек промени статуса на сигнала.", 409));
    const events: unknown[] = [];
    const unsubscribe = subscribeBugReportEvents((event) => events.push(event));
    try {
      const response = await PATCH(...patchRequest({ status: "in_progress", expectedStatus: "club_issue" }));
      expect(response.status).toBe(409);
      expect(events).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it("rejects coaches", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"] });
    const response = await PATCH(...patchRequest({ status: "resolved" }));
    expect(response.status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("rejects a missing or foreign origin", async () => {
    for (const origin of [null, "https://evil.example"]) {
      const response = await PATCH(...patchRequest({ status: "resolved" }, { origin }));
      expect(response.status).toBe(403);
    }
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("returns 404 for an ID that is not a UUID", async () => {
    const response = await PATCH(...patchRequest({ status: "resolved" }, { id: "123" }));
    expect(response.status).toBe(404);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("returns 400 for bad JSON and bad values", async () => {
    expect((await PATCH(...patchRequest("{bad"))).status).toBe(400);
    expect((await PATCH(...patchRequest({ status: "deleted" }))).status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("passes the not-found error through", async () => {
    const { BugReportError } = await import("@/lib/bugReports");
    mocks.update.mockRejectedValue(new BugReportError("Сигналът не е намерен.", 404));
    const response = await PATCH(...patchRequest({ status: "resolved" }));
    expect(response.status).toBe(404);
  });
});

describe("GET /api/admin/bug-reports/clubs", () => {
  it("returns clubs for a platform admin", async () => {
    mocks.clubs.mockResolvedValue([{ id: "c", name: "Клуб" }]);
    const response = await GET_CLUBS(getRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ clubs: [{ id: "c", name: "Клуб" }] });
    expect(mocks.allClubs).not.toHaveBeenCalled();
  });

  it("returns every club with all=1, for a new report", async () => {
    mocks.allClubs.mockResolvedValue([{ id: "c", name: "Клуб" }, { id: "d", name: "Друг" }]);
    const response = await GET_CLUBS(new NextRequest(`${BASE}/api/admin/bug-reports/clubs?all=1`, { headers: { cookie: "admin_session=token" } }));
    expect((await response.json()).clubs).toHaveLength(2);
    expect(mocks.clubs).not.toHaveBeenCalled();
  });

  it("rejects coaches", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"] });
    expect((await GET_CLUBS(getRequest())).status).toBe(403);
    expect((await GET_CLUBS(new NextRequest(`${BASE}/api/admin/bug-reports/clubs?all=1`, { headers: { cookie: "admin_session=token" } }))).status).toBe(403);
    expect(mocks.clubs).not.toHaveBeenCalled();
    expect(mocks.allClubs).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/bug-reports/events", () => {
  function eventsRequest(cookie = "admin_session=token") {
    const controller = new AbortController();
    const request = new NextRequest(`${BASE}/api/admin/bug-reports/events`, {
      headers: cookie ? { cookie } : {},
      signal: controller.signal,
    });
    return { request, controller };
  }

  it("rejects requests without a session and coaches", async () => {
    expect((await GET_EVENTS(eventsRequest("").request)).status).toBe(401);
    mocks.session.mockResolvedValue({ sub: "coach-1", roles: ["coach"] });
    expect((await GET_EVENTS(eventsRequest().request)).status).toBe(403);
  });

  it("streams report changes to an admin and stops when the page closes", async () => {
    const { request, controller } = eventsRequest();
    const response = await GET_EVENTS(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const next = async () => JSON.parse(decoder.decode((await reader.read()).value).replace(/^data: /, "").trim());

    expect(await next()).toMatchObject({ type: "connected" });
    const { publishBugReportChanged } = await import("@/lib/bugReportEvents");
    publishBugReportChanged("created", REPORT_ID);
    expect(await next()).toMatchObject({ type: "bug-report-changed", change: "created", reportId: REPORT_ID });

    controller.abort();
    expect((await reader.read()).done).toBe(true);
    // The closed stream is unsubscribed, so a later event does not write to it.
    expect(() => publishBugReportChanged("updated", REPORT_ID)).not.toThrow();
  });
});
