import { PrismaClient } from "@prisma/client";
import { assertDisposableTestDatabase } from "../scripts/ci/testDatabaseGuard.mjs";
import { clubA, E2E_BASE_URL } from "./fixtures.mjs";
import { acceptDataNotice, expect, pageHeaders, sessionCookie, test } from "./test";
import type { Locator, Page } from "@playwright/test";
import { mockAllowedDevice, openAllowedClientView } from "./allowed-delivery-fixture";

test("refuses explicit external actions on the bundled server", async ({ request }) => {
  const lead = await request.post("/api/leads", {
    data: { club: "Synthetic", name: "Synthetic", email: "test@example.invalid", phone: "0888888888", kids: "1" },
  });
  const key = await request.get("/api/push/public-key");
  const callback = await request.get("/api/facebook/callback", { maxRedirects: 0 });
  const webhook = await request.post("/api/irispay/webhook");
  for (const response of [lead, key, callback, webhook]) {
    expect(response.status()).toBe(503);
    expect(await response.json()).toMatchObject({ code: "INTEGRATION_DISABLED" });
  }
});

const endpoint = "https://example.invalid/synthetic-device";
async function withDatabase(action: (db: PrismaClient) => Promise<void>) {
  const url = process.env.E2E_DATABASE_URL;
  assertDisposableTestDatabase(url);
  const db = new PrismaClient({ datasources: { db: { url } } });
  try { await action(db); } finally { await db.$disconnect(); }
}

async function mockExistingBrowserSubscription(page: Page) {
  await page.addInitScript(endpoint => {
    const attempts = { enroll: 0, permission: 0, unsubscribe: 0 };
    Object.defineProperty(window, "phase2bAttempts", { value: attempts });
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Object.defineProperty(Notification, "requestPermission", { value: async () => { attempts.permission++; return "granted"; } });
    const registration = {
      pushManager: {
        getSubscription: async () => ({ endpoint, unsubscribe: async () => { attempts.unsubscribe++; return true; } }),
        subscribe: async () => { attempts.enroll++; throw new Error("Unexpected enrollment"); },
      },
    };
    Object.defineProperty(navigator.serviceWorker, "getRegistration", { value: async () => registration });
    Object.defineProperty(navigator.serviceWorker, "register", { value: async () => registration });
    Object.defineProperty(navigator.serviceWorker, "ready", { value: Promise.resolve(registration) });
  }, endpoint);
}

async function setSession(page: Page, cookie: string) {
  await page.context().addCookies([{ name: "admin_session", value: cookie.slice("admin_session=".length), url: E2E_BASE_URL }]);
}

async function verifyFitsViewport(element: Locator) {
  const box = await element.evaluate(node => ({ left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right, width: window.innerWidth }));
  expect(box.left).toBeGreaterThanOrEqual(-1);
  expect(box.right).toBeLessThanOrEqual(box.width + 1);
}

async function verifyNoEnrollment(page: Page) {
  expect(await page.evaluate(() => (window as unknown as { phase2bAttempts: { enroll: number; permission: number; unsubscribe: number } }).phase2bAttempts))
    .toMatchObject({ enroll: 0, permission: 0, unsubscribe: 0 });
}

test("keeps the existing visit access check and serves fallback icons", async ({ request, page }) => {
  const cookie = await sessionCookie(request, "coach");
  const response = await request.post("/api/admin/track/page-visit", {
    headers: pageHeaders(cookie, "/admin/members"), data: { clubId: clubA.id },
  });
  // The existing middleware denies coach access to this unused explicit route.
  expect(response.status()).toBe(403);
  await withDatabase(async db => {
    await db.club.update({ where: { id: clubA.id }, data: { notifyOnCoachVisit: true, imageUrl: "https://example.invalid/logo.png" } });
  });
  await setSession(page, cookie);
  await page.goto(`/admin/members?clubId=${clubA.id}`);
  await expect(page.getByText("Push известията са изключени в тази среда.", { exact: true })).toBeVisible();
  const icon = await request.get(`/api/manifest/${clubA.players.ivan.card}/icon/192`);
  expect(icon.status()).toBe(200);
  expect(icon.headers()["content-type"]).toBe("image/png");
  const adminIcon = await request.get(`/api/manifest/admin/members/icon/192?clubId=${clubA.id}`);
  expect(adminIcon.status()).toBe(200);
  expect(adminIcon.headers()["content-type"]).toBe("image/png");
});

