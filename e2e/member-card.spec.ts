import { clubA } from "./fixtures.mjs";
import { expect, test } from "./test";

test.describe("member card page", () => {
  test("shows the member of a valid card without horizontal scrolling", async ({ page }) => {
    await page.goto(`/member/${clubA.players.ivan.card}`);
    await expect(page.getByText(clubA.players.ivan.name).first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test("shows a not-found message for an unknown card", async ({ page }) => {
    await page.goto("/member/NOTACARD");
    await expect(page.getByText("Профилът не е намерен.")).toBeVisible();
  });
});
