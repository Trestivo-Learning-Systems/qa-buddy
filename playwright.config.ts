import { defineConfig, devices } from '@playwright/test';

const APP_PORT = process.env.APP_PORT ?? '4173';
const browserProjects = (process.env.QA_BUDDY_BROWSERS || 'chromium')
  .split(',')
  .map((name) => name.trim())
  .filter((name): name is 'chromium' | 'firefox' | 'webkit' =>
    ['chromium', 'firefox', 'webkit'].includes(name),
  );

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 4 : undefined,
  timeout: 30_000,
  expect: { timeout: 10_000 },

  // blob is what lets sharded CI runs merge into one report; json feeds the dashboard.
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
    ['blob', { outputDir: 'blob-report' }],
    ['./packages/reporter/index.mjs'],
  ],

  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: 'on-first-retry',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: browserProjects.map((name) => ({
    name,
    use:
      name === 'firefox'
        ? { ...devices['Desktop Firefox'] }
        : name === 'webkit'
          ? { ...devices['Desktop Safari'] }
          : { ...devices['Desktop Chrome'] },
  })),

  // The results API is a long-lived service (npm run dev). It is intentionally
  // not a webServer here: Playwright tears those down before reporters finish.
  webServer: [
    {
      command: 'node apps/demo-app/server.mjs',
      url: `http://127.0.0.1:${APP_PORT}`,
      reuseExistingServer: !process.env.CI || process.env.QA_BUDDY_REUSE_DEMO === '1',
      timeout: 15_000,
    },
  ],
});
