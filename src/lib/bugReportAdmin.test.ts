import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  clubFindMany: vi.fn(),
  count: vi.fn(),
  groupBy: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  findUnique: vi.fn(),
  createNotification: vi.fn(),
}));
vi.mock("@/lib/db", () => {
  const prisma: Record<string, unknown> = {
    bugReport: { findMany: mocks.findMany, count: mocks.count, groupBy: mocks.groupBy, update: mocks.update, updateMany: mocks.updateMany, findUnique: mocks.findUnique },
    club: { findMany: mocks.clubFindMany },
    adminNotification: { create: mocks.createNotification },
  };
  prisma.$transaction = (run: (tx: unknown) => unknown) => run(prisma);
  return { prisma };
});
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: vi.fn() }));

import {
  bugReportFacets,
  listBugReportClubs,
  listBugReports,
  parseBugReportListFilters,
  parseBugReportUpdate,
  sofiaDayStart,
  updateBugReport,
  type BugReportListFilters,
} from "./bugReportAdmin";

const NO_FILTERS: BugReportListFilters = {
  status: null, kind: null, topic: null, reporter: null, priority: null,
  clubId: null, from: null, to: null, sort: "newest", page: 1,
};

const CLUB_ID = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
const REPORT_ID = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
  mocks.count.mockResolvedValue(0);
  mocks.groupBy.mockResolvedValue([]);
});

describe("parseBugReportListFilters", () => {
  it("keeps valid filters", () => {
    const filters = parseBugReportListFilters(new URLSearchParams({
      status: "club_issue", kind: "suggestion", topic: "payments", reporter: "coach", priority: "high",
      clubId: CLUB_ID, from: "2026-11-01", to: "2026-11-29", sort: "priority", page: "3",
    }));
    expect(filters).toEqual({
      status: "club_issue", kind: "suggestion", topic: "payments", reporter: "coach", priority: "high",
      clubId: CLUB_ID, from: "2026-11-01", to: "2026-11-29", sort: "priority", page: 3,
    });
    expect(parseBugReportListFilters(new URLSearchParams({ priority: "none" })).priority).toBe("none");
  });

  it("drops unknown values and bad pages", () => {
    for (const page of ["0", "-1", "1.5", "abc", "999999"]) {
      expect(parseBugReportListFilters(new URLSearchParams({
        status: "done", kind: "toString", topic: "x", reporter: "constructor", priority: "urgent",
        clubId: "not-a-uuid", from: "2026-02-30", to: "29.11.2026", sort: "oldest", page,
      }))).toEqual(NO_FILTERS);
    }
  });
});

describe("listBugReports", () => {
  it("filters the page by status and counts statuses for the other filters only", async () => {
    mocks.count.mockResolvedValue(45);
    mocks.groupBy.mockResolvedValue([
      { status: "new", _count: { _all: 40 } },
      { status: "resolved", _count: { _all: 5 } },
    ]);

    const result = await listBugReports({ ...NO_FILTERS, status: "new", kind: "problem", clubId: CLUB_ID, page: 2 });

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { kind: "problem", clubId: CLUB_ID, status: "new" },
      skip: 10,
      take: 10,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }));
    expect(mocks.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { kind: "problem", clubId: CLUB_ID } }));
    expect(result.statusCounts).toEqual({ new: 40, in_progress: 0, club_issue: 0, resolved: 5, wont_fix: 0 });
    expect(result).toMatchObject({ total: 45, page: 2, pageSize: 10 });
  });

  it("does not filter when no filter is set", async () => {
    await listBugReports(NO_FILTERS);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {}, skip: 0 }));
  });

  it("applies topic, reporter, priority, and Sofia dates with both days included", async () => {
    await listBugReports({
      ...NO_FILTERS, topic: "payments", reporter: "player", priority: "none", from: "2026-11-01", to: "2026-11-29",
    });
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({
      topic: "payments",
      reporterType: "player",
      priority: null,
      // Sofia is UTC+2 in winter.
      createdAt: { gte: new Date("2026-10-31T22:00:00.000Z"), lt: new Date("2026-11-29T22:00:00.000Z") },
    });
  });

  it("sorts by priority with empty priority last", async () => {
    await listBugReports({ ...NO_FILTERS, sort: "priority" });
    expect(mocks.findMany.mock.calls[0][0].orderBy).toEqual([
      { priority: { sort: "asc", nulls: "last" } },
      { createdAt: "desc" },
      { id: "desc" },
    ]);
  });
});

