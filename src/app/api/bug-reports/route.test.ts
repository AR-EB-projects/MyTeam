import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";
import { subscribeBugReportEvents } from "@/lib/bugReportEvents";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  card: vi.fn(),
  club: vi.fn(),
  group: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  upload: vi.fn(),
  destroy: vi.fn(),
  after: vi.fn(),
  notify: vi.fn(),
  deviceCount: vi.fn(), sdkSend: vi.fn(), sdkVapid: vi.fn(), deviceLookup: vi.fn(),
  lock: vi.fn(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("web-push", () => ({ default: { sendNotification: mocks.sdkSend, setVapidDetails: mocks.sdkVapid } }));
vi.mock("@/lib/bugReportPush", () => ({ notifyPlatformAdminsOfBugReport: mocks.notify }));
vi.mock("@/lib/adminAuth", () => ({ verifyAdminToken: mocks.session }));
vi.mock("@/lib/uploadMessageImage", () => ({ uploadMessageImage: mocks.upload }));
vi.mock("cloudinary", () => ({ v2: { config: vi.fn(), uploader: { destroy: mocks.destroy } } }));
vi.mock("@/lib/db", () => {
  const prisma: Record<string, unknown> = {
    card: { findFirst: mocks.card },
    club: { findUnique: mocks.club },
    coachGroup: { findFirst: mocks.group },
    bugReport: { count: mocks.count, create: mocks.create },
    platformAdminPushSubscription: { count: mocks.deviceCount, findMany: mocks.deviceLookup },
    $executeRaw: mocks.lock,
  };
  prisma.$transaction = (run: (tx: unknown) => unknown) => run(prisma);
  return { prisma };
});

const CLUB_ID = "8b1f0f4e-3c55-4d1c-9a43-5a7f2f9c1e10";
const OTHER_CLUB_ID = "2f0d8c1a-7b6e-4a5d-8c3b-1e2f3a4b5c6d";
const GROUP_ID = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";

function image(name = "shot.png", type = "image/png", size = 1000) {
  return new File([new Uint8Array(size)], name, { type });
}

function request(fields: Record<string, string | File | File[]>, init: { cookie?: string; origin?: string | null } = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) form.append(key, item);
  }
  const headers: Record<string, string> = { "user-agent": "TestPhone/1.0" };
  if (init.origin !== null) headers.origin = init.origin ?? "http://localhost";
  if (init.cookie) headers.cookie = init.cookie;
  return new NextRequest("http://localhost/api/bug-reports", { method: "POST", headers, body: form });
}

const playerFields = {
  source: "player",
  cardCode: "abc123",
  kind: "problem",
  topic: "payments",
  description: "Бутонът за плащане не прави нищо.",
  pageUrl: "/member/ABC123?tab=pay",
  viewport: "390x844",
};

