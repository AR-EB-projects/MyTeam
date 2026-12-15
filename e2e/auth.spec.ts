import { ADMIN_PASSWORD, COACH_PASSWORD, clubA } from "./fixtures.mjs";
import { expect, loginInBrowser, test } from "./test";

test.describe("authentication", () => {
  test("the health endpoint reports only the status", async ({ request }) => {
    const response = await request.get("/api/health");
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  });

  test("an admin page without a session goes to the login page", async ({ page }) => {
    await page.goto("/admin/players");
    await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Fplayers$/);
  });

  test("an admin API without a session returns 401", async ({ request }) => {
    const response = await request.get(`/api/admin/clubs/${clubA.id}/training-attendance`);
    expect(response.status()).toBe(401);
  });

  test("a wrong password shows an error and gives no session", async ({ page, context }) => {
    await loginInBrowser(page, "wrong-password");
    await expect(page.getByText("Invalid password")).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/login/);
    expect((await context.cookies()).some((c) => c.name === "admin_session")).toBe(false);
  });

  test("an admin logs in and gets the admin pages", async ({ page }) => {
    await loginInBrowser(page, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/admin\/players/);
  });

  test("a coach logs in and gets the coach home page", async ({ page }) => {
    await loginInBrowser(page, COACH_PASSWORD);
    await expect(page).toHaveURL(/\/admin\/coach-home/);
  });

  test("a coach cannot open an admin-only page", async ({ page }) => {
    await loginInBrowser(page, COACH_PASSWORD);
    await expect(page).toHaveURL(/\/admin\/coach-home/);
    await page.goto("/admin/players");
    await expect(page).toHaveURL(/\/admin\/coach-home/);
  });
});
