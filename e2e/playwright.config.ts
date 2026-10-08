import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run dev -w backend',
      cwd: '..',
      url: 'http://localhost:4000/api/health',
      reuseExistingServer: !process.env.CI,
      env: {
        NODE_ENV: 'test',
        E2E_AUTH_BYPASS_SECRET: 'e2e-secret-123456789012345678901',
        MAIL_TRANSPORT: 'stream',
      },
    },
    {
      command: 'npm run dev:worker -w backend',
      cwd: '..',
      reuseExistingServer: !process.env.CI,
      env: {
        NODE_ENV: 'test',
        MAIL_TRANSPORT: 'stream',
        RATE_LIMIT_WINDOW_MS: '2000',
      },
    },
    {
      command: 'npm run dev -w frontend',
      cwd: '..',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
    },
  ],
});
