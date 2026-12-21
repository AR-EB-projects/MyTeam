import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  findReport: vi.fn(),
  sendMember: vi.fn(),
  sendClub: vi.fn(),
  saveHistory: vi.fn(),
}));
vi.mock("@/lib/push/platformAdminService", () => ({ sendPushToPlatformAdmins: mocks.send }));
vi.mock("@/lib/push/service", () => ({ sendPushToMember: mocks.sendMember }));
vi.mock("@/lib/push/adminService", () => ({ sendPushToClubAdmins: mocks.sendClub }));
vi.mock("@/lib/push/adminHistory", () => ({ saveAdminNotificationHistory: mocks.saveHistory }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: vi.fn() } } }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { bugReport: { findUnique: mocks.findReport } } }));

import {
  buildBugReportPushPayload,
  buildBugReportResolvedPayload,
  notifyPlatformAdminsOfBugReport,
  notifyReporterOfResolvedBugReport,
} from "./bugReportPush";

const coach = { reporterType: "coach" as const, clubName: "ФК Орлите", coachGroupName: "Родени 2014" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.send.mockResolvedValue({ total: 1, sent: 1, failed: 0, deactivated: 0 });
});

describe("bug report push", () => {
  it("tells who and where, and opens the admin page", () => {
    expect(buildBugReportPushPayload(coach, { kind: "problem", topic: "payments" }, "r1")).toEqual({
      title: "Нов сигнал",
      body: "Треньор · ФК Орлите · Родени 2014 · Плащания",
      url: "/admin/bug-reports",
      tag: "bug-report-r1",
      data: { type: "bug_report_created", reportId: "r1" },
    });
  });

  it("names a suggestion and a report without a club or topic", () => {
    const payload = buildBugReportPushPayload({ reporterType: "player", clubName: null, coachGroupName: null }, { kind: "suggestion", topic: null }, "r2");
    expect(payload.title).toBe("Ново предложение");
    expect(payload.body).toBe("Състезател · Без клуб");
  });

  it("does not put the description or the player name in the push", () => {
    const reporter = { ...coach, reporterType: "player" as const, playerName: "Иван Петров" };
    const input = { kind: "problem" as const, topic: null, description: "Тайна подробност" };
    const text = JSON.stringify(buildBugReportPushPayload(reporter, input, "r3"));
    expect(text).not.toContain("Иван Петров");
    expect(text).not.toContain("Тайна подробност");
  });

  it("sends no push for a report that an admin adds", async () => {
    expect(await notifyPlatformAdminsOfBugReport({ ...coach, reporterType: "admin" }, { kind: "problem", topic: null }, "r4")).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("never throws when the push fails", async () => {
    mocks.send.mockRejectedValue(new Error("push down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(notifyPlatformAdminsOfBugReport(coach, { kind: "problem", topic: null }, "r5")).resolves.toBeNull();
  });
});

const CLUB_ID = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
const GROUP_ID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
// 23:30 UTC on 27 November is 28 November in Sofia.
const CREATED_AT = new Date("2026-11-27T23:30:00Z");

function storedReport(overrides: Record<string, unknown> = {}) {
  return {
    id: "r1",
    status: "resolved",
    reporterType: "player",
    kind: "problem",
    topic: "payments",
    createdAt: CREATED_AT,
    clubId: CLUB_ID,
    coachGroupId: null,
    club: { name: "ФК Орлите" },
    player: { id: "p1", cards: [{ cardCode: "ABC123" }] },
    ...overrides,
  };
}

describe("resolved report push", () => {
  const base = { reportId: "r1", kind: "problem" as const, topic: "payments" as const, createdAt: CREATED_AT, clubName: "ФК Орлите", url: "/x" };

  it("names the club or the MyTeam team, the Sofia date, and the topic", () => {
    expect(buildBugReportResolvedPayload({ ...base, resolver: "club" })).toMatchObject({
      title: "Сигналът ви е решен",
      body: "Клубът „ФК Орлите“ реши сигнала, който изпратихте на 28.11.2026 (Плащания). Благодарим ви!",
      url: "/x",
      tag: "bug-report-resolved-r1",
      data: { type: "bug_report_resolved", reportId: "r1", resolver: "club" },
    });
    expect(buildBugReportResolvedPayload({ ...base, resolver: "myteam" }).body).toBe(
      "Екипът на MyTeam реши сигнала, който изпратихте на 28.11.2026 (Плащания). Благодарим ви!",
    );
  });

  it("names a suggestion, and a report without a topic or a club name", () => {
    const payload = buildBugReportResolvedPayload({ ...base, kind: "suggestion", topic: null, clubName: null, resolver: "club" });
    expect(payload.title).toBe("Предложението ви е изпълнено");
    expect(payload.body).toBe("Вашият клуб изпълни предложението, което изпратихте на 28.11.2026. Благодарим ви!");
  });

  it("sends a player the push and saves it in the player's notification list", async () => {
    mocks.findReport.mockResolvedValue(storedReport());
    await notifyReporterOfResolvedBugReport("r1", "myteam");
    expect(mocks.sendMember).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ title: "Сигналът ви е решен", url: "/member/ABC123" }),
      "bug_report_resolved",
    );
    expect(mocks.sendClub).not.toHaveBeenCalled();
  });

  it("sends a coach the push on the devices of the group, and saves it in the club list", async () => {
    mocks.findReport.mockResolvedValue(storedReport({ reporterType: "coach", coachGroupId: GROUP_ID, player: null }));
    await notifyReporterOfResolvedBugReport("r1", "club");
    const url = `/admin/members?clubId=${CLUB_ID}&coachGroupId=${GROUP_ID}`;
    expect(mocks.saveHistory).toHaveBeenCalledWith(expect.objectContaining({ clubId: CLUB_ID, coachGroupId: GROUP_ID, type: "bug_report_resolved" }));
    expect(mocks.sendClub).toHaveBeenCalledWith(CLUB_ID, expect.objectContaining({ url }), GROUP_ID);
    expect(mocks.sendMember).not.toHaveBeenCalled();
  });

  it("still sends the coach push when the history is not saved", async () => {
    mocks.findReport.mockResolvedValue(storedReport({ reporterType: "coach", player: null }));
    mocks.saveHistory.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await notifyReporterOfResolvedBugReport("r1", "club");
    expect(mocks.sendClub).toHaveBeenCalledWith(CLUB_ID, expect.anything(), null);
  });

  it("sends nothing for an admin report, a reopened report, a missing reporter, or a coach without a club", async () => {
    for (const report of [
      storedReport({ reporterType: "admin", player: null }),
      storedReport({ status: "club_issue" }),
      storedReport({ player: null }),
      storedReport({ reporterType: "coach", clubId: null, player: null }),
      null,
    ]) {
      mocks.findReport.mockResolvedValueOnce(report);
      await notifyReporterOfResolvedBugReport("r1", "myteam");
    }
    expect(mocks.sendMember).not.toHaveBeenCalled();
    expect(mocks.sendClub).not.toHaveBeenCalled();
    expect(mocks.saveHistory).not.toHaveBeenCalled();
  });

  it("never throws, because the status is already saved", async () => {
    mocks.findReport.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(notifyReporterOfResolvedBugReport("r1", "club")).resolves.toBeNull();
  });
});