describe("bug report creation", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ENV", "production");
    vi.resetAllMocks();
    mocks.card.mockResolvedValue({
      player: { id: "player-1", fullName: "Иван Петров", clubId: CLUB_ID, club: { name: "ФК Тест" } },
    });
    mocks.club.mockResolvedValue({ id: CLUB_ID, name: "ФК Тест" });
    mocks.group.mockResolvedValue({ id: GROUP_ID, name: "U10" });
    mocks.count.mockResolvedValue(0);
    mocks.create.mockResolvedValue({ id: "report-1" });
    let index = 0;
    mocks.upload.mockImplementation(async () => {
      index += 1;
      return { imageUrl: `https://example.com/${index}.webp`, imagePublicId: `bug-reports/${index}` };
    });
    mocks.destroy.mockResolvedValue({ result: "ok" });
  });

  it("refuses images before upload and leaves the report unsaved", async () => {
    vi.stubEnv("APP_ENV", "ci");
    const response = await POST(request({ ...playerFields, images: [image(), image("two.png"), image("three.png")] }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "INTEGRATION_DISABLED" });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.destroy).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("executes the deferred callback with the actual guard after late denial", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected synthetic network attempt")));
    const actual = await vi.importActual<typeof import("@/lib/bugReportPush")>("@/lib/bugReportPush");
    mocks.notify.mockImplementation(actual.notifyPlatformAdminsOfBugReport);
    mocks.deviceCount.mockResolvedValue(2);
    expect((await POST(request(playerFields))).status).toBe(201);
    expect(mocks.after).toHaveBeenCalledOnce();
    expect(mocks.deviceCount).not.toHaveBeenCalled();
    vi.stubEnv("APP_ENV", "ci");
    const result = await mocks.after.mock.calls[0][0]();
    expect(result).toMatchObject({ deliveryDisabled: true, suppressed: 2, total: 2, sent: 0 });
    expect(mocks.deviceCount).toHaveBeenCalledOnce();
    expect(mocks.deviceLookup).not.toHaveBeenCalled();
    expect(mocks.sdkSend).not.toHaveBeenCalled();
    expect(mocks.sdkVapid).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves a player report from an active card with club context and no card code", async () => {
    const response = await POST(request({ ...playerFields, images: [image(), image("b.jpg", "image/jpeg")] }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "report-1" });
    expect(mocks.card).toHaveBeenCalledWith(expect.objectContaining({ where: { cardCode: "ABC123", isActive: true } }));
    expect(mocks.upload).toHaveBeenCalledTimes(2);
    expect(mocks.upload).toHaveBeenCalledWith(expect.any(File), "bug-reports");
    const data = mocks.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      reporterType: "player",
      reporterUserId: null,
      playerId: "player-1",
      playerName: "Иван Петров",
      clubId: CLUB_ID,
      clubName: "ФК Тест",
      coachGroupId: null,
      coachGroupName: null,
      kind: "problem",
      topic: "payments",
      description: "Бутонът за плащане не прави нищо.",
      pageUrl: "/member/[cardCode]",
      viewport: "390x844",
      userAgent: "TestPhone/1.0",
    });
    expect(data.images.create).toEqual([
      { imageUrl: "https://example.com/1.webp", imagePublicId: "bug-reports/1", position: 0 },
      { imageUrl: "https://example.com/2.webp", imagePublicId: "bug-reports/2", position: 1 },
    ]);
    expect(JSON.stringify(data)).not.toContain("ABC123");
  });

  it("sends a live event to the admin page after a report is saved, and none when it fails", async () => {
    const events: unknown[] = [];
    const unsubscribe = subscribeBugReportEvents((event) => events.push(event));
    try {
      expect((await POST(request(playerFields))).status).toBe(201);
      expect(events).toEqual([expect.objectContaining({ type: "bug-report-changed", change: "created", reportId: "report-1" })]);

      mocks.create.mockRejectedValue(new Error("db down"));
      vi.spyOn(console, "error").mockImplementation(() => {});
      expect((await POST(request(playerFields))).status).toBe(500);
      expect(events).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });

  it("sends the admin push after the response, and none when the report fails", async () => {
    expect((await POST(request(playerFields))).status).toBe(201);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.notify).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ reporterType: "player", clubName: "ФК Тест" }),
      expect.objectContaining({ kind: "problem", topic: "payments" }),
      "report-1",
    );

    mocks.after.mockClear();
    mocks.create.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await POST(request(playerFields))).status).toBe(500);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("rejects an inactive or unknown card", async () => {
    mocks.card.mockResolvedValue(null);
    const response = await POST(request(playerFields));
    expect(response.status).toBe(401);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("saves a coach report with the session user and the page club as context", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    const response = await POST(request(
      { source: "staff", clubId: CLUB_ID, kind: "suggestion", topic: "players", description: "Добавете сортиране по възраст." },
      { cookie: "admin_session=token" },
    ));
    expect(response.status).toBe(201);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      reporterType: "coach",
      reporterUserId: "coach-user",
      playerId: null,
      clubId: CLUB_ID,
      clubName: "ФК Тест",
      kind: "suggestion",
      topic: "players",
    });
    // All coaches share one login, so the limit counts each club page on its own.
    expect(mocks.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: expect.any(Date) }, reporterType: "coach", reporterUserId: "coach-user", clubId: CLUB_ID, coachGroupId: null },
    });
  });

  it("counts the coach limit for each group page, not for all coaches together", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    await POST(request(
      { source: "staff", clubId: CLUB_ID, coachGroupId: GROUP_ID, description: "Групата не показва деца." },
      { cookie: "admin_session=token" },
    ));
    expect(mocks.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: expect.any(Date) }, reporterType: "coach", reporterUserId: "coach-user", clubId: CLUB_ID, coachGroupId: GROUP_ID },
    });
  });

  it("does not limit platform admins", async () => {
    mocks.session.mockResolvedValue({ sub: "admin-user", roles: ["admin", "coach"] });
    mocks.count.mockResolvedValue(50);
    const response = await POST(request(
      { source: "staff", clubId: CLUB_ID, description: "Админът добавя сигнал за клуба." },
      { cookie: "admin_session=token" },
    ));
    expect(response.status).toBe(201);
    expect(mocks.count).not.toHaveBeenCalled();
  });

  it("saves the coach group when it belongs to the page club", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    const response = await POST(request(
      { source: "staff", clubId: CLUB_ID, coachGroupId: GROUP_ID, description: "Групата не показва деца." },
      { cookie: "admin_session=token" },
    ));
    expect(response.status).toBe(201);
    expect(mocks.group).toHaveBeenCalledWith(expect.objectContaining({ where: { id: GROUP_ID, clubId: CLUB_ID } }));
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ coachGroupId: GROUP_ID, coachGroupName: "U10", playerId: null });
  });

  it("drops a coach group from another club", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    mocks.group.mockResolvedValue(null);
    await POST(request(
      { source: "staff", clubId: CLUB_ID, coachGroupId: GROUP_ID, description: "Групата не показва деца." },
      { cookie: "admin_session=token" },
    ));
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ clubId: CLUB_ID, coachGroupId: null, coachGroupName: null });
  });

  it("ignores a coach group that is not an ID and does not look it up", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    await POST(request(
      { source: "staff", clubId: CLUB_ID, coachGroupId: "' OR 1=1", description: "Групата не показва деца." },
      { cookie: "admin_session=token" },
    ));
    expect(mocks.group).not.toHaveBeenCalled();
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ coachGroupId: null });
  });

  it("saves the open member page player for a staff report, with the player's club", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    const response = await POST(request(
      { source: "staff", cardCode: "abc123", clubId: OTHER_CLUB_ID, coachGroupId: GROUP_ID, description: "Графикът на детето е грешен." },
      { cookie: "admin_session=token" },
    ));
    expect(response.status).toBe(201);
    expect(mocks.club).not.toHaveBeenCalled();
    expect(mocks.group).toHaveBeenCalledWith(expect.objectContaining({ where: { id: GROUP_ID, clubId: CLUB_ID } }));
    const data = mocks.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      reporterType: "coach",
      reporterUserId: "coach-user",
      playerId: "player-1",
      playerName: "Иван Петров",
      clubId: CLUB_ID,
      clubName: "ФК Тест",
      coachGroupId: GROUP_ID,
    });
    expect(JSON.stringify(data)).not.toContain("ABC123");
    // The hourly limit still counts the coach, not the player.
    expect(mocks.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: expect.any(Date) }, reporterType: "coach", reporterUserId: "coach-user", clubId: CLUB_ID, coachGroupId: GROUP_ID },
    });
  });

  it("keeps a staff report without a player when the card is not active", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    mocks.card.mockResolvedValue(null);
    const response = await POST(request(
      { source: "staff", cardCode: "old", clubId: CLUB_ID, description: "Страницата не се отваря." },
      { cookie: "admin_session=token" },
    ));
    expect(response.status).toBe(201);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ playerId: null, playerName: null, clubId: CLUB_ID });
  });

  it("drops an unknown club instead of trusting it", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    mocks.club.mockResolvedValue(null);
    await POST(request({ source: "staff", clubId: CLUB_ID, description: "Нещо не се зарежда." }, { cookie: "admin_session=token" }));
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ clubId: null, clubName: null });
  });

  it("requires a session for staff reports", async () => {
    mocks.session.mockResolvedValue(null);
    const response = await POST(request({ source: "staff", description: "Нещо не се зарежда." }));
    expect(response.status).toBe(401);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects requests without a trusted origin", async () => {
    expect((await POST(request(playerFields, { origin: null }))).status).toBe(403);
    expect((await POST(request(playerFields, { origin: "https://evil.example" }))).status).toBe(403);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ description: "кратко" }, "поне 10"],
    [{ description: "x".repeat(2001) }, "до 2000"],
    [{ kind: "spam" }, "вид"],
    [{ topic: "players" }, "тема"],
  ])("rejects invalid input %#", async (override, message) => {
    const response = await POST(request({ ...playerFields, ...override }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects more than three images and files that are not images", async () => {
    const tooMany = await POST(request({ ...playerFields, images: [image(), image(), image(), image()] }));
    expect(tooMany.status).toBe(400);
    const wrongType = await POST(request({ ...playerFields, images: [image("a.pdf", "application/pdf")] }));
    expect(wrongType.status).toBe(400);
    const tooLarge = await POST(request({ ...playerFields, images: [image("big.png", "image/png", 9 * 1024 * 1024 + 1)] }));
    expect(tooLarge.status).toBe(400);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("limits each reporter to five reports per hour", async () => {
    mocks.count.mockResolvedValue(5);
    const response = await POST(request({ ...playerFields, images: [image()] }));
    expect(response.status).toBe(429);
    expect(mocks.count).toHaveBeenCalledWith({
      where: { createdAt: { gte: expect.any(Date) }, reporterType: "player", playerId: "player-1" },
    });
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("locks the limit scope, counts again, and saves in one transaction", async () => {
    mocks.lock.mockResolvedValue(1);
    expect((await POST(request(playerFields))).status).toBe(201);
    expect(mocks.lock).toHaveBeenCalledTimes(1);
    // The lock key is the limit scope of the reporter.
    expect(mocks.lock.mock.calls[0].slice(1)).toEqual(["bug-report-limit:player:player-1"]);
    expect(mocks.count).toHaveBeenCalledTimes(2);
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(mocks.count.mock.invocationCallOrder[1]);
    expect(mocks.count.mock.invocationCallOrder[1]).toBeLessThan(mocks.create.mock.invocationCallOrder[0]);
  });

  it("rejects a parallel report that passed the first check, and deletes its images", async () => {
    // Another report of the same player was saved during the upload, so the count under the lock reaches the limit.
    mocks.count.mockResolvedValueOnce(4).mockResolvedValueOnce(5);
    const response = await POST(request({ ...playerFields, images: [image()] }));
    expect(response.status).toBe(429);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.destroy).toHaveBeenCalledWith("bug-reports/1", expect.any(Object));
  });

  it("uses the coach scope as the lock key and takes no lock for admins", async () => {
    mocks.session.mockResolvedValue({ sub: "coach-user", roles: ["coach"] });
    await POST(request(
      { source: "staff", clubId: CLUB_ID, coachGroupId: GROUP_ID, description: "Групата не показва деца." },
      { cookie: "admin_session=token" },
    ));
    expect(mocks.lock.mock.calls[0].slice(1)).toEqual([`bug-report-limit:coach:coach-user:${CLUB_ID}:${GROUP_ID}`]);

    mocks.lock.mockClear();
    mocks.session.mockResolvedValue({ sub: "admin-user", roles: ["admin", "coach"] });
    expect((await POST(request({ source: "staff", clubId: CLUB_ID, description: "Админът добавя сигнал." }, { cookie: "admin_session=token" }))).status).toBe(201);
    expect(mocks.lock).not.toHaveBeenCalled();
  });

  it("deletes uploaded images when a later upload fails", async () => {
    mocks.upload
      .mockResolvedValueOnce({ imageUrl: "https://example.com/1.webp", imagePublicId: "bug-reports/1" })
      .mockRejectedValueOnce(new Error("bad image"));
    const response = await POST(request({ ...playerFields, images: [image(), image()] }));
    expect(response.status).toBe(400);
    expect(mocks.destroy).toHaveBeenCalledWith("bug-reports/1", expect.any(Object));
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("deletes uploaded images when the report is not saved", async () => {
    mocks.create.mockRejectedValue(new Error("db down"));
    const response = await POST(request({ ...playerFields, images: [image()] }));
    expect(response.status).toBe(500);
    expect(mocks.destroy).toHaveBeenCalledWith("bug-reports/1", expect.any(Object));
  });
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
