import { test, expect } from '@playwright/test';

test.describe('认证流程', () => {
  test('未登录访问 dashboard 跳转到 login', async ({ page }) => {
    await page.goto('/dashboard');
    await page.waitForURL(/\/login/);
    expect(page.url()).toContain('/login');
  });

  test('登录页渲染正确', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByText('登录你的睿动账户')).toBeVisible();
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
  });

  test('空表单提交显示错误', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: /登录/ }).click();
    await expect(page.getByText('请填写邮箱和密码')).toBeVisible();
  });

  test('错误密码显示错误提示', async ({ page }) => {
    await page.goto('/login');
    await page.locator('#email').fill('test@iruidong.com');
    await page.locator('#password').fill('wrongpassword');
    await page.getByRole('button', { name: /登录/ }).click();
    await expect(page.locator('.text-red-600')).toBeVisible({ timeout: 5000 });
  });

  test('正确密码登录成功跳转 workspace', async ({ page }) => {
    await page.goto('/login');
    await page.locator('#email').fill('test@iruidong.com');
    await page.locator('#password').fill('user123456');
    await page.getByRole('button', { name: /登录/ }).click();
    await page.waitForURL(/\/workspace/, { timeout: 10000 });
    expect(page.url()).toContain('/workspace');
  });

  test('注册页渲染正确', async ({ page }) => {
    await page.goto('/register');
    await expect(page.getByText('创建账户')).toBeVisible();
    await expect(page.locator('#email')).toBeVisible();
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.locator('#confirmPassword')).toBeVisible();
  });

  test('注册密码不一致显示错误', async ({ page }) => {
    await page.goto('/register');
    await page.locator('#email').fill('newuser@test.com');
    await page.locator('#password').fill('password123');
    await page.locator('#confirmPassword').fill('different');
    await page.getByRole('button', { name: /注册/ }).click();
    await expect(page.getByText('两次输入的密码不一致')).toBeVisible();
  });

  test('登出后跳转回登录页', async ({ page }) => {
    // 先登录
    await page.goto('/login');
    await page.locator('#email').fill('test@iruidong.com');
    await page.locator('#password').fill('user123456');
    await page.getByRole('button', { name: /登录/ }).click();
    await page.waitForURL(/\/workspace/, { timeout: 10000 });

    // 登出（按钮 title="退出登录"，只有图标没有文字）
    await page.locator('button[title="退出登录"]').click();
    await page.waitForURL(/\/login/, { timeout: 5000 });
    expect(page.url()).toContain('/login');
  });
});
