import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ipcMain, type BrowserWindow } from 'electron';
import { registerProjectHandlers } from '../../ipc/handlers/project';
import { getActiveSessions, killPty, spawnPty } from '../../ptyManager';
import { chatHost } from '../../chat/host';
import { setDefaultProjectsDir } from '../../projectsFolder';
import { setWorktreesRoot } from '../../paths';
import { getShellIntegrationDir, installShellIntegration } from '../../shellIntegration';
import { getProjectList } from '../../projectList';
import { startTask } from '../../worktree';
import { _resetCacheForTesting, addProject, createTask, getChatRepo } from '../../db';
import { loadCassette, loadCassettes, replayingSpawn } from './chat/cassette';

const CASSETTE = 'home-chat-claude';
const window = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow;
const originalPath = process.env.PATH;
let tmpDir: string;
let projectsDir: string;
let home: string;

function ipc(channel: string, ...args: unknown[]): Promise<unknown> {
  const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel);
  if (!call) throw new Error(`No handler for ${channel}`);
  return Promise.resolve(call[1]({} as never, ...args));
}

const git = (args: string, cwd: string) => execSync(`git ${args}`, { cwd, encoding: 'utf8' }).trim();
const sessionsOf = (projectPath: string) => getActiveSessions().filter((s) => s.projectPath === projectPath);
const chatsOf = (projectPath: string) => chatHost.list().filter((info) => info.projectPath === projectPath);

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A terminal or script whose command says it has started by writing its pid. */
async function spawned(projectPath: string, name: string, runnerOf?: string): Promise<{ ptyId: string; pid: number }> {
  const pidFile = path.join(tmpDir, `${path.basename(projectPath)}-${name}.pid`);
  const result = await spawnPty(
    {
      cwd: projectPath,
      projectPath,
      label: name,
      env: { HOME: home, ZDOTDIR: home },
      command: `sh -c 'echo $$ > ${pidFile}; exec sleep 600'`,
      ...(runnerOf && { isRunner: true, parentPtyId: runnerOf }),
    },
    window,
  );
  if (!result.success) throw new Error(result.error);
  await vi.waitFor(() => expect(fs.readFileSync(pidFile, 'utf8')).toMatch(/\d+\n/), { timeout: 10_000 });
  return { ptyId: result.ptyId!, pid: Number(fs.readFileSync(pidFile, 'utf8')) };
}

/**
 * A project with a task under way that has unsaved work, a terminal, a script
 * beside it, a chat on the task, and a project chat already in the trash.
 */
async function busyProject(name: string) {
  const repo = path.join(projectsDir, name);
  fs.mkdirSync(repo);
  git('init -q -b main', repo);
  git('-c user.email=t@t -c user.name=t commit -q --allow-empty -m init', repo);
  await addProject(repo);
  await createTask(repo, 1, 'Fix auth', { status: 'in_progress' });
  const started = await startTask(repo, 1, 'fix-auth');
  if (!started.success) throw new Error(started.error);
  const worktree = started.worktreePath!;
  fs.writeFileSync(path.join(worktree, 'unsaved.txt'), 'not committed\n');

  const terminal = await spawned(repo, 'terminal');
  const script = await spawned(repo, 'script', terminal.ptyId);
  const chat = { agent: 'claude', projectPath: repo, cwd: repo } as const;
  await chatHost.start({ ...chat, id: `pty-${name}-task`, taskId: 1 });
  await chatHost.start({ ...chat, id: `pty-${name}-trashed`, taskId: null });
  await chatHost.trash(`pty-${name}-trashed`);
  const chatIds = [`pty-${name}-task`, `pty-${name}-trashed`];
  chatIds.forEach((id) => chatHost.flush(id));
  expect(chatIds.map((id) => !!getChatRepo().get(id))).toEqual([true, true]);
  return { repo, worktree, pids: [terminal.pid, script.pid], chatIds };
}

async function expectGone({ repo, worktree, pids, chatIds }: Awaited<ReturnType<typeof busyProject>>): Promise<void> {
  expect((await getProjectList()).map((p) => p.path)).not.toContain(repo);
  expect(sessionsOf(repo)).toEqual([]);
  expect(chatsOf(repo)).toEqual([]);
  await vi.waitFor(() => expect(pids.map(running)).toEqual([false, false]), { timeout: 10_000 });
  expect(chatIds.map((id) => getChatRepo().get(id))).toEqual([undefined, undefined]);
  expect(chatIds.flatMap((id) => getChatRepo().nodes(id))).toEqual([]);

  expect(fs.readFileSync(path.join(worktree, 'unsaved.txt'), 'utf8')).toBe('not committed\n');
  expect(git('status --porcelain', worktree)).toBe('?? unsaved.txt');
  expect(git('branch --list fix-auth', repo)).toContain('fix-auth');
}

beforeEach(async () => {
  _resetCacheForTesting();
  vi.mocked(ipcMain.handle).mockClear();
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-remove-project-')));
  projectsDir = path.join(tmpDir, 'projects');
  const bin = path.join(tmpDir, 'bin');
  home = path.join(tmpDir, 'home');
  for (const dir of [projectsDir, bin, home]) fs.mkdirSync(dir);
  // Without one, zsh opens its first-run setup instead of running the command.
  fs.writeFileSync(path.join(home, '.zshrc'), '');
  installShellIntegration(getShellIntegrationDir());
  setWorktreesRoot(path.join(tmpDir, 'worktrees'));
  await setDefaultProjectsDir(projectsDir);
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "${loadCassette(CASSETTE).version}"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${originalPath}`;
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(tmpDir, 'claude'));
  chatHost._setOptionsForTesting({ spawnProcess: replayingSpawn(loadCassettes(CASSETTE)) });
  registerProjectHandlers(window);
});

afterEach(async () => {
  for (const session of getActiveSessions()) killPty(session.ptyId);
  await chatHost.stopAll();
  vi.unstubAllEnvs();
  process.env.PATH = originalPath;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a project taken out of Ouijit', () => {
  test('ends its terminals, scripts and chats and deletes its transcripts, leaving its work on disk and other projects alone', async () => {
    const alpha = await busyProject('alpha');
    const beta = await busyProject('beta');

    expect(await ipc('remove-project', alpha.repo)).toEqual({ success: true });

    await expectGone(alpha);
    expect((await getProjectList()).map((p) => p.path)).toEqual([beta.repo]);
    expect(sessionsOf(beta.repo)).toHaveLength(2);
    expect(beta.pids.map(running)).toEqual([true, true]);
    expect(chatsOf(beta.repo).map((info) => info.id)).toEqual(['pty-beta-task']);
    expect(beta.chatIds.map((id) => !!getChatRepo().get(id))).toEqual([true, true]);

    // Added back, its task numbers start over; the old T-1's chat is not the new T-1's.
    await addProject(alpha.repo);
    expect(chatHost.cardChats(alpha.repo)).toEqual([]);
    expect(chatHost.latestForTask(alpha.repo, 1)).toBeNull();
  }, 40_000);

  test('goes the same way when a projects folder change forgets it', async () => {
    const alpha = await busyProject('alpha');
    const newFolder = path.join(tmpDir, 'elsewhere');

    expect(await ipc('projects:apply-folder-change', newFolder, 'forget')).toEqual({
      committed: true,
      moved: [],
      failed: [],
    });

    await expectGone(alpha);
  }, 40_000);
});
