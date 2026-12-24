import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChatHost } from '../../../chat/host';
import { _resetCacheForTesting } from '../../../db';
import { registerSandboxProviders } from '../../../sandbox';
import { _resetSandboxRegistryForTesting } from '../../../sandbox/registry';
import { setCustomSandboxConfig } from '../../../sandbox/custom/config';
import type { ChatSnapshot } from '../../../chat/model';
import { writeFakeExecutable } from '../../fakeExecutable';

const originalPath = process.env.PATH;
let codexRunning: string;

beforeAll(() => {
  _resetCacheForTesting();
  _resetSandboxRegistryForTesting();
  registerSandboxProviders();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  writeFakeExecutable(path.join(bin, 'claude'), '#!/bin/sh\necho "99.0.0"\n');
  codexRunning = path.join(bin, 'codex-running');
  // Starts, and never answers the driver's first request.
  writeFakeExecutable(
    path.join(bin, 'codex'),
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "99.0.0"; exit 0; fi\ntouch "${0%/*}/codex-running"\nexec sleep 600\n',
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
  test('says why: what the launcher printed, or why Ouijit could not run it', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const launcher = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-launcher-')), 'launch');
    writeFakeExecutable(launcher, '#!/bin/sh\necho "launch: rule mcp-proxy is not valid" >&2\nexit 1\n');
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
    } finally {
      await host.stop('refused');
      await host.stop('unset');
    }
  });

  test('that never finishes starting can still be stopped, before its agent is running and after', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const host = new ChatHost();
    const stops = async (id: string) => {
      expect(host.snapshot(id)?.info.status).toBe('starting');
      await host.stop(id);
      expect(host.isLive(id)).toBe(false);
    };
    const silent = { agent: 'codex', projectPath: dir, cwd: dir, taskId: null, eager: true } as const;

    await host.start({ id: 'unspawned', ...silent });
    expect(fs.existsSync(codexRunning)).toBe(false);
    await stops('unspawned');

    fs.rmSync(codexRunning, { force: true });
    await host.start({ id: 'silent', ...silent });
    await vi.waitFor(() => expect(fs.existsSync(codexRunning)).toBe(true), { timeout: 10_000 });
    await stops('silent');
  }, 15_000);
});