test("shows the disabled member state in the existing page", async ({ page }) => {
  await page.goto(`/member/${clubA.players.ivan.card}`);
  await expect(page.getByText("Push известията са изключени в тази среда. Известие не е изпратено.")).toBeVisible();
  await expect(page.getByText("Известията са активирани", { exact: true })).toHaveCount(0);
});

test("keeps active member and club subscriptions local while delivery is disabled", async ({ page, request }) => {
  await withDatabase(async db => {
    await db.pushSubscription.upsert({
      where: { playerId_endpoint: { playerId: clubA.players.ivan.id, endpoint } },
      create: { playerId: clubA.players.ivan.id, endpoint, p256dh: "synthetic", auth: "synthetic" },
      update: { isActive: true },
    });
    await db.adminPushSubscription.upsert({
      where: { clubId_endpoint: { clubId: clubA.id, endpoint } },
      create: { clubId: clubA.id, endpoint, p256dh: "synthetic", auth: "synthetic" },
      update: { isActive: true, coachGroupId: null },
    });
  });
  await mockExistingBrowserSubscription(page);
  await page.goto(`/member/${clubA.players.ivan.card}`);
  await expect(page.getByRole("button", { name: "Изключване на известия" })).toBeVisible();
  await expect(page.getByText("Известията са активирани", { exact: true })).toHaveCount(0);
  await verifyNoEnrollment(page);
  const memberStatus = await request.get(`/api/members/${clubA.players.ivan.card}/push-subscriptions?endpoint=${encodeURIComponent(endpoint)}`);
  expect(await memberStatus.json()).toMatchObject({ isActive: true, deliveryDisabled: true });
  const cookie = await sessionCookie(request, "coach");
  await setSession(page, cookie);
  await page.goto(`/admin/members?clubId=${clubA.id}`);
  await expect(page.getByRole("button", { name: "Изключване на известия" })).toBeVisible();
  await expect(page.getByText("Известията са активирани", { exact: true })).toHaveCount(0);
  await verifyNoEnrollment(page);
  await acceptDataNotice(page);
  const deletion = page.waitForResponse(response => response.url().includes("/push-subscriptions") && response.request().method() === "DELETE");
  await page.getByRole("button", { name: "Изключване на известия" }).click();
  expect((await deletion).status()).toBe(200);
  const status = await request.get(`/api/admin/clubs/${clubA.id}/push-subscriptions?endpoint=${encodeURIComponent(endpoint)}`, { headers: pageHeaders(cookie, "/admin/members") });
  expect(await status.json()).toMatchObject({ isActive: false, deliveryDisabled: true });
});

test("shows a disabled platform device and permits authorized deletion without unsubscribing the browser", async ({ page, request }) => {
  await withDatabase(async db => {
    await db.platformAdminPushSubscription.upsert({
      where: { endpoint }, create: { endpoint, p256dh: "synthetic", auth: "synthetic" },
      update: { isActive: true },
    });
  });
  const cookie = await sessionCookie(request, "admin");
  await setSession(page, cookie);
  await mockExistingBrowserSubscription(page);
  await page.goto("/admin/players");
  const remove = page.getByRole("button", { name: "Премахни регистрацията за сигнали" });
  await expect(remove).toBeVisible();
  await expect(page.getByText("Известия за сигнали: включени", { exact: true })).toHaveCount(0);
  await acceptDataNotice(page);
  await remove.click();
  await expect(page.getByRole("button", { name: "Известията за сигнали са изключени" })).toBeDisabled();
  await verifyNoEnrollment(page);
  const status = await request.get(`/api/admin/bug-reports/push-subscription?endpoint=${encodeURIComponent(endpoint)}`, { headers: pageHeaders(cookie, "/admin/players") });
  expect(await status.json()).toMatchObject({ isActive: false, deliveryDisabled: true });
});

test("keeps the allowed member device request order", async ({ page }) => {
  const operations = await mockAllowedDevice(page, `/api/members/${clubA.players.ivan.card}/push-subscriptions`, true);
  await openAllowedClientView(page, `/member/${clubA.players.ivan.card}`);
  await expect(page.getByText("Известията са активирани", { exact: true })).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status"]);
  await page.getByRole("button", { name: "Изключване на известия" }).click();
  const enable = page.getByRole("button", { name: "Активиране на известия" });
  await expect(enable).toBeEnabled();
  await expect.poll(operations).toEqual(["ready", "read", "status", "ready", "read", "delete", "unsubscribe"]);
  await enable.click();
  await expect(page.getByText("Известията са активирани", { exact: true })).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status", "ready", "read", "delete", "unsubscribe", "permission", "ready", "key", "read", "subscribe", "save"]);
});

