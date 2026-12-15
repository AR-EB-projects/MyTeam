import { test as base, expect, type APIRequestContext, type Page } from "@playwright/test";
import { ADMIN_PASSWORD, COACH_PASSWORD, E2E_BASE_URL } from "./fixtures.mjs";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Each test blocks browser requests to other hosts, so no external service is called.
export const test = base.extend({
  page: async ({ page }, provide) => {
    await page.route("**/*", (route) => {
      const host = new URL(route.request().url()).hostname;
      return LOCAL_HOSTS.has(host) ? route.continue() : route.abort("blockedbyclient");
    });
    await provide(page);
  },
});
export { expect };

/** Accepts the data protection notice, as a first-time visitor does. */
export async function acceptDataNotice(page: Page) {
  const accept = page.getByRole("button", { name: "Приемам" });
  await accept.waitFor({ state: "visible", timeout: 5_000 }).catch(() => undefined);
  if (await accept.isVisible()) await accept.click();
}

export async function loginInBrowser(page: Page, password: string) {
  await page.goto("/admin/login");
  await acceptDataNotice(page);
  await page.getByPlaceholder("Въведете парола").fill(password);
  await page.locator("button[type=submit]").click();
}

/** Logs in through the API and returns the cookie header of the session. */
export async function sessionCookie(request: APIRequestContext, role: "admin" | "coach") {
  const response = await request.post("/api/admin/login", {
    data: { password: role === "admin" ? ADMIN_PASSWORD : COACH_PASSWORD },
    headers: { origin: E2E_BASE_URL },
  });
  expect(response.status()).toBe(200);
  const cookie = response.headers()["set-cookie"]?.split(";")[0];
  expect(cookie).toMatch(/^admin_session=/);
  return cookie!;
}

/** Headers of a browser request that a page of this site sends. */
export function pageHeaders(cookie: string, pagePath: string) {
  return { cookie, origin: E2E_BASE_URL, referer: `${E2E_BASE_URL}${pagePath}` };
}
