import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync } from 'node:child_process';
import { Command } from 'commander';

import { registerTaskCommands } from '../../cli/commands/task';
import { registerTrashCommands } from '../../cli/commands/trash';
import { requireProject } from '../../cli/detect';
import { startHookServer, stopHookServer } from '../../hookServer';
import { getApiPort } from '../../apiPort';
import { issueToken, revokeAllTokens } from '../../apiAuth';
import { createTask, getTaskByNumber, setGlobalSetting, _resetCacheForTesting } from '../../db';
import { sandboxCliAccessSettingKey } from '../../sandbox/types';
import { setTrashItem } from '../../platform';
import type { ActiveSession } from '../../types';

const { sessions } = vi.hoisted(() => ({ sessions: [] as ActiveSession[] }));

// Live PTYs need a spawned shell; these records stand in for the ones open.
vi.mock('../../ptyManager', () => {
  const find = (ptyId: string) => sessions.find((s) => s.ptyId === ptyId);
  return {
    getActiveSessions: () => sessions,
    isPtyActive: (ptyId: string) => !!find(ptyId),
    callerTerminal: (ptyId: string) => ptyId,
    getPtySpawnContext: (ptyId: string) => {
      const s = find(ptyId);
      return s
        ? {
            projectPath: s.projectPath,
            taskId: s.taskId,
            worktreePath: s.worktreePath,
            sandbox: s.sandbox,
          }
        : null;
    },
    getPtyTaskContext: (ptyId: string) => {
      const s = find(ptyId);
      return s?.taskId != null ? { projectPath: s.projectPath, taskId: s.taskId } : null;
    },
  };
});

let tmpDir: string;
let repoDir: string;
let worktree: string;
let trashDir: string;

async function ouijit(...args: string[]): Promise<unknown> {
  const chunks: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((data) => {
    chunks.push(String(data));
    return true;
  });
  const program = new Command();
  program.exitOverride().option('--project <path>');
  const project = () => requireProject(program.opts<{ project?: string }>().project);
  registerTaskCommands(program, project);
  registerTrashCommands(program, project);
  try {
    await program.parseAsync(args, { from: 'user' });
  } finally {
    spy.mockRestore();
  }
  return JSON.parse(chunks.join(''));
}

function as(ptyId: string, scope: 'host' | 'sandbox'): void {
  vi.stubEnv('OUIJIT_API_TOKEN', issueToken(ptyId, scope));
  vi.stubEnv('OUIJIT_SESSION_ID', ptyId);
}

beforeEach(async () => {
  _resetCacheForTesting();
  revokeAllTokens();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-cli-surface-'));
  repoDir = path.join(tmpDir, 'project');
  worktree = path.join(tmpDir, 'T-1');
  trashDir = path.join(tmpDir, 'trash');
  await fs.mkdir(repoDir);
  await fs.mkdir(trashDir);
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repoDir });
  execSync(`git worktree add -q -b T-1 "${worktree}"`, { cwd: repoDir });
  await createTask(repoDir, 1, 'Fix auth', { branch: 'T-1', worktreePath: worktree });
  await fs.writeFile(path.join(worktree, 'auth.ts'), 'export function login() {\n  return token;\n}\n');

  sessions.splice(0, sessions.length, {
    ptyId: 'pty-agent',
    projectPath: repoDir,
    command: 'zsh',
    label: 'Fix auth',
    taskId: 1,
    worktreePath: worktree,
    sandbox: { provider: 'nono', settings: repoDir },
  });
  sessions.push({ ptyId: 'pty-shell', projectPath: repoDir, command: 'zsh', label: 'Shell' });

  await startHookServer();
  vi.stubEnv('OUIJIT_API_URL', `http://127.0.0.1:${getApiPort()}`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  setTrashItem(async (p) => {
    await fs.rm(p, { recursive: true, force: true });
  });
  await stopHookServer();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('what an agent can see and do from the CLI', () => {
  test('trashing a task keeps its branch and says how to restore it; only a host deletes one for good', async () => {
    let trashed = 0;
    setTrashItem((p) => fs.rename(p, path.join(trashDir, `${path.basename(p)}-${++trashed}`)));
    execSync('git -c user.email=t@t -c user.name=t commit -q --allow-empty -m wip', { cwd: worktree });

    await setGlobalSetting(sandboxCliAccessSettingKey(repoDir), 'all');
    as('pty-agent', 'sandbox');
    await expect(ouijit('task', 'trash', '1', '--permanent')).rejects.toThrow(/not allowed from a sandbox/);
    expect(await getTaskByNumber(repoDir, 1)).not.toBeNull();

    as('pty-shell', 'host');
    expect(await ouijit('task', 'trash', '1')).toEqual(
      expect.objectContaining({
        success: true,
        trashed: true,
        branch: 'T-1',
        branchKept: true,
        unmergedCommits: 1,
        uncommittedFiles: 1,
        restore: 'ouijit task restore 1',
      }),
    );
    expect(await getTaskByNumber(repoDir, 1)).toBeNull();
    expect(await fs.readFile(path.join(trashDir, 'T-1-1', 'auth.ts'), 'utf8')).toContain('login');
    expect(execSync('git branch --list T-1', { cwd: repoDir, encoding: 'utf8' })).toContain('T-1');
    expect(await ouijit('trash', 'list')).toEqual(
      expect.objectContaining({ tasks: [expect.objectContaining({ taskNumber: 1, name: 'Fix auth', branch: 'T-1' })] }),
    );

    expect(await ouijit('task', 'restore', '1')).toEqual(expect.objectContaining({ success: true }));
    expect(await getTaskByNumber(repoDir, 1)).not.toBeNull();

    expect(await ouijit('task', 'trash', '1', '--permanent')).toEqual(
      expect.objectContaining({ success: true, deleted: true, branch: 'T-1', branchDeleted: true }),
    );
    expect(execSync('git branch --list T-1', { cwd: repoDir, encoding: 'utf8' })).toBe('');
    expect(await ouijit('trash', 'list')).toEqual(expect.objectContaining({ tasks: [] }));
  });
});
