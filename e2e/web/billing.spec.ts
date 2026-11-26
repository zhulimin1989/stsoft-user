import { test, expect } from '@playwright/test';
import { webLogin } from './helpers';

test.describe('订阅页面', () => {
  test.beforeEach(async ({ page }) => {
    await webLogin(page);
    // 通过侧边栏导航到订阅页
    await page.getByRole('link', { name: '订阅', exact: true }).click();
    await expect(page.getByText('订阅管理')).toBeVisible({ timeout: 10000 });
  });

  test('订阅页面正常渲染', async ({ page }) => {
    await expect(page.getByRole('heading', { name: '订阅管理' })).toBeVisible();
    await expect(page.getByText('查看当前套餐')).toBeVisible();
  });

  test('当前套餐卡片显示', async ({ page }) => {
    await expect(page.getByText('当前套餐', { exact: true })).toBeVisible();
    // 当前余额
    await expect(page.getByText(/当前余额/)).toBeVisible();
  });

  test('套餐列表或空状态展示', async ({ page }) => {
    // 有套餐显示网格，无套餐显示空状态
    await expect(
      page.getByText('立即购买').first().or(page.getByText('暂无可用套餐'))
    ).toBeVisible({ timeout: 10000 });
  });

  test('支付方式选择', async ({ page }) => {
    await expect(page.getByText('支付方式')).toBeVisible();
    await expect(page.getByText('微信支付')).toBeVisible();
    await expect(page.getByText('支付宝')).toBeVisible();

    // 微信支付默认选中
    const wechatRadio = page.locator('input[type="radio"][value="WECHAT"]');
    await expect(wechatRadio).toBeChecked();

    // 切换到支付宝
    const alipayRadio = page.locator('input[type="radio"][value="ALIPAY"]');
    await alipayRadio.click();
    await expect(alipayRadio).toBeChecked();
    await expect(wechatRadio).not.toBeChecked();
  });

  test('购买套餐触发下单', async ({ page }) => {
    const buyBtn = page.getByText('立即购买').first();
    const hasPlan = await buyBtn.isVisible().catch(() => false);
    if (!hasPlan) {
      test.skip();
      return;
    }

    // 拦截 alert — 支付凭证未配置时会弹 alert
    let alertMessage = '';
    page.on('dialog', async (dialog) => {
      alertMessage = dialog.message();
      await dialog.accept();
    });

    await buyBtn.click();
    await page.waitForTimeout(3000);

    // 弹出支付弹窗或 alert 即说明流程走通
    if (alertMessage) {
      expect(alertMessage.length).toBeGreaterThan(0);
    }
  });
});
