import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  globalSetup: './realWorktreesGuard.ts',
  // Takes in launching the app, which is slow while other tasks are testing.
  timeout: 30_000,
  retries: 0,
  // Every test launches its own app, with its own userData, home and window.
  fullyParallel: true,
  workers: process.env.CI ? 3 : 6,
  // Started in this order, so the longest test does not run on alone at the end.
  projects: [
    { name: 'longest', testMatch: 'launch.test.ts' },
    { name: 'rest', testIgnore: 'launch.test.ts' },
  ],
  reporter: [['list'], ...(process.env.OUIJIT_E2E_RECORDINGS ? [['./affected/reporter.mjs'] as const] : [])],
  outputDir: './results',
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
});
