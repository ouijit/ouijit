import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChatHost } from '../../../chat/host';
import { _resetCacheForTesting } from '../../../db';
import { registerSandboxProviders } from '../../../sandbox';
import { _resetSandboxRegistryForTesting } from '../../../sandbox/registry';
import { setCustomSandboxConfig } from '../../../sandbox/custom/config';
import type { ChatSnapshot } from '../../../chat/model';

const originalPath = process.env.PATH;

beforeAll(() => {
  _resetCacheForTesting();
  _resetSandboxRegistryForTesting();
  registerSandboxProviders();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "99.0.0"\n', { mode: 0o755 });
  // As Codex answers with no login: `login status` says so and exits 1.
  fs.writeFileSync(
    path.join(bin, 'codex'),
    '#!/bin/sh\ncase "$1" in login) echo "Not logged in"; exit 1 ;; *) echo "codex-cli 0.177.3" ;; esac\n',
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}:${originalPath}`;
});

afterAll(() => {
  process.env.PATH = originalPath;
});

async function settled(host: ChatHost, id: string): Promise<ChatSnapshot> {
  for (const started = Date.now(); Date.now() - started < 15_000;) {
    const snapshot = host.snapshot(id)!;
    if (snapshot.info.status !== 'starting' && snapshot.info.status !== 'idle') return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${id} never stopped`);
}

describe('a chat whose launch fails', () => {
  test('says why: what the launcher printed, why Ouijit could not run it, or that the agent needs a login', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const launcher = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-launcher-')), 'launch');
    fs.writeFileSync(launcher, '#!/bin/sh\necho "launch: rule mcp-proxy is not valid" >&2\nexit 1\n', { mode: 0o755 });
    await setCustomSandboxConfig(dir, { command: launcher });
    const unset = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const host = new ChatHost();

    try {
      const sandbox = (settings: string) => ({ provider: 'custom' as const, settings });
      await host.start({
        id: 'refused',
        agent: 'claude',
        projectPath: dir,
        cwd: dir,
        taskId: null,
        sandbox: sandbox(dir),
      });
      await host.start({
        id: 'unset',
        agent: 'claude',
        projectPath: unset,
        cwd: unset,
        taskId: null,
        sandbox: sandbox(unset),
      });

      const refused = await settled(host, 'refused');
      expect(refused.info.status).toBe('error');
      expect(refused.info.statusDetail).toMatch(/exited with code 1\nlaunch: rule mcp-proxy is not valid$/);

      const notSet = await settled(host, 'unset');
      expect(notSet.info.status).toBe('error');
      expect(notSet.info.statusDetail).toContain('No sandbox command configured');

      // An agent with no login is not started, and its own login command comes back for a terminal to run.
      const keys = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, CODEX_API_KEY: process.env.CODEX_API_KEY };
      delete process.env.OPENAI_API_KEY;
      delete process.env.CODEX_API_KEY;
      await host.start({ id: 'logged-out', agent: 'codex', projectPath: unset, cwd: unset, taskId: null });
      const loggedOut = await settled(host, 'logged-out');
      for (const [key, value] of Object.entries(keys)) if (value !== undefined) process.env[key] = value;
      expect(loggedOut.info).toMatchObject({
        status: 'error',
        statusDetail: 'Codex is not logged in.',
        agentLogin: expect.stringMatching(/codex login --device-auth$/),
      });
    } finally {
      await host.stop('refused');
      await host.stop('unset');
      await host.stop('logged-out');
    }
  });
});
