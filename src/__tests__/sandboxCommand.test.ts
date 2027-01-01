import { describe, test, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';

import { startHookServer, stopHookServer } from '../hookServer';
import { getApiPort } from '../apiPort';
import { issueToken } from '../apiAuth';
import { credentialText } from '../credentialFile';
import { onPush } from '../ipc/helpers';
import { registerSandboxProviders } from '../sandbox';
import { setCustomSandboxConfig } from '../sandbox/custom/config';

const pushed = vi.fn();
onPush((channel, args) => pushed(channel, ...args));

const TASK = { projectPath: '/Users/dev/code/proj', taskId: 3, worktreePath: '/Users/dev/wt/T-3' };

vi.mock('../ptyManager', () => ({
  isPtyActive: () => true,
  getPtyTaskContext: () => ({ projectPath: TASK.projectPath, taskId: TASK.taskId }),
  callerTerminal: (ptyId: string) => ptyId,
  getPtySpawnContext: () => TASK,
}));
vi.mock('../sandbox/gitDir', () => ({
  sandboxGitGrants: async () => ({ gitDir: '/Users/dev/code/proj/.git', writableDirs: [], writableFiles: [] }),
}));

function request(method: string, path: string, token: string, body?: Record<string, unknown>) {
  return new Promise<{ status: number; data: Record<string, unknown> }>((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: getApiPort(),
        path,
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk: Buffer) => (raw += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode!, data: raw ? JSON.parse(raw) : {} }));
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeAll(async () => {
  registerSandboxProviders();
  await startHookServer();
});
afterAll(() => stopHookServer());

describe('ouijit sandbox', () => {
  test('wraps one command for a host terminal, hands it a token of its own, and takes it back after', async () => {
    await setCustomSandboxConfig(TASK.projectPath, { command: '/opt/sb --strict' });
    const host = issueToken('pty-1', 'host');

    const sandboxed = await request('POST', '/api/sandbox/wrap', issueToken('pty-2', 'sandbox'), {
      argv: ['claude'],
      cwd: TASK.worktreePath,
      backend: 'custom',
    });
    expect(sandboxed.status).toBe(403);

    const wrap = await request('POST', '/api/sandbox/wrap', host, {
      argv: ['claude', '--dangerously-skip-permissions'],
      cwd: TASK.worktreePath,
      backend: 'custom',
    });
    expect(wrap.status).toBe(200);
    const wrapped = wrap.data.data as { file: string; args: string[]; env: Record<string, string>; token: string };
    expect([wrapped.file, ...wrapped.args]).toEqual([
      '/opt/sb',
      '--strict',
      '--',
      'claude',
      '--dangerously-skip-permissions',
    ]);
    const credentialFile = wrapped.env.OUIJIT_CREDENTIAL_FILE;
    expect(fs.readFileSync(credentialFile, 'utf8')).toBe(credentialText(wrapped.token));
    expect(JSON.stringify([wrapped.file, wrapped.args, wrapped.env])).not.toContain(wrapped.token);
    expect(pushed).toHaveBeenLastCalledWith('terminal-sandbox', {
      ptyId: 'pty-1',
      sandboxProvider: 'custom',
    });

    const own = `/api/tasks/3/status?project=${encodeURIComponent(TASK.projectPath)}`;
    expect((await request('PATCH', own, wrapped.token, { status: 'in_review' })).status).toBe(403);
    expect((await request('GET', '/api/hooks', wrapped.token)).status).toBe(403);

    expect((await request('POST', '/api/sandbox/release', host, { token: wrapped.token })).status).toBe(200);
    expect(fs.existsSync(credentialFile)).toBe(false);
    expect((await request('GET', '/api/tasks/current', wrapped.token)).status).toBe(401);
    expect(pushed).toHaveBeenLastCalledWith('terminal-sandbox', {
      ptyId: 'pty-1',
      sandboxProvider: undefined,
    });
  });
});
