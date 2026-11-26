import { test, expect } from "@playwright/test";

test.describe("/workspace 重设计", () => {
  // E2E 需要登录态，本 spec 仅作为 contract，CI 跑需要登录 fixture。
  // 当前 skip，留待 fixture 就位后 enable。
  test.skip(() => true, "登录 fixture 待落地后启用");

  test("老用户 → 看到 hero 和 KPI", async ({ page }) => {
    await page.goto("/workspace");
    await expect(page.getByText("控制台")).toBeVisible();
    await expect(page.getByText("本月 Token 消耗")).toBeVisible();
    await expect(page.locator("[data-testid=kpi-balance]")).toBeVisible();
  });

  test("点击 ¥50 套餐跳转 /credits?amount=50", async ({ page }) => {
    await page.goto("/workspace");
    await page.getByRole("link", { name: /¥50/ }).click();
    await expect(page).toHaveURL(/\/credits\?amount=50/);
  });

  test("配色 token 解析正确", async ({ page }) => {
    await page.goto("/workspace");
    const bg = await page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue("--background").trim(),
    );
    expect(bg).toBe("#F5F2EC");
    const primary = await page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue("--primary").trim(),
    );
    expect(primary).toBe("#0E2A47");
  });
});