test("replaces a rejected member endpoint only after the key request", async ({ page }) => {
  const operations = await mockAllowedDevice(page, `/api/members/${clubA.players.ivan.card}/push-subscriptions`, true, clubA.players.ivan.id);
  await page.route("**/api/push/client-error", route => route.fulfill({ json: { success: true } }));
  await openAllowedClientView(page, `/member/${clubA.players.ivan.card}`);
  const enable = page.getByRole("button", { name: "Активиране на известия" });
  await expect(enable).toBeEnabled();
  await expect.poll(operations).toEqual(["ready", "read", "status"]);
  await enable.click();
  await expect(page.getByText("Известията са активирани", { exact: true })).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status", "permission", "ready", "key", "read", "unsubscribe", "read", "subscribe", "save"]);
});

test("keeps the allowed club device request order", async ({ page, request }) => {
  await setSession(page, await sessionCookie(request, "coach"));
  const operations = await mockAllowedDevice(page, `/api/admin/clubs/${clubA.id}/push-subscriptions`, false);
  await openAllowedClientView(page, `/admin/members?clubId=${clubA.id}`);
  await expect(page.getByText("Известията са активирани", { exact: true })).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status"]);
  await page.getByRole("button", { name: "Изключване на известия" }).click();
  const enable = page.getByRole("button", { name: "Активиране на известия" });
  await expect(enable).toBeEnabled();
  await expect.poll(operations).toEqual(["ready", "read", "status", "ready", "read", "delete"]);
  await enable.click();
  await expect(page.getByText("Известията са активирани", { exact: true })).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status", "ready", "read", "delete", "permission", "ready", "key", "read", "unsubscribe", "subscribe", "save"]);
});

test("keeps the allowed platform device request order", async ({ page, request }) => {
  await setSession(page, await sessionCookie(request, "admin"));
  const operations = await mockAllowedDevice(page, "/api/admin/bug-reports/push-subscription", false);
  await openAllowedClientView(page, "/admin/players");
  const active = page.getByRole("button", { name: "Известия за сигнали: включени", exact: true });
  await expect(active).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status"]);
  await active.click();
  const enable = page.getByRole("button", { name: "Включи известия за сигнали" });
  await expect(enable).toBeEnabled();
  await expect.poll(operations).toEqual(["ready", "read", "status", "ready", "read", "delete"]);
  await enable.click();
  await expect(active).toBeVisible();
  await expect.poll(operations).toEqual(["ready", "read", "status", "ready", "read", "delete", "permission", "ready", "key", "read", "unsubscribe", "subscribe", "save"]);
});

test("keeps lead and admin email input when delivery is disabled", async ({ page, request }) => {
  await page.goto("/");
  await acceptDataNotice(page);
  const lead = page.locator(".lead-form-wrapper");
  await lead.getByPlaceholder("Име на вашия клуб").fill("Synthetic club");
  await lead.getByPlaceholder("Вашите три имена").fill("Synthetic person");
  await lead.getByPlaceholder("example@mail.com").fill("test@example.invalid");
  await lead.getByPlaceholder("пр. 150").fill("1");
  await lead.locator('input[type="tel"]').fill("0888888888");
  await lead.getByRole("button", { name: "ВЗЕМИ БЕЗПЛАТНО ДЕМО" }).click();
  const disabled = "Изпращането на имейли е изключено в тази среда. Имейл не е изпратен.";
  await expect(lead.getByText(disabled, { exact: false })).toBeVisible();
  await expect(lead.getByPlaceholder("example@mail.com")).toHaveValue("test@example.invalid");
  await verifyFitsViewport(lead);
  await expect(page.getByText("Успешна заявка!", { exact: false })).toHaveCount(0);

  const cookie = await sessionCookie(request, "admin");
  await setSession(page, cookie);
  await page.goto("/admin/email");
  await page.getByRole("button", { name: "Потвърждаващ имейл", exact: false }).click();
  await page.getByPlaceholder("Иван Иванов").fill("Synthetic person");
  await page.getByPlaceholder("example@email.com").fill("test@example.invalid");
  await page.getByRole("button", { name: "Изпрати имейл", exact: true }).click();
  await expect(page.getByText(disabled, { exact: false })).toBeVisible();
  await expect(page.getByPlaceholder("Иван Иванов")).toHaveValue("Synthetic person");
  await page.getByRole("button", { name: "Свободен текст", exact: false }).click();
  await page.getByPlaceholder("example@email.com").fill("test@example.invalid");
  await page.getByPlaceholder("Тема на имейла").fill("Synthetic subject");
  await page.getByPlaceholder("Въведете текста на имейла...").fill("Synthetic message");
  await page.getByRole("button", { name: "Изпрати имейл", exact: true }).click();
  await expect(page.getByText(disabled, { exact: false })).toBeVisible();
  await expect(page.getByPlaceholder("Въведете текста на имейла...")).toHaveValue("Synthetic message");
  await verifyFitsViewport(page.locator(".ae-form-box"));
});

