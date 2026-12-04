import { test, expect } from '@playwright/test';

const pages = [
  { path: '/', text: 'Command AI with Clarity' },
  { path: '/about', text: '关于' },
  { path: '/pricing', text: '定价' },
  { path: '/models', text: '模型' },
  { path: '/benchmark', text: 'Benchmark' },
  { path: '/blog', text: '博客' },
  { path: '/changelog', text: 'Changelog' },
];

for (const p of pages) {
  test(`营销页 ${p.path} 正常加载`, async ({ page }) => {
    const res = await page.goto(p.path);
    expect(res?.status()).toBeLessThan(400);
    await expect(page.locator('body')).not.toBeEmpty();
  });
}

test('首页核心元素渲染', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Command AI with Clarity')).toBeVisible();
  await expect(page.getByText('One API, All Models', { exact: true })).toBeVisible();
  await expect(page.getByText('为什么选择石棠？')).toBeVisible();
  await expect(page.getByText('免费开始').first()).toBeVisible();
});
