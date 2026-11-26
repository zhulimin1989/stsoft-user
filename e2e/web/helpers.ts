import { Page, expect } from '@playwright/test';

/**
 * 用户端统一登录 helper。
 * 使用种子用户 test@iruidong.com / user123456 登录，
 * 等待跳转到 /dashboard 后返回。
 */
export async function webLogin(page: Page) {
  await page.goto('/login');
  await page.locator('#email').fill('test@iruidong.com');
  await page.locator('#password').fill('user123456');
  await page.getByRole('button', { name: /登录/ }).click();
  await page.waitForURL(/\/workspace/, { timeout: 10000 });
}
