import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until, type CliOptions, type Ouid } from '../harness/ouid';
import { openWindow, type TestWindow } from '../harness/window';
import { opsOf } from './board';

interface Decision {
  id: string;
  from: string;
  message?: string;
  ask: { command: string; cwd: string; url?: string; shell?: boolean; scriptName?: string; sandbox?: unknown };
}

interface Board {
  ouid: Ouid;
  window: TestWindow;
  project: string;
  sandboxed: string;
  host: string;
  ownSandbox: { provider: string; settings: string };
}

/** A project whose custom sandbox only execs what it is given, a terminal in it and one on the host. */
async function sandboxedBoard(): Promise<Board> {
  const ouid = await startOuid();
  const project = await addProject(ouid);
  const launcher = path.join(ouid.world.root, 'launch.sh');
  fs.writeFileSync(launcher, '#!/bin/sh\n[ "$1" = "--" ] && shift\nexec "$@"\n', { mode: 0o755 });
  expect(await ouid.call('sandbox:set-custom-config', project, { command: launcher })).toMatchObject({ success: true });
  for (const [name, command] of [
    ['Dev', 'npm run dev'],
    ['Deploy', 'npm run deploy'],
  ]) {
    await ouid.call('scripts:save', project, { id: '', name, command });
  }
  const window = openWindow(ouid);
  window.handle('panel', () => ({ ok: true, panels: [] }));
  window.handle('ask', () => ({ ok: true, started: 'running' }));
  const spawn = async (sandbox?: string) => {
    const spawned = await ouid.call<{ success: boolean; ptyId: string; error?: string }>('pty:spawn', {
      cwd: project,
      projectPath: project,
      cols: 80,
      rows: 24,
      ...(sandbox && { sandbox }),
    });
    if (!spawned.success) throw new Error(spawned.error);
    return spawned.ptyId;
  };
  return {
    ouid,
    window,
    project,
    sandboxed: await spawn('custom'),
    host: await spawn(),
    ownSandbox: { provider: 'custom', settings: project },
  };
}

/** Runs `ouijit` and returns what it printed, and the panel and ask ops the window was sent meanwhile. */
function driver(b: Board, options: CliOptions) {
  return async (...args: string[]) => {
    const from = b.window.ops.length;
    const result = await b.ouid.cli(args, { cwd: b.project, ...options });
    return {
      ...result,
      panels: opsOf(b.window, 'panel', from),
      asks: opsOf(b.window, 'ask', from),
    };
  };
}

async function waiting(ouid: Ouid, match: (decision: Decision) => boolean): Promise<Decision> {
  return until('the decision', async () => (await ouid.call<Decision[]>('decisions:list')).find(match));
}

describe('a panel a sandboxed terminal adds', () => {
  test('runs in its own sandbox or opens its own machine at once, and waits for the user for anything else', async () => {
    const b = await sandboxedBoard();
    const { ouid, window, project, sandboxed, host, ownSandbox } = b;
    const ouijit = driver(b, { session: sandboxed, sandboxed: true });
    const decide = (id: string, kind: 'run' | 'decline') => ouid.call('decisions:decide', id, { kind });

    expect((await ouijit('panel', 'open', 'script', 'Dev')).panels).toEqual([
      { ptyId: sandboxed, action: 'add', kind: 'runner', value: 'Dev', sandbox: ownSandbox },
    ]);

    const other = await ouijit('panel', 'open', 'script', 'Dev', '--sandbox', 'nono');
    expect(other.json).toMatchObject({ command: 'npm run dev', status: 'pending' });
    expect(other.panels).toEqual([]);
    const dev = await waiting(ouid, (d) => d.ask.command === 'npm run dev');
    expect(dev.ask.sandbox).toEqual({ provider: 'nono', settings: project });
    const asked = window.ops.length;
    await decide(dev.id, 'run');
    expect(opsOf(window, 'ask', asked)).toEqual([
      expect.objectContaining({
        fromPtyId: sandboxed,
        ask: expect.objectContaining({ command: 'npm run dev', sandbox: { provider: 'nono', settings: project } }),
      }),
    ]);

    const deploying = await ouijit('panel', 'open', 'script', 'Deploy', '--sandbox', 'host', '-m', 'Keychain');
    expect(deploying.json).toMatchObject({ command: 'npm run deploy', status: 'pending' });
    expect(deploying.panels).toEqual([]);
    const deploy = await waiting(ouid, (d) => d.ask.command === 'npm run deploy');
    expect(deploy).toMatchObject({ from: sandboxed, message: 'Keychain', ask: { scriptName: 'Deploy' } });
    expect(deploy.ask.sandbox).toBeUndefined();
    const before = window.ops.length;
    await decide(deploy.id, 'run');
    expect(opsOf(window, 'ask', before)).toEqual([
      expect.objectContaining({ fromPtyId: sandboxed, ask: expect.objectContaining({ command: 'npm run deploy' }) }),
    ]);

    for (const url of ['http://localhost:3000', 'http://127.0.0.1:8080/x', 'http://[::1]:5173']) {
      const opened = await ouijit('panel', 'open', 'browser', url);
      expect(opened.panels).toEqual([{ ptyId: sandboxed, action: 'add', kind: 'browser', value: url }]);
    }

    const page = await ouijit('panel', 'open', 'browser', 'https://example.com/admin');
    expect(page.json).toEqual({ sessionId: sandboxed, kind: 'browser', status: 'pending' });
    expect(page.panels).toEqual([]);
    const open = await waiting(ouid, (d) => d.ask.url === 'https://example.com/admin');
    expect(open).toMatchObject({ from: sandboxed, ask: { command: 'https://example.com/admin' } });
    const shown = window.ops.length;
    await decide(open.id, 'run');
    expect(opsOf(window, 'panel', shown)).toEqual([
      { ptyId: sandboxed, action: 'add', kind: 'browser', value: 'https://example.com/admin' },
    ]);
    expect(opsOf(window, 'ask', shown)).toEqual([]);
    const declined = window.ops.length;
    await ouijit('panel', 'open', 'browser', 'https://example.org');
    await decide((await waiting(ouid, (d) => d.ask.url === 'https://example.org')).id, 'decline');
    expect(window.ops.length).toBe(declined);

    for (const args of [
      ['panel', 'open', 'browser', 'http://localhost:3000', host],
      ['panel', 'open', 'script', 'Dev', host],
    ]) {
      const refused = await ouijit(...args);
      expect(refused.stderr).toMatch(/Forbidden/);
      expect(refused.panels).toEqual([]);
    }
    for (const args of [
      ['diff', 'open'],
      ['diff', 'close'],
      ['panel', 'focus', 'panel-1'],
      ['panel', 'hide'],
    ]) {
      expect((await ouijit(...args)).panels).toEqual([expect.objectContaining({ ptyId: sandboxed })]);
      const refused = await ouijit(...args, host);
      expect(refused.stderr).toMatch(/Forbidden/);
      expect(refused.panels).toEqual([]);
    }
    expect(await ouid.call('decisions:list')).toEqual([]);
  });

  test("from the host, adds as it always has: a runner where it asks or the window's default, any page at once", async () => {
    const b = await sandboxedBoard();
    const ouijit = driver(b, { session: b.host });
    expect((await ouijit('panel', 'open', 'script', 'Dev')).panels).toEqual([
      { ptyId: b.host, action: 'add', kind: 'runner', value: 'Dev' },
    ]);
    expect((await ouijit('panel', 'open', 'script', 'Dev', '--sandbox', 'host')).panels).toMatchObject([
      { sandbox: 'none' },
    ]);
    expect((await ouijit('panel', 'open', 'script', 'Dev', '--sandbox', 'custom')).panels).toMatchObject([
      { sandbox: b.ownSandbox },
    ]);
    expect((await ouijit('panel', 'open', 'browser', 'https://example.com', b.sandboxed)).panels).toEqual([
      { ptyId: b.sandboxed, action: 'add', kind: 'browser', value: 'https://example.com' },
    ]);
    expect(await b.ouid.call('decisions:list')).toEqual([]);
  });
});

