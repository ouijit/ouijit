import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.test.ts',
  globalSetup: './realWorktreesGuard.ts',
  timeout: 10_000,
  retries: 0,
  // Every test launches its own app, with its own userData, home and window.
  fullyParallel: true,
  workers: process.env.CI ? 3 : 6,
  reporter: [['list']],
  outputDir: './results',
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
});
