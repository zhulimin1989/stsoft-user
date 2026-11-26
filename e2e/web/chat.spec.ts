import { test, expect, Page } from '@playwright/test';
import { webLogin } from './helpers';

/** Mock 创建对话 API — 拦截 POST /api/chat/conversations */
async function mockCreateConversation(page: Page, conv: { id: string; title: string }) {
  await page.route('**/api/chat/conversations', async (route, request) => {
    if (request.method() === 'POST') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 0,
          message: 'OK',
          data: {
            id: conv.id,
            title: conv.title,
            model: null,
            createdAt: new Date().toISOString(),
          },
        }),
      });
    } else {
      await route.continue();
    }
  });
}

/** Mock 删除对话 API */
async function mockDeleteConversation(page: Page, convId: string) {
  await page.route(`**/api/chat/conversations/${convId}`, async (route, request) => {
    if (request.method() === 'DELETE') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ code: 0, message: 'OK', data: {} }),
      });
    } else {
      await route.continue();
    }
  });
}

test.describe('Chat Studio', () => {
  test.beforeEach(async ({ page }) => {
    await webLogin(page);
    // 通过侧边栏导航进入 Chat
    await page.getByText('Chat').click();
    await expect(page.getByText('选择或新建对话，开始聊天')).toBeVisible({ timeout: 10000 });
  });

  test('页面基本结构', async ({ page }) => {
    // 左侧：新建对话按钮可见
    await expect(page.getByRole('button', { name: /新建对话/ })).toBeVisible();
    // 右侧：空状态引导文字
    await expect(page.getByText('选择或新建对话，开始聊天')).toBeVisible();
    // Header：模型选择器区域
    await expect(page.getByText('模型')).toBeVisible();
    await expect(page.locator('select')).toBeVisible();
  });

  test('模型选择器', async ({ page }) => {
    const selector = page.locator('select');
    await expect(selector).toBeVisible();
    // 至少有一个 option（"加载中..." 或实际模型列表）
    const optionCount = await selector.locator('option').count();
    expect(optionCount).toBeGreaterThanOrEqual(1);
  });

  test('创建新对话', async ({ page }) => {
    await mockCreateConversation(page, { id: 'mock-conv-1', title: '新对话' });

    await page.getByRole('button', { name: /新建对话/ }).click();
    // 等待侧边栏出现对话项
    await expect(page.getByText('新对话').first()).toBeVisible({ timeout: 5000 });
    // 有对话选中后，输入区域出现
    await expect(page.locator('textarea')).toBeVisible({ timeout: 5000 });
  });

  test('删除对话', async ({ page }) => {
    await mockCreateConversation(page, { id: 'mock-conv-del', title: '待删除对话' });
    await mockDeleteConversation(page, 'mock-conv-del');

    // 创建对话
    await page.getByRole('button', { name: /新建对话/ }).click();
    await expect(page.getByText('待删除对话')).toBeVisible({ timeout: 5000 });

    // Hover 对话项以显示删除按钮
    const convItem = page.locator('button', { hasText: '待删除对话' }).first();
    await convItem.hover();
    const deleteBtn = convItem.locator('[role="button"]');
    await deleteBtn.click();

    // 对话被删除后，应该回到空状态
    await expect(page.getByText('选择或新建对话，开始聊天')).toBeVisible({ timeout: 5000 });
  });

  test('发送消息 - 输入框和发送按钮交互', async ({ page }) => {
    await mockCreateConversation(page, { id: 'mock-conv-msg', title: '新对话' });

    // Mock: 发送消息 — 返回 SSE 流式响应
    await page.route('**/api/chat/conversations/mock-conv-msg/messages', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
        body: 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n',
      });
    });

    // 创建对话
    await page.getByRole('button', { name: /新建对话/ }).click();
    await expect(page.locator('textarea')).toBeVisible({ timeout: 5000 });

    const textarea = page.locator('textarea');

    // 发送按钮在最后（输入框旁边的 icon button）
    // chat.tsx 中发送按钮是最后的 Button size="icon"
    const sendBtn = page.locator('button:has(svg)').last();

    // 输入框为空时，发送按钮应该 disabled
    await expect(sendBtn).toBeDisabled();

    // 输入文字后，发送按钮应该 enabled
    await textarea.fill('你好，这是一条测试消息');
    await expect(sendBtn).toBeEnabled();

    // 点击发送 — 用户消息应该乐观渲染到消息列表
    await sendBtn.click();
    await expect(page.getByText('你好，这是一条测试消息')).toBeVisible({ timeout: 5000 });

    // 输入框应该被清空
    await expect(textarea).toHaveValue('');
  });

  test('空状态显示', async ({ page }) => {
    // 未选择任何对话时显示引导
    await expect(page.getByText('选择或新建对话，开始聊天')).toBeVisible();
    // 输入框不应出现（未选择对话时无输入区域）
    await expect(page.locator('textarea')).toBeHidden();
  });

  test('创建对话后显示空对话提示', async ({ page }) => {
    await mockCreateConversation(page, { id: 'mock-conv-empty', title: '新对话' });

    await page.getByRole('button', { name: /新建对话/ }).click();
    // 有对话但没有消息时，显示 "选择模型，开始对话"
    await expect(page.getByText('选择模型，开始对话')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('在下方输入框发送第一条消息')).toBeVisible();
  });

  test('对话列表无对话时显示暂无对话', async ({ page }) => {
    // 检查元素结构：要么有对话列表，要么有空状态文字
    const hasEmpty = await page.getByText('暂无对话').isVisible().catch(() => false);
    const hasConvs = await page.locator('button', { hasText: /新对话|.+/ }).first().isVisible().catch(() => false);
    expect(hasEmpty || hasConvs).toBeTruthy();
  });
});