describe('a shell beside a terminal', () => {
  test('from a sandbox opens in that sandbox, or anywhere else once the user approves, and a sandbox reaches only the terminals in its own', async () => {
    const b = await sandboxedBoard();
    const { ouid, window, project, sandboxed, host, ownSandbox } = b;
    const ouijit = driver(b, { session: sandboxed, sandboxed: true });

    expect((await ouijit('panel', 'open', 'shell')).panels).toEqual([
      { ptyId: sandboxed, action: 'add', kind: 'runner', value: 'Shell', shell: true, sandbox: ownSandbox },
    ]);
    for (const [sandbox, place] of [
      ['host', undefined],
      ['nono', { provider: 'nono', settings: project }],
    ] as const) {
      const asked = await ouijit('panel', 'open', 'shell', '--sandbox', sandbox, '-m', 'To sign in');
      expect(asked.json).toMatchObject({ status: 'pending' });
      expect(asked.panels).toEqual([]);
      const shell = await waiting(ouid, (d) => !!d.ask.shell);
      expect(shell).toMatchObject({ from: sandboxed, message: 'To sign in', ask: { cwd: project } });
      expect(shell.ask.sandbox).toEqual(place);
      const before = window.ops.length;
      await ouid.call('decisions:decide', shell.id, { kind: 'run', privately: true });
      expect(opsOf(window, 'ask', before)).toEqual([
        expect.objectContaining({
          fromPtyId: sandboxed,
          privately: true,
          ask: expect.objectContaining({ shell: true }),
        }),
      ]);
    }
    expect(await ouid.call('decisions:list')).toEqual([]);

    expect((await ouijit('panel', 'read', 'panel-1')).panels).toEqual([
      { ptyId: sandboxed, action: 'read', value: 'panel-1', readerSandbox: ownSandbox, readerPtyId: sandboxed },
    ]);

    // Even at Whole board, a terminal on the host is out of reach: it may be the user's own shell.
    await ouid.call('settings:set-global', `sandboxCliAccess:${project}`, 'all');
    expect((await ouijit('session', 'read', host)).stderr).toMatch(/outside your sandbox/);
    expect((await ouijit('session', 'paste', host, 'rm -rf ~')).stderr).toMatch(/outside your sandbox/);
    expect((await ouijit('session', 'read', sandboxed)).code).toBe(0);
    await ouid.call('settings:set-global', `sandboxCliAccess:${project}`, 'read');

    const fromHost = driver(b, { session: host });
    expect((await fromHost('panel', 'open', 'shell')).panels).toEqual([
      { ptyId: host, action: 'add', kind: 'runner', value: 'Shell', shell: true },
    ]);
    expect((await fromHost('panel', 'open', 'shell', '--sandbox', 'host')).panels).toMatchObject([{ sandbox: 'none' }]);
    expect((await fromHost('panel', 'read', 'panel-1')).panels).toEqual([
      { ptyId: host, action: 'read', value: 'panel-1' },
    ]);
    expect((await fromHost('session', 'read', sandboxed)).code).toBe(0);
  });
});
