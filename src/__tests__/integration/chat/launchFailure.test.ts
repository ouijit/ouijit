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
  // Starts, and never answers the driver's first request.
  fs.writeFileSync(
    path.join(bin, 'codex'),
    '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "99.0.0"; exit 0; fi\nexec sleep 600\n',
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
  test('says why: what the launcher printed, or why Ouijit could not run it', async () => {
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
    } finally {
      await host.stop('refused');
      await host.stop('unset');
    }
  });

  test('that never finishes starting can still be stopped', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const host = new ChatHost();
    await host.start({ id: 'silent', agent: 'codex', projectPath: dir, cwd: dir, taskId: null, eager: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(host.snapshot('silent')?.info.status).toBe('starting');

    const stopped = await Promise.race([
      host.stop('silent').then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 5_000)),
    ]);
    expect(stopped).toBe(true);
    expect(host.isLive('silent')).toBe(false);
  }, 15_000);
});