describe("bugReportFacets", () => {
  it("counts each filter without its own value, with the status and the other filters", async () => {
    mocks.groupBy
      .mockResolvedValueOnce([{ kind: "problem", _count: { _all: 3 } }, { kind: "suggestion", _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ topic: "payments", _count: { _all: 2 } }, { topic: null, _count: { _all: 1 } }])
      .mockResolvedValueOnce([{ reporterType: "player", _count: { _all: 2 } }])
      .mockResolvedValueOnce([{ priority: "high", _count: { _all: 1 } }, { priority: null, _count: { _all: 4 } }])
      .mockResolvedValueOnce([{ clubId: CLUB_ID, _count: { _all: 2 } }, { clubId: null, _count: { _all: 1 } }]);

    const facets = await bugReportFacets({ ...NO_FILTERS, status: "new", kind: "problem", topic: "payments", priority: "high" });

    const wheres = mocks.groupBy.mock.calls.map((call) => call[0].where);
    // Kind: no kind filter, but topic, priority, and status stay.
    expect(wheres[0]).toEqual({ topic: "payments", priority: "high", status: "new" });
    // Topic: no topic filter.
    expect(wheres[1]).toEqual({ kind: "problem", priority: "high", status: "new" });
    // Priority: no priority filter.
    expect(wheres[3]).toEqual({ kind: "problem", topic: "payments", status: "new" });

    expect(facets.kind).toEqual({ all: 4, values: { problem: 3, suggestion: 1 } });
    // A report without a topic counts in "all" only.
    expect(facets.topic).toEqual({ all: 3, values: { payments: 2 } });
    expect(facets.reporter).toEqual({ all: 2, values: { player: 2 } });
    expect(facets.priority).toEqual({ all: 5, values: { high: 1, none: 4 } });
    expect(facets.club).toEqual({ all: 3, values: { [CLUB_ID]: 2 } });
  });
});

describe("sofiaDayStart", () => {
  it("uses the summer and winter offsets", () => {
    expect(sofiaDayStart("2026-07-15").toISOString()).toBe("2026-07-14T21:00:00.000Z");
    expect(sofiaDayStart("2026-01-15").toISOString()).toBe("2026-01-14T22:00:00.000Z");
    // The clock changes at 03:00 on these days. Midnight still has the old offset.
    expect(sofiaDayStart("2026-03-29").toISOString()).toBe("2026-03-28T22:00:00.000Z");
    expect(sofiaDayStart("2026-10-25").toISOString()).toBe("2026-10-24T21:00:00.000Z");
  });
});

describe("listBugReportClubs", () => {
  it("returns current names of clubs with reports", async () => {
    mocks.groupBy.mockResolvedValue([{ clubId: CLUB_ID }]);
    mocks.clubFindMany.mockResolvedValue([{ id: CLUB_ID, name: "Клуб" }]);
    expect(await listBugReportClubs()).toEqual([{ id: CLUB_ID, name: "Клуб" }]);
    expect(mocks.clubFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: [CLUB_ID] } } }));
  });

  it("skips the club query when no report has a club", async () => {
    mocks.groupBy.mockResolvedValue([]);
    expect(await listBugReportClubs()).toEqual([]);
    expect(mocks.clubFindMany).not.toHaveBeenCalled();
  });
});

describe("parseBugReportUpdate", () => {
  it("accepts a priority and clears it with null", () => {
    expect(parseBugReportUpdate({ priority: "high" })).toEqual({ priority: "high" });
    expect(parseBugReportUpdate({ priority: null })).toEqual({ priority: null });
    expect(() => parseBugReportUpdate({ priority: "urgent" })).toThrow("Невалиден приоритет.");
  });

  it("accepts the club status", () => {
    expect(parseBugReportUpdate({ status: "club_issue" })).toEqual({ status: "club_issue" });
    expect(parseBugReportUpdate({ status: "club_issue", expectedStatus: "new" })).toEqual({ status: "club_issue", expectedStatus: "new" });
    expect(() => parseBugReportUpdate({ status: "club_issue", expectedStatus: "old" })).toThrow("Невалиден статус.");
  });

  it("accepts a status and a trimmed note", () => {
    expect(parseBugReportUpdate({ status: "resolved", adminNote: "  оправено  " })).toEqual({
      status: "resolved",
      adminNote: "оправено",
    });
  });

  it("clears an empty note", () => {
    expect(parseBugReportUpdate({ adminNote: "   " })).toEqual({ adminNote: null });
    expect(parseBugReportUpdate({ adminNote: null })).toEqual({ adminNote: null });
  });

  it("accepts a trimmed club message and clears an empty one", () => {
    expect(parseBugReportUpdate({ clubMessage: "  Проверете плащането.  " })).toEqual({ clubMessage: "Проверете плащането." });
    expect(parseBugReportUpdate({ clubMessage: "   " })).toEqual({ clubMessage: null });
    expect(parseBugReportUpdate({ clubMessage: null })).toEqual({ clubMessage: null });
    expect(() => parseBugReportUpdate({ clubMessage: 5 })).toThrow("Невалидно съобщение.");
    expect(() => parseBugReportUpdate({ clubMessage: "a".repeat(1001) })).toThrow("до 1000 символа");
  });

  it("rejects bad input", () => {
    expect(() => parseBugReportUpdate(null)).toThrow("Невалидни данни.");
    expect(() => parseBugReportUpdate([])).toThrow("Невалидни данни.");
    expect(() => parseBugReportUpdate({})).toThrow("Няма промени.");
    expect(() => parseBugReportUpdate({ status: "deleted" })).toThrow("Невалиден статус.");
    expect(() => parseBugReportUpdate({ adminNote: 5 })).toThrow("Невалидна бележка.");
    expect(() => parseBugReportUpdate({ adminNote: "a".repeat(2001) })).toThrow("до 2000 символа");
  });
});