test("keeps the image on refusal and saves a local text notice with actual counts", async ({ page, request }) => {
  const cookie = await sessionCookie(request, "admin");
  await setSession(page, cookie);
  await page.goto("/admin/players");
  await acceptDataNotice(page);
  const form = page.locator(".mp-notification-box--players");
  await form.getByRole("button", { name: "Получатели:", exact: false }).click();
  await form.getByLabel("Избери всички").check();
  await form.getByRole("textbox", { name: "Съобщение до състезателите" }).fill("Synthetic notice");
  await form.locator('input[type="file"]').setInputFiles({
    name: "synthetic.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64"),
  });
  const send = form.getByRole("button", { name: "Изпрати до състезателите" });
  await send.click();
  await expect(form.getByText("Качването на снимки е изключено в тази среда.", { exact: false })).toBeVisible();
  await expect(form.getByRole("textbox", { name: "Съобщение до състезателите" })).toHaveValue("Synthetic notice");
  await expect(form.getByRole("button", { name: "Премахни снимката" })).toBeVisible();
  await form.getByRole("button", { name: "Премахни снимката" }).click();
  await send.click();
  await expect(form.getByText("Външното изпращане е изключено в тази среда.", { exact: false })).toBeVisible();
  await expect(form.getByText("Запазени:", { exact: false })).toBeVisible();
  await expect(form.getByText("Грешки при изпращане: 0", { exact: false })).toBeVisible();
  await verifyFitsViewport(form);
});

