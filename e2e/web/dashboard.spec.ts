import { test, expect } from '@playwright/test';

test.describe('Dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await page.locator('#email').fill('test@iruidong.com');
    await page.locator('#password').fill('user123456');
    await page.getByRole('button', { name: /登录/ }).click();
    await page.waitForURL(/\/workspace/, { timeout: 10000 });
    // 通过侧边栏导航到 Dashboard
    await page.getByText('Dashboard').click();
    await page.waitForURL(/\/dashboard/, { timeout: 5000 });
  });

  test('Dashboard 页面正常渲染', async ({ page }) => {
    await expect(page.getByText('用量 Dashboard')).toBeVisible();
    await expect(page.getByText('最近 7 天的使用概览')).toBeVisible();
  });

  test('统计卡片显示', async ({ page }) => {
    await expect(page.getByText('总 Token')).toBeVisible();
    await expect(page.getByText('总花费')).toBeVisible();
    await expect(page.getByText('请求数')).toBeVisible();
    await expect(page.getByText('余额')).toBeVisible();
  });

  test('图表区域或空状态渲染', async ({ page }) => {
    // 等待加载完成后，图表或空状态二选一出现
    await expect(
      page.getByText('Token 用量趋势').or(page.getByText('还没有 API 调用数据'))
    ).toBeVisible({ timeout: 15000 });
  });
});
