import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: process.env.BASE_URL || 'https://naguib-selim-turn-dashboard.ahmed-mans-700005.workers.dev',
    headless: true,
    trace: 'retain-on-failure'
  }
});