test("uses a neutral acknowledgement and confirmed notice counts in the subscription editor", async ({ page, request }) => {
  await withDatabase(async db => {
    await db.club.update({ where: { id: clubA.id }, data: { billingStatus: "active" } });
    await db.clubSubscription.deleteMany({ where: { clubId: clubA.id } });
    await db.clubSubscription.create({
      data: { clubId: clubA.id, mode: "paid", firstBillingMonth: "2026-01",
        fees: { create: { effectiveMonth: "2026-01", amount: "10.00" } } },
    });
  });
  const cookie = await sessionCookie(request, "admin");
  await setSession(page, cookie);
  await page.goto("/admin/subscriptions");
  await acceptDataNotice(page);
  const card = page.locator("article").filter({ has: page.getByRole("heading", { name: clubA.name, exact: true }) });
  await card.getByRole("button", { name: "Редактирай таксата", exact: true }).click();
  const hint = "При приложима промяна може да се запази съобщение в „Известия за треньори“. Външното изпращане е изключено в тази среда.";
  await expect(card.getByText(hint, { exact: true })).toBeVisible();
  await verifyFitsViewport(card.getByText(hint, { exact: true }));
  await card.getByRole("button", { name: "Запази", exact: true }).click();
  await expect(page.getByText("Заявката е обработена.", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Редактирай абонамента", exact: true }).click();
  await expect(card.getByText(hint, { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Затвори", exact: true }).click();
  await card.getByRole("button", { name: "Редактирай таксата", exact: true }).click();
  await card.getByLabel("Нова месечна такса (EUR)").fill("15.00");
  await card.getByRole("button", { name: "Запази", exact: true }).click();
  await expect(page.getByText("Запазени: 1.", { exact: false })).toBeVisible();
  await expect(page.getByText("Външното изпращане е изключено в тази среда.", { exact: false }).first()).toBeVisible();
});

test("shows local inbox failures separately in both trainer message dialogs", async ({ page, request }) => {
  const cookie = await sessionCookie(request, "coach");
  await setSession(page, cookie);
  // These responses exercise the form display of the two approved local-error examples.
  // The actual route contracts are tested independently in Vitest.
  await page.route("**/api/admin/members/notify", route => route.fulfill({ json: {
    success: true, targeted: 1, skipped: 0, localFailedMembers: 1,
    historySaved: 0, historySkipped: 0, historyFailed: 1,
    total: 2, sent: 0, failed: 0, suppressed: 2, deactivated: 0, deviceCountErrors: 0, deliveryDisabled: true, senderHistory: "saved",
  } }));
  await page.route("**/api/admin/members/notify-coaches", route => route.fulfill({ json: {
    success: false, delivered: 0, localFailedGroups: 1,
    historySaved: 0, historySkipped: 0, historyFailed: 1,
    total: 0, sent: 0, failed: 0, suppressed: 0, deactivated: 0, deviceCountErrors: 0, deliveryDisabled: true, senderHistory: "skipped",
  } }));
  await page.goto(`/admin/members?clubId=${clubA.id}`);
  await acceptDataNotice(page);
  await page.getByRole("button", { name: "Съобщение", exact: true }).click();
  const trainer = page.locator(".amp-modal--notify").first();
  await trainer.getByLabel(clubA.players.ivan.name, { exact: false }).check();
  await trainer.getByPlaceholder("Въведете съобщение...").fill("Synthetic");
  await trainer.getByRole("button", { name: "Изпрати до 1", exact: true }).click();
  await expect(trainer.getByText("Няма запазени известия.", { exact: false })).toBeVisible();
  await expect(trainer.getByText("Потиснати: 2.", { exact: false })).toBeVisible();
  await expect(trainer.getByText("Грешки при членове: 1.", { exact: false })).toBeVisible();
  await expect(trainer.getByText("Грешки при изпращане: 0.", { exact: false })).toBeVisible();
  await expect(trainer.getByPlaceholder("Въведете съобщение...")).toHaveValue("Synthetic");
  await expect(trainer.getByLabel(clubA.players.ivan.name, { exact: false })).toBeChecked();
  await verifyFitsViewport(trainer);

  await trainer.getByRole("button", { name: "Изпрати до треньори" }).click();
  const coach = page.getByRole("dialog", { name: "Изпрати до треньори" });
  await coach.getByLabel(clubA.groups.one.name).check();
  await coach.getByPlaceholder("Въведете съобщение...").fill("Synthetic");
  await coach.getByRole("button", { name: "Изпрати до 1", exact: true }).click();
  await expect(coach.getByText("Няма запазени известия.", { exact: false })).toBeVisible();
  await expect(coach.getByText("Запазени треньорски страници: 0.", { exact: false })).toBeVisible();
  await expect(coach.getByText("Грешки при групи: 1.", { exact: false })).toBeVisible();
  await expect(coach.getByText("Грешки при изпращане: 0.", { exact: false })).toBeVisible();
  await expect(coach.getByPlaceholder("Въведете съобщение...")).toHaveValue("Synthetic");
  await expect(coach.getByLabel(clubA.groups.one.name)).toBeChecked();
  await verifyFitsViewport(coach);
});

test("keeps manual and coach broadcast drafts after an unknown result", async ({ page, request }) => {
  await setSession(page, await sessionCookie(request, "admin"));
  const unknown = "Резултатът за известията е неизвестен.";
  let manualCalls = 0;
  await page.route("**/api/admin/notifications/send", route => {
    manualCalls++;
    if (manualCalls === 1) return route.fulfill({ status: 200, body: "unreadable" });
    if (manualCalls === 2) return route.fulfill({ json: { success: true } });
    if (manualCalls === 3) return route.fulfill({ json: { success: true, summary: { total: 2, sent: 0, failed: 0 } } });
    if (manualCalls === 4) return route.fulfill({ json: { success: true, summary: { total: 0, sent: 0, failed: 0, historySaved: 0, historyFailed: 1 } } });
    return route.fulfill({ json: { success: true, summary: { total: 2, sent: 0, failed: 0, suppressed: 2, historySaved: 1, historySkipped: 0, historyFailed: 0, deliveryDisabled: true, deviceCountErrors: 0 } } });
  });
  await page.goto("/admin/notifications");
  await acceptDataNotice(page);
  await page.getByLabel("Изпрати до всички").check();
  await page.locator("#trainerMessage").fill("Synthetic manual");
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.getByRole("button", { name: "Изпрати известие" }).click();
    await expect(page.getByText(unknown, { exact: true })).toBeVisible();
    await expect(page.locator("#trainerMessage")).toHaveValue("Synthetic manual");
    await expect(page.getByLabel("Изпрати до всички")).toBeChecked();
  }
  expect(manualCalls).toBe(4);
  await expect(page.getByText("Известието е изпратено.", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Изпрати известие" }).click();
  await expect(page.getByText("Външното изпращане е изключено в тази среда.", { exact: false })).toBeVisible();
  await expect(page.getByText("Известието е изпратено.", { exact: true })).toHaveCount(0);
  expect(manualCalls).toBe(5);
  await verifyFitsViewport(page.locator("form.card"));

  let coachCalls = 0;
  await page.route("**/api/admin/notifications/send-to-coaches", route => {
    coachCalls++;
    if (coachCalls === 1) return route.fulfill({ status: 200, body: "unreadable" });
    if (coachCalls === 2) return route.fulfill({ json: { success: true } });
    return route.fulfill({ json: {
      deliveryDisabled: true, total: 0, suppressed: 0, sent: 0, failed: 0,
      historySaved: 0, historyFailed: 1, historySkipped: 0, deviceCountErrors: 0,
    } });
  });
  await page.goto("/admin/players");
  const form = page.locator(".mp-notification-box--coaches");
  await form.getByRole("button", { name: "Изберете отбор" }).click();
  await form.getByLabel(clubA.name).check();
  await form.getByPlaceholder("Въведете съобщение до треньорите...").fill("Synthetic coach");
  await form.getByLabel("Главната и треньорските групи").check();
  for (let attempt = 0; attempt < 3; attempt++) {
    await form.getByRole("button", { name: "Изпрати до треньорите" }).click();
    await expect(page.getByRole("dialog").getByText(attempt < 2 ? unknown : "Няма запазени известия.", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Разбрах" }).click();
    await expect(form.getByPlaceholder("Въведете съобщение до треньорите...")).toHaveValue("Synthetic coach");
    await expect(form.getByRole("button", { name: clubA.name })).toBeVisible();
    await expect(form.getByLabel("Главната и треньорските групи")).toBeChecked();
  }
  expect(coachCalls).toBe(3);
  await verifyFitsViewport(form);
});

test("uses the production manual message only for a consistent result in an allowed client", async ({ page, request }) => {
  await setSession(page, await sessionCookie(request, "admin"));
  let calls = 0;
  await page.route("**/api/admin/notifications/send", route => {
    calls++;
    const summary = { total: 2, sent: calls === 1 ? 0 : 1, failed: calls === 1 ? 0 : 1, deactivated: 0 };
    return route.fulfill({ json: { success: true, type: "trainer_message", targetedMembers: 1, summary, results: [{ memberId: clubA.players.ivan.id, ...summary }] } });
  });
  await openAllowedClientView(page, "/admin/notifications");
  await page.getByLabel("Изпрати до всички").check();
  await page.locator("#trainerMessage").fill("Synthetic manual");
  const send = page.getByRole("button", { name: "Изпрати известие" });
  await send.click();
  await expect(page.getByText("Резултатът за известията е неизвестен.", { exact: true })).toBeVisible();
  await expect(page.locator("#trainerMessage")).toHaveValue("Synthetic manual");
  await expect(page.getByLabel("Изпрати до всички")).toBeChecked();
  await send.click();
  await expect(page.getByText("Известието е изпратено.", { exact: true })).toBeVisible();
  expect(calls).toBe(2);
  await verifyFitsViewport(page.locator("form.card"));
});

test("shows policy denial on the Facebook connection page", async ({ page, request }) => {
  await setSession(page, await sessionCookie(request, "admin"));
  await page.goto(`/admin/members/facebook?clubId=${clubA.id}`);
  await acceptDataNotice(page);
  await expect(page.getByText("Facebook е изключен в тази среда.", { exact: true })).toBeVisible();
  await expect(page.getByText("Клубът още няма свързана Facebook страница.")).toHaveCount(0);
  await expect(page.getByText("Администраторът на MyTeam трябва да завърши настройката на Facebook връзката.")).toHaveCount(0);
});

test("shows partial imports with the denial and refreshes the member list", async ({ page, request }) => {
  await setSession(page, await sessionCookie(request, "admin"));
  const error = "Достъпът до Google е изключен в тази среда.";
  await page.route("**/api/admin/google/drive?*", route => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: {
      folders: url.searchParams.get("mode") === "photos" && url.searchParams.get("folderId") === "root" ? [{ id: "folder", name: "Synthetic folder" }] : [],
      sheets: [{ id: "sheet", name: "Synthetic sheet" }], images: [],
    } });
  });
  let photoAttempts = 0;
  await page.route("**/api/admin/members/import-drive-photos", route => route.fulfill({ status: 503, json: ++photoAttempts === 1 ? { code: "INTEGRATION_DISABLED", error } : {
    code: "INTEGRATION_DISABLED", error, updated: 1, totalFiles: 2, totalPlayersScanned: 2, unchanged: 0, skippedExisting: 0, skippedAmbiguous: 0,
    unmatched: 0, failedUploads: 0, details: { updatedPlayers: [], unmatchedFiles: [], ambiguousFiles: [], failedFiles: [] },
  } }));
  let sheetAttempts = 0;
  await page.route("**/api/admin/members/import-sheets**", route => route.request().method() === "GET"
    ? route.fulfill({ json: { rows: [{ rowIndex: 2, fullName: "Synthetic player", birthDateIso: "2015-01-01", teamGroup: 2015, jerseyNumber: 1 }], headers: [], phoneColumn: null } })
    : route.fulfill({ status: 503, json: ++sheetAttempts === 1 ? { code: "INTEGRATION_DISABLED", error } : { code: "INTEGRATION_DISABLED", error, created: 1, matched: 0, skipped: 0, failed: 0, errors: [] } }));
  await page.goto(`/admin/members?clubId=${clubA.id}`);
  await acceptDataNotice(page);
  await page.getByRole("button", { name: "Снимки", exact: true }).click();
  let modal = page.locator(".amp-modal--import-sheets");
  await modal.getByRole("button", { name: "Synthetic folder" }).click();
  await modal.getByRole("button", { name: "Избери тази папка" }).click();
  await modal.getByRole("button", { name: "Импортирай снимките" }).click();
  await expect(modal.getByText(error, { exact: true })).toBeVisible();
  await expect(modal.locator(".amp-import-results")).toHaveCount(0);
  const refreshedPhotos = page.waitForRequest(req => new URL(req.url()).pathname === "/api/admin/members");
  await modal.getByRole("button", { name: "Импортирай снимките" }).click();
  await refreshedPhotos;
  await expect(modal.getByText(error, { exact: true })).toBeVisible();
  await expect(modal.locator(".amp-import-stat--created")).toHaveText("1Обновени");
  await verifyFitsViewport(modal);
  await modal.locator(".amp-modal-actions").getByRole("button", { name: "Затвори" }).click();
  await page.getByRole("button", { name: "Импорт", exact: true }).click();
  modal = page.locator(".amp-modal--import-sheets");
  await modal.getByRole("button", { name: "Synthetic sheet" }).click();
  await modal.getByRole("button", { name: "Импортирай 1 състезателя" }).click();
  await expect(modal.getByText(error, { exact: true })).toBeVisible();
  await expect(modal.locator(".amp-import-results")).toHaveCount(0);
  const refreshedSheets = page.waitForRequest(req => new URL(req.url()).pathname === "/api/admin/members");
  await modal.getByRole("button", { name: "Импортирай 1 състезателя" }).click();
  await refreshedSheets;
  await expect(modal.getByText(error, { exact: true })).toBeVisible();
  await expect(modal.locator(".amp-import-stat--created")).toHaveText("1Добавени");
  await verifyFitsViewport(modal);
});

test("reports the payment result in both product subscription forms", async ({ page, request }) => {
  await withDatabase(async db => {
    await db.club.update({ where: { id: clubA.id }, data: { billingStatus: "active" } });
    await db.clubSubscription.deleteMany({ where: { clubId: clubA.id } });
    await db.clubSubscription.create({ data: { clubId: clubA.id, mode: "paid", firstBillingMonth: "2026-01",
      fees: { create: { effectiveMonth: "2026-01", amount: "10.00" } } } });
  });
  await setSession(page, await sessionCookie(request, "admin"));
  const prices = { prices: [{ id: "synthetic", effectiveMonth: "2000-01", monthly: "10.00", yearly: "100.00", lifetime: "500.00" }], revision: null };
  await page.route("**/api/admin/subscriptions/calculator-prices", route => route.fulfill({ json: prices }));
  await page.route("**/api/admin/subscriptions/training-plan-prices", route => route.fulfill({ json: prices }));
  for (const product of ["calculator", "training-plans"]) {
    let calls = 0;
    await page.route(`**/api/admin/subscriptions/${clubA.id}/${product}`, route => {
      if (route.request().method() !== "POST") return route.continue();
      calls++;
      expect(route.request().postDataJSON().action).toBe("payment");
      if (calls === 1) return route.fulfill({ json: { ok: true } });
      if (calls === 2) return route.fulfill({ status: 500, json: { error: "Synthetic transaction failure" } });
      return route.fulfill({ json: { ok: true, warning: "Synthetic committed notice", notification: {
        deliveryDisabled: true, total: null, suppressed: null, knownTotal: 0, knownSuppressed: 0,
        sent: 0, failed: 0, historySaved: 1, historyFailed: 0, historySkipped: 0, deviceCountErrors: 1,
      } } });
    });
  }
  await page.goto("/admin/subscriptions");
  await acceptDataNotice(page);
  const card = page.locator("article").filter({ has: page.getByRole("heading", { name: clubA.name, exact: true }) });
  await card.getByRole("button", { name: "Маркирай като платено", exact: true }).click();
  for (const [product, label] of [["calculator", "Абонамент за финансов калкулатор"], ["training-plans", "Абонамент за планове за тренировки"]]) {
    const selector = card.getByRole("combobox", { name: "Абонамент", exact: true });
    await selector.selectOption(product);
    const form = card.getByRole("region", { name: label }).filter({ visible: true });
    const check = form.locator('input[type="checkbox"]').first();
    await check.check();
    await form.getByRole("button", { name: "Потвърди плащане", exact: false }).click();
    await expect(form.getByText("Заявката е обработена.", { exact: true })).toBeVisible();
    await check.check();
    await form.getByRole("button", { name: "Потвърди плащане", exact: false }).click();
    await expect(form.getByText("Synthetic transaction failure", { exact: true }).first()).toBeVisible();
    await expect(check).toBeChecked();
    await form.getByRole("button", { name: "Потвърди плащане", exact: false }).click();
    await expect(form.getByText("Грешки при броене: 1.", { exact: false })).toBeVisible();
    await expect(form.getByText("Synthetic committed notice", { exact: false })).toBeVisible();
    await verifyFitsViewport(form);
  }
});

test("keeps all bug report attachments on image refusal", async ({ page }) => {
  await page.goto(`/member/${clubA.players.ivan.card}`);
  await acceptDataNotice(page);
  await page.getByRole("button", { name: "Докладвай проблем" }).click();
  const dialog = page.getByRole("dialog", { name: "Докладвай проблем" });
  await dialog.getByLabel("Описание").fill("Synthetic bug report description for the isolation test.");
  const buffer = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR9sAAAAASUVORK5CYII=", "base64");
  await dialog.locator('input[type="file"]').setInputFiles(["one", "two", "three"].map(name => ({ name: name + ".png", mimeType: "image/png", buffer })));
  await dialog.getByRole("button", { name: "Изпрати", exact: true }).click();
  await expect(dialog.getByText("Качването на снимки е изключено в тази среда.", { exact: false })).toBeVisible();
  await expect(dialog.getByLabel("Описание")).toHaveValue("Synthetic bug report description for the isolation test.");
  for (const index of [1, 2, 3]) await expect(dialog.getByRole("button", { name: `Премахни снимка ${index}` })).toBeVisible();
  await verifyFitsViewport(dialog);
});

test("uses recorded targets in the sender history for both roles", async ({ page, request }) => {
  await page.route("**/api/admin/sent-messages/filters**", route => route.fulfill({ json: { clubs: [], coachGroups: [], players: [] } }));
  await page.route("**/api/admin/sent-messages", route => route.fulfill({ json: {
    messages: [{
      id: "synthetic", audience: "players", body: "Synthetic recorded message", imageUrl: null,
      sentAt: "2026-12-20T12:00:00Z", recipientCount: 1,
      clubs: [{ id: clubA.id, name: clubA.name }], coachGroups: [],
      recipients: [{ id: clubA.players.ivan.id, name: clubA.players.ivan.name }],
    }], nextCursor: null,
  } }));
  for (const role of ["coach", "admin"] as const) {
    await setSession(page, await sessionCookie(request, role));
    await page.goto(`/admin/members?clubId=${clubA.id}`);
    await acceptDataNotice(page);
    await page.getByRole("button", { name: "Съобщение", exact: true }).click();
    await page.getByRole("button", { name: "История на съобщенията" }).click();
    const modal = page.getByRole("dialog", { name: "История на съобщенията" });
    await expect(modal.getByRole("list", { name: "Записи за съобщения" })).toBeVisible();
    await expect(modal.getByText("Записани целеви получатели (1):", { exact: false })).toBeVisible();
    await expect(modal.getByText("Записът не потвърждава доставката.", { exact: false })).toBeVisible();
    await verifyFitsViewport(modal);
  }
});
