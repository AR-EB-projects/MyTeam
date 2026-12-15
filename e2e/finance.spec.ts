import { clubA } from "./fixtures.mjs";
import { reseed } from "./seed";
import { expect, pageHeaders, sessionCookie, test } from "./test";

const ivan = clubA.players.ivan;
const adminPage = `/admin/members?clubId=${clubA.id}`;

/** The first day of the current month in Europe/Sofia (the business time zone). */
function sofiaMonthStart() {
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia", year: "numeric", month: "2-digit" }).format(new Date());
  return `${month}-01`;
}

test.describe("membership payments", () => {
  test.beforeEach(() => reseed());

  test("an admin records a monthly payment once", async ({ request }) => {
    const cookie = await sessionCookie(request, "admin");
    const paidFor = sofiaMonthStart();
    const pay = () => request.post(`/api/admin/members/${ivan.id}/payment`, { headers: pageHeaders(cookie, adminPage), data: { paidFor } });

    const first = await pay();
    expect(first.status()).toBe(200);
    expect((await first.json()).payment).toMatchObject({ paidFor: `${paidFor}T00:00:00.000Z`, amount: "50", currency: "EUR" });

    // The same month cannot be paid twice.
    const second = await pay();
    expect(second.status()).toBe(400);
    expect((await second.json()).error).toContain("вече е платен");

    const member = await (await request.get(`/api/members/${ivan.card}`)).json();
    expect(member.status).toBe("paid");
    expect(member.paymentLogs).toHaveLength(1);
    expect(member.paymentLogs[0].paidFor).toBe(`${paidFor}T00:00:00.000Z`);
  });

  test("a payment without a session is refused", async ({ request }) => {
    const response = await request.post(`/api/admin/members/${ivan.id}/payment`, { data: { paidFor: sofiaMonthStart() } });
    expect(response.status()).toBe(401);
    const member = await (await request.get(`/api/members/${ivan.card}`)).json();
    expect(member.paymentLogs).toHaveLength(0);
  });
});
