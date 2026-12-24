import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * macOS's /usr/bin/git is a shim that finds the real one again on every call,
 * three times slower than git itself. The tests' processes inherit this.
 */
if (process.platform === 'darwin') {
  const git = spawnSync('/usr/bin/xcrun', ['-f', 'git'], { encoding: 'utf8' }).stdout?.trim();
  if (git) {
    // Git alone: the `cc` beside it cannot find the SDK without its own shim. It looks for the rest of itself from `bin`.
    const own = path.join(import.meta.dirname, 'node_modules', '.cache', 'git');
    const made = `${own}.${process.pid}`;
    fs.mkdirSync(path.join(made, 'bin'), { recursive: true });
    fs.symlinkSync(git, path.join(made, 'bin', 'git'));
    for (const dir of ['libexec', 'share']) fs.symlinkSync(path.join(git, '..', '..', dir), path.join(made, dir));
    try {
      fs.renameSync(made, own);
    } catch {
      fs.rmSync(made, { recursive: true });
    }
    process.env.PATH = `${path.join(own, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`;
  }
}

/**
 * Files share a process, each in its own context, so an environment and its
 * modules load once per worker. Not vmThreads: a thread's process.env is a copy,
 * so agentGuard's HOME would not reach os.homedir().
 */
const SHARED_PROCESS = 'vmForks';

/**
 * Backstops, not waits. macOS checks each new executable one at a time across
 * the machine, so with several test runs at once any test that starts one can queue.
 */
const PROCESS_LIMITS = { testTimeout: 20_000, expect: { poll: { interval: 5, timeout: 5000 } } };

export default defineConfig({
  test: {
    globalSetup: ['./src/__tests__/holderGuard.ts'],
    projects: [
      {
        test: {
          name: 'unit',
          ...PROCESS_LIMITS,
          pool: SHARED_PROCESS,
          setupFiles: [
            './src/__tests__/agentGuard.ts',
            './src/__tests__/quickWaits.ts',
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
          ...PROCESS_LIMITS,
          globalSetup: ['./src/__tests__/integration/build.ts'],
          setupFiles: [
            './src/__tests__/agentGuard.ts',
            './src/__tests__/quickWaits.ts',
            './src/__tests__/integration/setup.ts',
          ],
          include: ['src/__tests__/integration/**/*.test.ts'],
          exclude: ['e2e/**', 'node_modules/**'],
          isolate: true,
        },
      },
      {
        test: {
          name: 'renderer',
          // The longest take 2s alone, and past the default 5s with several test runs at once.
          testTimeout: 10_000,
          environment: 'jsdom',
          pool: SHARED_PROCESS,
          // Mermaid reaches khroma, whose folder imports only Vite resolves.
          server: { deps: { inline: ['mermaid', 'khroma'] } },
          setupFiles: [
            './src/__tests__/agentGuard.ts',
            './src/__tests__/quickWaits.ts',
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
