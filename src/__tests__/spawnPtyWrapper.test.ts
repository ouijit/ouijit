import { describe, test, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SandboxProvider } from '../sandbox/provider';

import * as apiAuth from '../apiAuth';
import { spawnPty, getActiveSessions, getPtyTaskContext, isPtyActive, endAllPtys, writeToPty } from '../ptyManager';
import { onPush } from '../ipc/helpers';
import { _resetSandboxRegistryForTesting, registerSandboxProvider } from '../sandbox/registry';
import type { SandboxBackendId } from '../sandbox/types';

// The shell stands in for zsh: a script that says what the sandbox handed it,
// then waits for a line telling it what to print and how to exit.
const integrated = { value: true };
const SHELL_SCRIPT =
  'echo "reference=[$OUIJIT_SANDBOX_REFERENCE_FILE]"; read -r line; printf "$line"; exit ${line##*:}';
vi.mock('../shellIntegration', () => ({
  getShellIntegrationDir: () => '/si',
  resolveShellIntegration: () => ({
    id: 'zsh',
    isIntegrated: integrated.value,
    launch: () => ({ file: '/bin/sh', args: ['-c', SHELL_SCRIPT], env: {} }),
  }),
}));

const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-wrapper-')));

// A stand-in wrapper provider that prefixes an argv, as nono does, and runs what it wraps.
const fakeWrapper: SandboxProvider = {
  id: 'nono',
  displayName: 'nono',
  getStatus: async () => ({ providerId: 'nono', available: true }),
  cleanup: vi.fn(),
  prepare: vi.fn(async (ctx) => ({ cwd: ctx.cwd })),
  wrapLaunch: vi.fn(async (launch, ctx) => ({
    file: '/bin/sh',
    args: ['-c', 'echo "wrapped port=$0"; exec "$@"', String(ctx.apiPort), launch.file, ...launch.args],
    env: launch.env,
  })),
};

const pushes: Array<[string, unknown[]]> = [];
const stopListening = onPush((channel, args) => pushes.push([channel, args]));
afterAll(() => {
  stopListening();
  fs.rmSync(cwd, { recursive: true, force: true });
});

const launchFailures = () =>
  pushes.filter(([channel]) => channel === 'sandbox-launch-failed').map(([, args]) => args[0]);
const output = (ptyId: string) =>
  pushes
    .filter(([channel]) => channel === `pty:data:${ptyId}`)
    .map(([, args]) => args[0])
    .join('');

