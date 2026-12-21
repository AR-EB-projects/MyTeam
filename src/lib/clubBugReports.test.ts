import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  count: vi.fn(),
  updateMany: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    bugReport: { findMany: mocks.findMany, findFirst: mocks.findFirst, count: mocks.count, updateMany: mocks.updateMany },
  },
}));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: vi.fn() }));

import { clubBugReportWhere, listClubBugReports, markClubBugReportDone, parseClubBugReportPage } from "./clubBugReports";

const CLUB_ID = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
const GROUP_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const REPORT_ID = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.count.mockResolvedValue(0);
  mocks.findMany.mockResolvedValue([]);
});

describe("clubBugReportWhere", () => {
  it("includes direct group reports and player reports for current members of the group", () => {
    expect(clubBugReportWhere({ clubId: CLUB_ID, coachGroupId: GROUP_ID }, "active")).toEqual({
      clubId: CLUB_ID,
      OR: [
        { coachGroupId: GROUP_ID },
        {
          reporterType: "player",
          coachGroupId: null,
          player: { clubId: CLUB_ID, coachGroups: { some: { id: GROUP_ID, clubId: CLUB_ID } } },
        },
      ],
      status: "club_issue",
    });
  });

  it("shows only reports without a group on the club-level page", () => {
    expect(clubBugReportWhere({ clubId: CLUB_ID, coachGroupId: null }, "active")).toMatchObject({ coachGroupId: null });
  });

  it("shows as resolved only the reports that the club marked as done", () => {
    expect(clubBugReportWhere({ clubId: CLUB_ID, coachGroupId: null }, "resolved")).toEqual({
      clubId: CLUB_ID,
      coachGroupId: null,
      status: "resolved",
      clubResolvedAt: { not: null },
    });
  });
});

describe("listClubBugReports", () => {
  it("does not select the admin note or the device data", async () => {
    await listClubBugReports({ clubId: CLUB_ID, coachGroupId: null }, "active");
    const select = mocks.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty("adminNote");
    expect(select).not.toHaveProperty("userAgent");
    expect(select).not.toHaveProperty("pageUrl");
    expect(select).not.toHaveProperty("reporterUserId");
    expect(select).toHaveProperty("clubMessage", true);
  });

  it("returns the items and the counts of both tabs", async () => {
    mocks.count.mockResolvedValueOnce(3).mockResolvedValueOnce(2);
    const result = await listClubBugReports({ clubId: CLUB_ID, coachGroupId: GROUP_ID }, "resolved");
    expect(result.counts).toEqual({ active: 3, resolved: 2 });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ clubResolvedAt: "desc" }, { id: "desc" }],
      skip: 0,
      take: 10,
    }));
    expect(result).toMatchObject({ page: 1, pageSize: 10 });
  });

  it("skips the reports of the earlier pages", async () => {
    const result = await listClubBugReports({ clubId: CLUB_ID, coachGroupId: null }, "active", 3);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 20, take: 10 }));
    expect(result.page).toBe(3);
  });
});

describe("parseClubBugReportPage", () => {
  it("accepts a page number and sends a bad one to page 1", () => {
    expect(parseClubBugReportPage("2")).toBe(2);
    for (const value of [null, "", "0", "-1", "1.5", "abc", "10001"]) expect(parseClubBugReportPage(value)).toBe(1);
  });
});

describe("markClubBugReportDone", () => {
  const scope = { clubId: CLUB_ID, coachGroupId: GROUP_ID };

  it("changes only an active report of the same scope", async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.findFirst.mockResolvedValue({ id: REPORT_ID, status: "resolved", clubResolvedAt: new Date() });
    const result = await markClubBugReportDone(REPORT_ID, scope);
    expect(result.changed).toBe(true);
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: REPORT_ID, ...clubBugReportWhere(scope, "active") },
      data: { status: "resolved", clubResolvedAt: expect.any(Date) },
    });
  });

  it("returns the report without a change when the club already marked it", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findFirst.mockResolvedValue({ id: REPORT_ID, status: "resolved", clubResolvedAt: new Date() });
    await expect(markClubBugReportDone(REPORT_ID, scope)).resolves.toMatchObject({ changed: false });
  });

  it("gives 404 for a report of another club or group", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findFirst.mockResolvedValue(null);
    await expect(markClubBugReportDone(REPORT_ID, scope)).rejects.toMatchObject({ status: 404 });
  });

  it("gives 409 when the admin moved the report away from the club", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    mocks.findFirst.mockResolvedValue({ id: REPORT_ID, status: "in_progress", clubResolvedAt: null });
    await expect(markClubBugReportDone(REPORT_ID, scope)).rejects.toMatchObject({ status: 409 });
  });
});
