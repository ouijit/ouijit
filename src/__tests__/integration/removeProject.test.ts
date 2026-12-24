import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ipcMain, type BrowserWindow } from 'electron';
import { registerChatHandlers } from '../../ipc/handlers/chat';
import { registerPtyHandlers } from '../../ipc/handlers/pty';
import { registerProjectHandlers } from '../../ipc/handlers/project';
import { getActiveSessions, killPty, spawnPty } from '../../ptyManager';
import { chatHost } from '../../chat/host';
import { taskKey } from '../../chat/preferences';
import { setDefaultProjectsDir } from '../../projectsFolder';
import { setWorktreesRoot } from '../../paths';
import { getShellIntegrationDir, installShellIntegration } from '../../shellIntegration';
import { getProjectList } from '../../projectList';
import { startTask } from '../../worktree';
import { _resetCacheForTesting, addProject, createTask, getChatRepo, markTaskTrashed } from '../../db';
import { loadCassettes, replayingSpawn } from './chat/cassette';

const CASSETTE = 'home-chat-claude';
const window = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow;
let tmpDir: string;
let projectsDir: string;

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
      env: { ZDOTDIR: os.homedir() },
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
  fs.mkdirSync(projectsDir);
  setWorktreesRoot(path.join(tmpDir, 'worktrees'));
  await setDefaultProjectsDir(projectsDir);
  // Without one, zsh opens its first-run setup instead of running the command.
  fs.writeFileSync(path.join(os.homedir(), '.zshrc'), '');
  installShellIntegration(getShellIntegrationDir());
  chatHost._setOptionsForTesting({ spawnProcess: replayingSpawn(loadCassettes(CASSETTE)) });
  registerProjectHandlers(window);
  registerPtyHandlers(window);
  registerChatHandlers(window);
});

afterEach(async () => {
  for (const session of getActiveSessions()) killPty(session.ptyId);
  await chatHost.stopAll();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a project taken out of Ouijit', () => {
  test('ends all it runs and deletes its transcripts, removed or forgotten, leaving its work on disk and other projects alone', async () => {
    const alpha = await busyProject('alpha');
    const beta = await busyProject('beta');
    const [follower] = beta.chatIds;
    getChatRepo().follow(taskKey(alpha.repo, 1), follower);
    getChatRepo().follow(taskKey(beta.repo, 1), follower);
    chatHost.openedBy(taskKey(alpha.repo, 1), follower);

    expect(await ipc('remove-project', alpha.repo)).toEqual({ success: true });

    await expectGone(alpha);
    // T-1 was still starting: what its start opens next is refused.
    const opening = { cwd: alpha.worktree, projectPath: alpha.repo, taskId: 1 };
    await expect(ipc('pty:spawn', opening)).rejects.toThrow('Task 1 no longer exists');
    await expect(ipc('chat:start', { ...opening, agent: 'claude' })).rejects.toThrow('Task 1 no longer exists');
    expect((await getProjectList()).map((p) => p.path)).toEqual([beta.repo]);
    expect(sessionsOf(beta.repo)).toHaveLength(2);
    expect(beta.pids.map(running)).toEqual([true, true]);
    expect(chatsOf(beta.repo).map((info) => info.id)).toEqual(['pty-beta-task']);
    expect(beta.chatIds.map((id) => !!getChatRepo().get(id))).toEqual([true, true]);
    expect(getChatRepo().following(follower)).toEqual([taskKey(beta.repo, 1)]);

    // Added back, its task numbers start over; nothing of the old T-1 is the new T-1's.
    await addProject(alpha.repo);
    expect(chatHost.cardChats(alpha.repo)).toEqual([]);
    expect(chatHost.latestForTask(alpha.repo, 1)).toBeNull();
    expect(chatHost.openerOf('pty-new', alpha.repo, 1)).toBeNull();

    // A trashed task's chat card is still on screen, and forking it would open one more.
    markTaskTrashed(beta.repo, 1, null);
    await expect(ipc('chat:fork', follower)).rejects.toThrow('Task 1 no longer exists');

    const elsewhere = path.join(tmpDir, 'elsewhere');
    expect(await ipc('projects:apply-folder-change', elsewhere, 'forget')).toEqual({
      committed: true,
      moved: [],
      failed: [],
    });
    await expectGone(beta);
  }, 40_000);
});