async function until(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Waits for the shell's line, then has it print `text` and exit with `code`. */
async function exitWith(ptyId: string, code: number, text = ''): Promise<number> {
  await until(() => output(ptyId).includes('reference='));
  writeToPty(ptyId, `${text}:${code}\r`);
  await until(() => pushes.some(([channel]) => channel === `pty:exit:${ptyId}`));
  return pushes.find(([channel]) => channel === `pty:exit:${ptyId}`)![1][0] as number;
}

/** Spawn under `provider`, registered as the backend it names. */
async function spawnUnder(provider: SandboxProvider, options: { taskId?: number } = {}) {
  _resetSandboxRegistryForTesting();
  registerSandboxProvider(provider);
  const sandbox = { provider: provider.id as SandboxBackendId, settings: cwd };
  return spawnPty({ cwd, projectPath: cwd, ...options }, sandbox);
}

beforeEach(() => {
  vi.clearAllMocks();
  pushes.length = 0;
  integrated.value = true;
});

afterEach(async () => {
  endAllPtys();
  // Long enough for the holders to read the kill before this worker exits.
  await new Promise((resolve) => setTimeout(resolve, 200));
});

describe('spawnPty wrapper seam', () => {
  test('no wrapper: spawns the shell directly with a host-scoped token', async () => {
    const issue = vi.spyOn(apiAuth, 'issueToken');
    const result = await spawnPty({ cwd, projectPath: cwd });
    expect(result.success).toBe(true);
    expect(issue).toHaveBeenCalledWith(expect.any(String), 'host');

    // A plain shell exiting non-zero is not a launch failure.
    expect(await exitWith(result.ptyId!, 1)).toBe(1);
    expect(output(result.ptyId!)).not.toContain('wrapped');
    expect(output(result.ptyId!)).toContain('reference=[]');
    expect(launchFailures()).toHaveLength(0);
  });

  test('wrapper: prepare + wrapLaunch run, the wrapped argv is what runs, token is sandbox-scoped', async () => {
    const issue = vi.spyOn(apiAuth, 'issueToken');
    const result = await spawnUnder(fakeWrapper, { taskId: 3 });
    expect(result.success).toBe(true);
    expect(fakeWrapper.prepare).toHaveBeenCalledTimes(1);
    expect(fakeWrapper.wrapLaunch).toHaveBeenCalledTimes(1);
    const ptyId = result.ptyId!;

    // Sandbox-hosted shells get the restricted token scope.
    expect(issue).toHaveBeenCalledWith(expect.any(String), 'sandbox');

    // The active session records which backend runs it, and the pty resolves
    // back to its task — what scopes a sandbox token's reach over the API.
    const session = getActiveSessions().find((s) => s.ptyId === ptyId);
    expect(session?.sandbox).toEqual({ provider: 'nono', settings: cwd });
    expect(isPtyActive(ptyId)).toBe(true);
    expect(getPtyTaskContext(ptyId)).toEqual({ projectPath: cwd, taskId: 3 });

    // nono is launch-watched like any wrapper: a refusal before the prompt is reported.
    expect(await exitWith(ptyId, 2)).toBe(2);
    expect(output(ptyId)).toMatch(/wrapped port=\d+/);
    // Its agents load the reference written for this sandbox, at the
    // project's CLI access, which is read only until set.
    expect(output(ptyId)).toMatch(/reference=\[.*ouijit-cli-reference-nono-read\.md\]/);
    expect(launchFailures()).toEqual([{ ptyId, provider: 'nono', exitCode: 2 }]);
  });

  test('wrapper that refuses in prepare fails the spawn, reports why, and revokes the token it was issued', async () => {
    const issue = vi.spyOn(apiAuth, 'issueToken');
    const refusing: SandboxProvider = {
      ...fakeWrapper,
      id: 'custom',
      prepare: vi.fn(async () => {
        throw new Error('No sandbox command configured');
      }),
    };
    const result = await spawnUnder(refusing);
    expect(result).toEqual({ success: false, error: 'No sandbox command configured' });
    expect(getActiveSessions()).toEqual([]);
    expect(launchFailures()).toEqual([
      expect.objectContaining({ provider: 'custom', error: 'No sandbox command configured' }),
    ]);
    const token = issue.mock.results[0].value as string;
    expect(apiAuth.verifyToken(token)).toBeNull();
  });

  test('only a launcher exiting non-zero before the shell signals a prompt is a launch failure', async () => {
    const failed = await spawnUnder({ ...fakeWrapper, id: 'custom' });
    expect(await exitWith(failed.ptyId!, 2, 'policy differs from trunk')).toBe(2);
    expect(launchFailures()).toEqual([{ ptyId: failed.ptyId, provider: 'custom', exitCode: 2 }]);

    pushes.length = 0;
    const prompted = await spawnUnder({ ...fakeWrapper, id: 'custom' });
    expect(await exitWith(prompted.ptyId!, 1, '\\033]133;A\\007$ ')).toBe(1);
    expect(launchFailures()).toHaveLength(0);

    // A shell without integration never signals, so it is not watched.
    integrated.value = false;
    const unwatched = await spawnUnder({ ...fakeWrapper, id: 'custom' });
    expect(await exitWith(unwatched.ptyId!, 3)).toBe(3);
    expect(launchFailures()).toHaveLength(0);
  });
});