describe("updateBugReport", () => {
  beforeEach(() => {
    mocks.update.mockReset().mockResolvedValue({ id: REPORT_ID });
    mocks.updateMany.mockReset().mockResolvedValue({ count: 1 });
    mocks.findUnique.mockReset();
    mocks.createNotification.mockReset();
  });

  it("returns 404 when the report does not exist", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findUnique.mockResolvedValue(null);
    await expect(updateBugReport(REPORT_ID, { status: "resolved" })).rejects.toMatchObject({ status: 404 });
    mocks.update.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("missing", { code: "P2025", clientVersion: "test" }),
    );
    await expect(updateBugReport(REPORT_ID, { adminNote: "x" })).rejects.toMatchObject({ status: 404 });
  });

  it("saves only the given fields and does not write the status", async () => {
    await updateBugReport(REPORT_ID, { priority: "high", clubMessage: "Отбележете плащането." });
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: REPORT_ID },
      data: { priority: "high", clubMessage: "Отбележете плащането." },
    }));
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("does not write the status when it is the same as the expected status", async () => {
    // The admin saved a note and sent the status that the dialog shows. A coach can have marked
    // the report as done meanwhile. The note must not undo that.
    await updateBugReport(REPORT_ID, { status: "club_issue", expectedStatus: "club_issue", adminNote: "бележка" });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: { adminNote: "бележка" } }));
  });

  it("makes the report active for the club again when the status changes to another status", async () => {
    await updateBugReport(REPORT_ID, { status: "club_issue", expectedStatus: "resolved" });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, status: "resolved" },
      data: { status: "club_issue", clubResolvedAt: null },
    });
  });

  it("gives 409 and changes nothing when another person changed the status first", async () => {
    // The dialog opened as club_issue. The club marked the report as done before the admin saved.
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findUnique.mockResolvedValue({ status: "resolved" });
    await expect(
      updateBugReport(REPORT_ID, { status: "in_progress", expectedStatus: "club_issue", adminNote: "x" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("accepts the save when another person set the same status first, without a second push", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findUnique.mockResolvedValue({ status: "resolved" });
    expect(await updateBugReport(REPORT_ID, { status: "resolved", expectedStatus: "in_progress", adminNote: "ok" })).toEqual({
      report: { id: REPORT_ID },
      resolvedNow: false,
      notifiedClubId: null,
    });
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: { adminNote: "ok" } }));
  });

  it("creates one notification for the first save that assigns the report to its club", async () => {
    const groupId = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    mocks.update.mockResolvedValue({ id: REPORT_ID, clubId: CLUB_ID, coachGroupId: groupId });
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mocks.findUnique.mockResolvedValue({ status: "club_issue" });

    const update = { status: "club_issue", expectedStatus: "new" } as const;
    expect(await updateBugReport(REPORT_ID, update)).toMatchObject({ notifiedClubId: CLUB_ID });
    expect(await updateBugReport(REPORT_ID, update)).toMatchObject({ notifiedClubId: null });
    expect(mocks.createNotification).toHaveBeenCalledExactlyOnceWith({
      data: {
        clubId: CLUB_ID,
        coachGroupId: groupId,
        type: "bug_report_assigned",
        title: "Нов сигнал за клуба",
        body: "Отворете „Сигнали от екипа“, за да видите сигнала.",
        url: `/admin/members?clubId=${CLUB_ID}&coachGroupId=${groupId}`,
      },
    });
  });

  it("creates no notification when the report has no club", async () => {
    mocks.update.mockResolvedValue({ id: REPORT_ID, clubId: null });

    expect(await updateBugReport(REPORT_ID, { status: "club_issue" })).toMatchObject({ notifiedClubId: null });
    expect(mocks.createNotification).not.toHaveBeenCalled();
  });

  it("keeps the club resolution when the status does not change", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findUnique.mockResolvedValue({ status: "club_issue" });
    await updateBugReport(REPORT_ID, { status: "club_issue" });
    // Without expectedStatus, the status changes only when it is different. Nothing is cleared otherwise.
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, status: { not: "club_issue" } },
      data: { status: "club_issue", clubResolvedAt: null },
    });
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ data: {} }));
  });

  it("gives resolvedNow only for the save that changes the status to resolved", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    mocks.findUnique.mockResolvedValue({ status: "resolved" });
    expect(await updateBugReport(REPORT_ID, { status: "resolved" })).toEqual({ report: { id: REPORT_ID }, resolvedNow: true, notifiedClubId: null });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, status: { not: "resolved" } },
      data: { status: "resolved" },
    });
    // A second admin who saves "resolved" too does not tell the reporter again.
    expect(await updateBugReport(REPORT_ID, { status: "resolved" })).toEqual({ report: { id: REPORT_ID }, resolvedNow: false, notifiedClubId: null });
  });

  it("gives resolvedNow false for other statuses", async () => {
    expect(await updateBugReport(REPORT_ID, { status: "in_progress" })).toEqual({ report: { id: REPORT_ID }, resolvedNow: false, notifiedClubId: null });
  });
});
