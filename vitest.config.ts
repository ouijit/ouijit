import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['./src/__tests__/holderGuard.ts'],
    projects: [
      {
        test: {
          name: 'unit',
          setupFiles: ['./src/__tests__/agentGuard.ts', './src/__tests__/setup.ts'],
          include: ['src/__tests__/*.test.ts', 'src/__tests__/cli/**/*.test.ts'],
          exclude: ['e2e/**', 'node_modules/**'],
          isolate: true,
        },
      },
      {
        test: {
          name: 'integration',
          globalSetup: ['./src/__tests__/integration/build.ts'],
          setupFiles: ['./src/__tests__/agentGuard.ts', './src/__tests__/integration/setup.ts'],
          include: ['src/__tests__/integration/**/*.test.ts'],
          exclude: ['e2e/**', 'node_modules/**'],
          isolate: true,
        },
      },
      {
        test: {
          name: 'acceptance',
          globalSetup: ['./acceptance/harness/build.ts'],
          setupFiles: ['./acceptance/harness/setup.ts'],
          include: ['acceptance/**/*.test.ts'],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          isolate: true,
        },
      },
      {
        test: {
          name: 'renderer',
          environment: 'jsdom',
          setupFiles: ['./src/__tests__/agentGuard.ts', './src/__tests__/renderer/setup.ts'],
          include: ['src/__tests__/renderer/**/*.test.tsx'],
          exclude: ['e2e/**', 'node_modules/**'],
          isolate: true,
        },
      },
    ],
  },
});
