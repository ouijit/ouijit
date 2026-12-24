import { defineConfig } from 'vitest/config';

/**
 * Files share a process, each in its own context, so an environment and its
 * modules load once per worker. Not vmThreads: a thread's process.env is a copy,
 * so agentGuard's HOME would not reach os.homedir().
 */
const SHARED_PROCESS = 'vmForks';

export default defineConfig({
  test: {
    globalSetup: ['./src/__tests__/holderGuard.ts'],
    projects: [
      {
        test: {
          name: 'unit',
          pool: SHARED_PROCESS,
          setupFiles: [
            './src/__tests__/agentGuard.ts',
            './src/__tests__/leftoverTimers.ts',
            './src/__tests__/setup.ts',
          ],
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
          name: 'renderer',
          // Room for more than one of the waits renderer/setup.ts allows 5s each.
          testTimeout: 20_000,
          environment: 'jsdom',
          pool: SHARED_PROCESS,
          // Mermaid reaches khroma, whose folder imports only Vite resolves.
          server: { deps: { inline: ['mermaid', 'khroma'] } },
          setupFiles: [
            './src/__tests__/agentGuard.ts',
            './src/__tests__/leftoverTimers.ts',
            './src/__tests__/renderer/setup.ts',
          ],
          include: ['src/__tests__/renderer/**/*.test.tsx'],
          exclude: ['e2e/**', 'node_modules/**'],
          isolate: true,
        },
      },
    ],
  },
});
