import { defineConfig } from '@playwright/test';

const webBaseURL = process.env.WEB_BASE_URL || process.env.E2E_WEB_URL || 'http://localhost:5173';

export default defineConfig({
  testDir: './e2e/web',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
  ],
  use: {
    baseURL: webBaseURL,
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
});
