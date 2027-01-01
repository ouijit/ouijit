import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { Command } from 'commander';
import { authorizationIn } from '../../credentialFile';
import { tokenFile } from '../tokenFile';

import { registerAskCommands } from '../../cli/commands/ask';
import { startHookServer, stopHookServer } from '../../hookServer';
import { getApiPort } from '../../apiPort';
import { issueToken } from '../../apiAuth';
import { initCliPanels } from '../../cliPanels';
import { invoke, onPush } from '../../ipc/helpers';
import { endAllPtys, killPty, spawnPty } from '../../ptyManager';
import { askRecord, decide, decisions, ended } from '../../decisions';
import { _resetCacheForTesting } from '../../db';
import type { CliAskOp, CliAskResponse, Decision } from '../../types';

const sent: [string, ...unknown[]][] = [];
onPush((channel, args) => sent.push([channel, ...args]));

let tmpDir: string;
let worktree: string;
let ptyId: string;

async function ouijit(...args: string[]): Promise<unknown> {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((data) => {
    chunks.push(String(data));
    return true;
  });
  const program = new Command();
  program.exitOverride();
  registerAskCommands(program);
  try {
    await program.parseAsync(args, { from: 'user' });
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(chunks.join(''));
}

async function until<T>(read: () => T | undefined | null | false, what: string): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() - started > 10_000) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** An ask read back over the API as the terminal `file` is the credential of, for while another command is still running. */
async function readBack(
  id: string,
  file = process.env['OUIJIT_CREDENTIAL_FILE']!,
): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`http://127.0.0.1:${getApiPort()}/api/ask/${id}`, {
    headers: { authorization: authorizationIn(await fs.readFile(file, 'utf8')) },
  });
  return { status: res.status, data: ((await res.json()) as { data?: unknown }).data };
}

const held = (command: string) => until(() => decisions().find((d) => d.ask.command === command), command);

/** The window, starting an approved run in its card's runner, as `cli:ask-op` asks it to. */
async function startsInTheWindow(answer: CliAskResponse): Promise<CliAskOp> {
  const op = await until(() => sent.find(([channel]) => channel === 'cli:ask-op')?.[1] as CliAskOp, 'the run');
  sent.length = 0;
  await invoke('cli-asks:respond', [op.requestId, answer]);
  return op;
}

beforeAll(async () => {
  _resetCacheForTesting();
  tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-asks-')));
  const repo = path.join(tmpDir, 'project');
  worktree = path.join(tmpDir, 'T-1');
  await fs.mkdir(repo);
  await fs.mkdir(worktree);

  await startHookServer();
  initCliPanels();
  const spawned = await spawnPty({
    cwd: worktree,
    projectPath: repo,
    taskId: 1,
    worktreePath: worktree,
    label: 'Fix auth',
  });
  if (!spawned.success) throw new Error(spawned.error);
  ptyId = spawned.ptyId!;
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
  vi.stubEnv('OUIJIT_CREDENTIAL_FILE', tokenFile(issueToken(ptyId, 'host')));
  vi.stubEnv('OUIJIT_SESSION_ID', ptyId);
});

afterAll(async () => {
  endAllPtys();
  // The test's own killPty gives an interactive shell, which ignores SIGTERM, 3s before forcing it.
  await new Promise((resolve) => setTimeout(resolve, 3500));
  vi.unstubAllEnvs();
  await stopHookServer();
  await fs.rm(tmpDir, { recursive: true, force: true });
}, 10_000);

describe("a terminal's ask", () => {
  test('waits in the main process until the user decides, is read back by its id however it went, and a closed terminal declines what it left', async () => {
    const signing = ouijit('ask', 'run', '--wait', '-m', 'Needs the keychain', '--', 'npm', 'run', 'sign');
    const sign = await held('npm run sign');
    expect(sign).toMatchObject<Partial<Decision>>({
      from: ptyId,
      kind: 'ask',
      message: 'Needs the keychain',
      ask: { command: 'npm run sign', cwd: worktree, wait: true },
    });

    // Approved, it starts on its card in the window, and the asker hears once the window reports its end.
    const deciding = decide(sign.id, { kind: 'run', privately: true });
    const op = await startsInTheWindow({ ok: true, started: 'running' });
    expect(op).toMatchObject({ askId: sign.id, fromPtyId: ptyId, privately: true, ask: { command: 'npm run sign' } });
    expect(await deciding).toBe(true);
    expect((await readBack(sign.id)).data).toEqual({
      command: 'npm run sign',
      cwd: worktree,
      id: sign.id,
      status: 'running',
    });
    ended(sign.id, { exitCode: 0, output: 'signed with the keychain' });
    const signed = {
      command: 'npm run sign',
      cwd: worktree,
      id: sign.id,
      status: 'exited',
      exitCode: 0,
      private: true,
    };
    expect(await signing).toEqual(signed);
    expect(await ouijit('ask', 'get', sign.id)).toEqual(signed);
    expect(await decide(sign.id, { kind: 'decline' })).toBe(false);

    const cleaning = ouijit('ask', 'run', '--wait', '--', 'rm', '-rf', 'dist');
    const clean = await held('rm -rf dist');
    await decide(clean.id, { kind: 'decline' });
    expect(await cleaning).toEqual({ command: 'rm -rf dist', cwd: worktree, id: clean.id, status: 'declined' });

    // Without --wait the reply comes at once with the id it is read back by, and the ask still waits on the user.
    const pushing = (await ouijit('ask', 'run', '--', 'git', 'push')) as { id: string };
    expect(pushing).toEqual({ command: 'git push', cwd: worktree, id: pushing.id, status: 'pending' });
    const approving = decide(pushing.id, { kind: 'run' });
    await startsInTheWindow({ ok: true, started: 'running' });
    await approving;
    ended(pushing.id, { exitCode: 1, output: `${'noise\n'.repeat(150)}rejected: non-fast-forward` });
    const pushed = (await ouijit('ask', 'get', pushing.id)) as { output: string };
    expect(pushed).toMatchObject({ status: 'exited', exitCode: 1 });
    expect(pushed.output.split('\n')).toHaveLength(100);
    expect(pushed.output.endsWith('rejected: non-fast-forward')).toBe(true);

    // Stopped by the user, it reads back as stopped whatever it exited with.
    const serving = (await ouijit('ask', 'run', '--', 'npm', 'run', 'serve')) as { id: string };
    const approvingServe = decide(serving.id, { kind: 'run' });
    await startsInTheWindow({ ok: true, started: 'running' });
    await approvingServe;
    ended(serving.id, { exitCode: 0, output: 'bye', stopped: true });
    expect(await ouijit('ask', 'get', serving.id)).toMatchObject({ status: 'exited', exitCode: 0, stopped: true });

    // Only whoever asked reads it back.
    expect((await readBack(pushing.id, tokenFile(issueToken('pty_stranger', 'host')))).status).toBe(404);

    const tagging = (await ouijit('ask', 'run', '--', 'git', 'tag', 'v2')) as { id: string };
    const deploying = ouijit('ask', 'run', '--wait', '--', 'make', 'deploy');
    const deploy = await held('make deploy');
    expect(decisions().map((d) => d.ask.command)).toEqual(['git tag v2', 'make deploy']);

    killPty(ptyId);
    expect(await deploying).toEqual({ command: 'make deploy', cwd: worktree, id: deploy.id, status: 'declined' });
    expect(askRecord(tagging.id)?.answer).toEqual({ id: tagging.id, status: 'declined' });
    expect(decisions()).toEqual([]);
    expect(sent.some(([channel]) => channel === 'cli:ask-op')).toBe(false);
  });
});
