import { test, expect } from '@playwright/test';

test.describe('API Keys 管理', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await page.locator('#email').fill('test@iruidong.com');
    await page.locator('#password').fill('user123456');
    await page.getByRole('button', { name: /登录/ }).click();
    await page.waitForURL(/\/workspace/, { timeout: 10000 });
    // 不能用 page.goto('/api-keys')，因为 Vite proxy 会把 /api* 转发到后端
    // 通过侧边栏导航
    await page.getByText('API Keys').click();
    await expect(page.getByText('密钥列表')).toBeVisible({ timeout: 10000 });
  });

  test('API Keys 页面正常渲染', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'API Keys' })).toBeVisible();
    await expect(page.getByText('接入信息')).toBeVisible();
  });

  test('创建 API Key 完整流程', async ({ page }) => {
    await page.getByRole('button', { name: /新建 API Key/ }).click();
    await expect(page.getByText('新建 API Key')).toBeVisible();

    const keyName = `E2E-Key-${Date.now()}`;
    await page.getByPlaceholder('例如：生产环境、内部测试').fill(keyName);
    await page.getByRole('button', { name: '创建 Key' }).click();

    await expect(page.getByText('API Key 已创建')).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: '我已保存' }).click();

    await expect(page.getByText(keyName)).toBeVisible();
  });

  test('删除 API Key', async ({ page }) => {
    const hasKey = await page.getByText('E2E-Test-Key').isVisible().catch(() => false);
    if (!hasKey) {
      await page.getByRole('button', { name: /新建 API Key/ }).click();
      await page.getByPlaceholder('例如：生产环境、内部测试').fill('E2E-Test-Key');
      await page.getByRole('button', { name: '创建 Key' }).click();
      await expect(page.getByText('API Key 已创建')).toBeVisible({ timeout: 5000 });
      await page.getByRole('button', { name: '我已保存' }).click();
    }

    page.on('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: '删除' }).first().click();
    await page.waitForTimeout(1000);
  });
});
