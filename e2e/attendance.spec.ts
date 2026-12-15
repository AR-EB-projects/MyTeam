import { clubA, clubB } from "./fixtures.mjs";
import { reseed } from "./seed";
import { expect, pageHeaders, sessionCookie, test } from "./test";
import type { APIRequestContext } from "@playwright/test";

const coachPage = `/admin/members?clubId=${clubA.id}&coachGroupId=${clubA.groups.one.id}`;
const ivan = clubA.players.ivan;

async function readTraining(request: APIRequestContext, cookie: string) {
  const response = await request.get(
    `/api/admin/clubs/${clubA.id}/training-attendance?trainingSessionId=${clubA.sessions.one}&coachGroupId=${clubA.groups.one.id}`,
    { headers: pageHeaders(cookie, coachPage) },
  );
  expect(response.status()).toBe(200);
  return response.json() as Promise<{ players: { id: string; optedOut: boolean }[]; stats: { total: number; attending: number; optedOut: number } }>;
}

async function mark(request: APIRequestContext, cookie: string, clubId: string, optedOut: boolean) {
  return request.patch(`/api/admin/clubs/${clubId}/training-attendance`, {
    headers: pageHeaders(cookie, coachPage),
    data: { trainingSessionId: clubA.sessions.one, playerId: ivan.id, optedOut },
  });
}

test.describe("attendance", () => {
  test.beforeEach(() => reseed());

  test("a coach marks a player absent and present again", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const before = await readTraining(request, cookie);
    expect(before.players).toEqual([expect.objectContaining({ id: ivan.id, optedOut: false })]);
    expect(before.stats).toEqual({ total: 1, attending: 1, optedOut: 0 });

    expect((await mark(request, cookie, clubA.id, true)).status()).toBe(200);
    const absent = await readTraining(request, cookie);
    expect(absent.players).toEqual([expect.objectContaining({ id: ivan.id, optedOut: true })]);
    expect(absent.stats).toEqual({ total: 1, attending: 0, optedOut: 1 });

    // The member sees the change on the card page.
    const member = await (await request.get(`/api/members/${ivan.card}`)).json();
    expect(member.notifications.map((n: { title: string }) => n.title)).toContain("Промяна в присъствието");

    expect((await mark(request, cookie, clubA.id, false)).status()).toBe(200);
    const present = await readTraining(request, cookie);
    expect(present.stats).toEqual({ total: 1, attending: 1, optedOut: 0 });
  });

  test("attendance of club A cannot be changed through the URL of club B", async ({ request }) => {
    const cookie = await sessionCookie(request, "coach");
    const response = await mark(request, cookie, clubB.id, true);
    expect(response.status()).toBeGreaterThanOrEqual(400);
    expect((await readTraining(request, cookie)).stats).toEqual({ total: 1, attending: 1, optedOut: 0 });
  });
});
