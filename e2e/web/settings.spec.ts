import { test, expect } from '@playwright/test';

test.describe('设置页面', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/login');
    await page.locator('#email').fill('test@iruidong.com');
    await page.locator('#password').fill('user123456');
    await page.getByRole('button', { name: /登录/ }).click();
    await page.waitForURL(/\/workspace/, { timeout: 10000 });
    // 通过侧边栏导航到设置
    await page.getByText('组织设置').click();
    await expect(page.getByText('个人信息')).toBeVisible({ timeout: 10000 });
  });

  test('设置页面正常渲染', async ({ page }) => {
    await expect(page.getByRole('heading', { name: '组织设置' })).toBeVisible();
    await expect(page.getByText('个人信息')).toBeVisible();
    await expect(page.getByText('修改密码')).toBeVisible();
    await expect(page.getByText('API 配置')).toBeVisible();
  });

  test('个人信息表单显示用户邮箱', async ({ page }) => {
    // "邮箱" 是纯文本 label，不是 <label> 元素，用 text 匹配
    await expect(page.getByText('邮箱')).toBeVisible();
    // 邮箱 input 是 disabled 的，显示 test@iruidong.com
    await expect(page.locator('input[disabled]').first()).toBeVisible();
  });

  test('修改密码 - 空表单验证', async ({ page }) => {
    await page.getByRole('button', { name: /更新密码/ }).click();
    await expect(page.getByText('请填写完整')).toBeVisible();
  });

  test('修改密码 - 短密码验证', async ({ page }) => {
    await page.locator('input[type="password"]').first().fill('user123456');
    await page.locator('input[type="password"]').nth(1).fill('short');
    await page.getByRole('button', { name: /更新密码/ }).click();
    await expect(page.getByText('新密码至少 8 个字符')).toBeVisible();
  });
});
