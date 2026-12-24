import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ChatHost } from '../../../chat/host';
import { _resetCacheForTesting } from '../../../db';
import { registerSandboxProviders } from '../../../sandbox';
import { _resetSandboxRegistryForTesting } from '../../../sandbox/registry';
import { setCustomSandboxConfig } from '../../../sandbox/custom/config';
import { watchSandboxMarker } from '../../../sandbox/nono/binary';
import { CLI_REFERENCE } from '../../../hookServer';
import { getCliReferencePath } from '../../../cliReferencePath';
import type { ChatSnapshot, UserMessageNode } from '../../../chat/model';
import { writeFakeExecutable } from '../../fakeExecutable';
import { loadCassette, loadCassettes, replayingSpawn } from './cassette';

const originalPath = process.env.PATH;
let bin: string;
let codexRunning: string;

beforeAll(() => {
  _resetCacheForTesting();
  _resetSandboxRegistryForTesting();
  registerSandboxProviders();
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
  writeFakeExecutable(path.join(bin, 'claude'), '#!/bin/sh\necho "99.0.0"\n');
  codexRunning = path.join(bin, 'codex-running');
  // As Codex answers `login status`, exiting 1 while logged out; otherwise it starts and never answers the driver.
  writeFakeExecutable(
    path.join(bin, 'codex'),
    `#!/bin/sh
bin="\${0%/*}"
case "$1" in --version) echo "codex-cli 0.177.3" ;; login) if [ -f "$bin/codex-logged-in" ]; then echo "Logged in"; else echo "Not logged in"; exit 1; fi ;; *) touch "$bin/codex-running"; exec sleep 600 ;; esac
`,
  );
  process.env.PATH = `${bin}:${originalPath}`;
});

afterAll(() => {
  process.env.PATH = originalPath;
  delete process.env.CLAUDE_CONFIG_DIR;
});

async function until(host: ChatHost, id: string, done: (snapshot: ChatSnapshot) => boolean): Promise<ChatSnapshot> {
  for (const started = Date.now(); Date.now() - started < 20_000;) {
    const snapshot = host.snapshot(id)!;
    if (done(snapshot)) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${id} never got there`);
}

const users = (snapshot: ChatSnapshot) =>
  snapshot.nodes.filter((node): node is UserMessageNode => node.kind === 'user_message');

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
    writeFakeExecutable(launcher, '#!/bin/sh\necho "launch: rule mcp-proxy is not valid" >&2\nexit 1\n');
    await setCustomSandboxConfig(dir, { command: launcher });
    // What it says is read after it has exited, as can happen with any launcher.
    const late = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const lateLauncher = path.join(path.dirname(launcher), 'late');
    writeFakeExecutable(lateLauncher, '#!/bin/sh\n(sleep 0.2; echo "launch: said late" >&2) &\nexit 1\n');
    await setCustomSandboxConfig(late, { command: lateLauncher });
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
        id: 'late',
        agent: 'claude',
        projectPath: late,
        cwd: late,
        taskId: null,
        sandbox: sandbox(late),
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

      expect((await settled(host, 'late')).info.statusDetail).toMatch(/exited with code 1\nlaunch: said late$/);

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
      await host.stop('late');
      await host.stop('unset');
      await host.stop('logged-out');
    }
  });

  test('that never finishes starting can still be stopped, before its agent is running and after', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    fs.writeFileSync(path.join(bin, 'codex-logged-in'), '');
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

describe('a chat that cannot start yet', () => {
  test('keeps what is sent, and sends it once the agent logs in, or once a machine with no sandbox gets one', async () => {
    fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
    fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
    process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
    const loggedIn = path.join(bin, 'logged-in');
    // As Claude Code answers `auth status`: JSON, and exit 1 while logged out.
    writeFakeExecutable(
      path.join(bin, 'claude'),
      `#!/bin/sh\ncase "$1" in auth) if [ -f "\${0%/*}/logged-in" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; exit 1; fi ;; *) echo "${loadCassette('claude').version}" ;; esac\n`,
    );
    const prompt =
      'Create a file named hello.txt containing the single word hi, using your file editing tool. Then reply with exactly: done';
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const host = new ChatHost({ spawnProcess: replayingSpawn(loadCassettes('claude')) });
    const approve = host.subscribe((sessionId, { event }) => {
      if (event.type !== 'node' || event.node.kind !== 'request' || event.node.status !== 'pending') return;
      const allow = event.node.options.find((option) => option.kind.startsWith('allow'));
      queueMicrotask(() =>
        host.answer(
          sessionId,
          event.node.id,
          allow ? { kind: 'option', optionId: allow.id } : { kind: 'answers', answers: {} },
        ),
      );
    });

    try {
      await host.start({ id: 'waits', agent: 'claude', projectPath: dir, cwd: dir, taskId: null });
      expect((await settled(host, 'waits')).info.agentLogin).toMatch(/auth login$/);
      await host.prompt('waits', { text: prompt });
      expect(users(host.snapshot('waits')!)).toMatchObject([{ text: prompt, held: true }]);

      fs.writeFileSync(loggedIn, '');
      const answered = await until(
        host,
        'waits',
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message' && /done/i.test(n.text)),
      );
      expect(answered.info.agentLogin).toBeUndefined();
      expect(users(answered).map((node) => [node.text, node.held])).toEqual([[prompt, undefined]]);

      const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-install-')), 'no-sandbox');
      fs.writeFileSync(marker, 'No sandbox here: nono could not be verified (nono-aarch64 failed its checksum)');
      watchSandboxMarker(marker);
      await host.start({
        id: 'unsandboxed',
        agent: 'claude',
        projectPath: dir,
        cwd: dir,
        taskId: null,
        sandbox: { provider: 'nono', settings: dir },
      });
      const refused = await settled(host, 'unsandboxed');
      expect(refused.info.sandboxRefused).toEqual({
        reason: 'No sandbox here: nono could not be verified (nono-aarch64 failed its checksum)',
        platform: expect.stringMatching(/^(macOS|Linux) /),
      });
      await host.prompt('unsandboxed', { text: prompt });
      expect(users(host.snapshot('unsandboxed')!)).toMatchObject([{ text: prompt, held: true }]);

      // Installing a verified nono there takes the marker away; the chat starts by itself and gets what was sent.
      fs.rmSync(marker);
      const started = await until(
        host,
        'unsandboxed',
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message'),
      );
      expect(started.info.sandboxRefused).toBeUndefined();
      expect(users(started).map((node) => [node.text, node.held])).toEqual([[prompt, undefined]]);
    } finally {
      approve();
      await host.stop('waits');
      await host.stop('unsandboxed');
    }
  }, 30_000);
});

