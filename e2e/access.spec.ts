import { clubA, clubB, sofiaTomorrow } from "./fixtures.mjs";
import { reseed } from "./seed";
import { expect, pageHeaders, sessionCookie, test } from "./test";

// Coaches share one password. The page URL (sent as Referer) decides what a
// coach may change: the main page is view only, and a coach page
// (?coachGroupId=...) may change only that coach group's trainings.
const membersPage = (clubId: string, coachGroupId?: string) =>
  `/admin/members?clubId=${clubId}${coachGroupId ? `&coachGroupId=${coachGroupId}` : ""}`;
const cancel = (trainingSessionId: string) => ({ date: sofiaTomorrow(), status: "cancelled", trainingSessionId });

test.describe("authorization and club isolation", () => {
  test.beforeEach(() => reseed());

  test("a coach cannot use admin-only APIs", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const response = await request.get("/api/admin/subscriptions", { headers: pageHeaders(cookie, "/admin/coach-home") });
    expect(response.status()).toBe(403);
  });

  test("a coach on the main page can only view trainings", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const response = await request.patch(`/api/admin/clubs/${clubA.id}/training-attendance/session`, {
      headers: pageHeaders(cookie, membersPage(clubA.id)), data: cancel(clubA.sessions.one),
    });
    expect(response.status()).toBe(403);
    expect((await response.json()).error).toContain("Можете само да преглеждате графика");
  });

  test("a coach page cannot change another coach group's training", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const response = await request.patch(`/api/admin/clubs/${clubA.id}/training-attendance/session`, {
      headers: pageHeaders(cookie, membersPage(clubA.id, clubA.groups.one.id)), data: cancel(clubA.sessions.two),
    });
    expect(response.status()).toBe(403);
    expect((await response.json()).error).toContain("само тренировките на вашата група");
  });

  test("a coach page can cancel its own coach group's training", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const response = await request.patch(`/api/admin/clubs/${clubA.id}/training-attendance/session`, {
      headers: pageHeaders(cookie, membersPage(clubA.id, clubA.groups.one.id)), data: cancel(clubA.sessions.one),
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ success: true, status: "cancelled" });
  });

  test("a coach page of club A cannot change a training of club B", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const response = await request.patch(`/api/admin/clubs/${clubB.id}/training-attendance/session`, {
      headers: pageHeaders(cookie, membersPage(clubB.id, clubA.groups.one.id)), data: cancel(clubB.sessions.one),
    });
    expect(response.status()).toBe(403);
  });

  test("a training of club A cannot be changed through the URL of club B", async ({ request }) => {
    const cookie = await sessionCookie(request, "admin");
    const response = await request.patch(`/api/admin/clubs/${clubB.id}/training-attendance/session`, {
      headers: pageHeaders(cookie, membersPage(clubB.id)), data: cancel(clubA.sessions.one),
    });
    expect(response.status()).toBe(404);
    // The training of club A is still scheduled, so club A can still cancel it.
    const own = await request.patch(`/api/admin/clubs/${clubA.id}/training-attendance/session`, {
      headers: pageHeaders(cookie, membersPage(clubA.id)), data: cancel(clubA.sessions.one),
    });
    expect(own.status()).toBe(200);
  });
});