describe('a chat on a machine with no sandbox', () => {
  test('runs without one only once the user chooses that for it, and no other chat follows', async () => {
    fs.mkdirSync(path.dirname(getCliReferencePath()), { recursive: true });
    fs.writeFileSync(getCliReferencePath(), CLI_REFERENCE);
    process.env.CLAUDE_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-claude-'));
    const agents = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-agents-'));
    fs.writeFileSync(
      path.join(agents, 'claude'),
      `#!/bin/sh\ncase "$1" in auth) echo '{"loggedIn":true}' ;; *) echo "${loadCassette('claude').version}" ;; esac\n`,
      { mode: 0o755 },
    );
    const before = process.env.PATH;
    process.env.PATH = `${agents}:/usr/bin:/bin`;
    const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-install-')), 'no-sandbox');
    fs.writeFileSync(marker, 'No sandbox here: nono could not be verified (nono-aarch64 failed its checksum)');
    watchSandboxMarker(marker);
    const replay = replayingSpawn(loadCassettes('claude'));
    const spawned: string[][] = [];
    const host = new ChatHost({
      spawnProcess: (file, args, ...rest) => {
        spawned.push([file, ...args]);
        return replay(file, args, ...rest);
      },
    });
    const approve = host.subscribe((sessionId, { event }) => {
      if (event.type !== 'node' || event.node.kind !== 'request' || event.node.status !== 'pending') return;
      const allow = event.node.options.find((option) => option.kind.startsWith('allow'));
      queueMicrotask(() =>
        host.answer(
          sessionId,
          event.node.id,
          allow ? { kind: 'option', optionId: allow.id } : { kind: 'answers', answers: {} },
        ),
      );
    });
    const prompt =
      'Create a file named hello.txt containing the single word hi, using your file editing tool. Then reply with exactly: done';
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-chat-')));
    const start = (id: string) =>
      host.start({
        id,
        agent: 'claude',
        projectPath: dir,
        cwd: dir,
        taskId: null,
        sandbox: { provider: 'nono', settings: dir },
      });

    try {
      await start('chosen');
      await start('other');
      await host.prompt('chosen', { text: prompt });
      await expect(host.runUnsandboxed('nobody')).rejects.toThrow();

      // Well past the interval it checks for a sandbox on, neither has started.
      await new Promise((resolve) => setTimeout(resolve, 6000));
      for (const id of ['chosen', 'other']) {
        expect(host.snapshot(id)!.info).toMatchObject({ status: 'error', sandboxRefused: expect.anything() });
        expect(host.snapshot(id)!.info.unsandboxed).toBeUndefined();
      }
      expect(users(host.snapshot('chosen')!)).toMatchObject([{ text: prompt, held: true }]);
      expect(spawned).toEqual([]);
      await host.runUnsandboxed('chosen');
      const started = await until(
        host,
        'chosen',
        (s) => s.info.status === 'idle' && s.nodes.some((n) => n.kind === 'assistant_message'),
      );
      expect(started.info).toMatchObject({ unsandboxed: true });
      expect(started.info.sandboxRefused).toBeUndefined();
      expect(users(started).map((node) => [node.text, node.held])).toEqual([[prompt, undefined]]);
      expect(spawned).toHaveLength(1);
      expect(spawned[0][0]).toBe(path.join(agents, 'claude'));
      expect(spawned[0].join(' ')).not.toMatch(/nono/);

      const other = host.snapshot('other')!.info;
      expect(other).toMatchObject({ status: 'error', sandboxRefused: expect.anything() });
      expect(other.unsandboxed).toBeUndefined();
      await expect(host.runUnsandboxed('chosen')).rejects.toThrow(/not waiting on a sandbox/);
    } finally {
      approve();
      process.env.PATH = before;
      fs.rmSync(marker, { force: true });
      await host.stop('chosen');
      await host.stop('other');
    }
  }, 40_000);
});
