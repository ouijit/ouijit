import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid } from '../harness/ouid';
import { installFakeTrash } from '../harness/fakeTrash';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { openWindow } from '../harness/window';
import { chatsOf, textOf } from '../follows/chats';

interface TrashContents {
  tasks: Array<{ taskNumber: number }>;
  chats: Array<{ id: string }>;
  retentionDays: number;
}

interface Started {
  task: { taskNumber: number; branch: string };
  worktreePath: string;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

describe('the trash', () => {
  test('keeps a trashed task’s branch and uncommitted work, gives both back on restore, and deletes for good on request', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const cli = <T = Record<string, unknown>>(...args: string[]) => ouid.run<T>([...args, '--project', project]);

    const started = await cli<Started>('task', 'create-and-start', 'Fix auth', '--skip-hook');
    const { worktreePath } = started;
    const { branch } = started.task;
    git(worktreePath, 'commit', '-q', '--allow-empty', '-m', 'wip');
    fs.writeFileSync(path.join(worktreePath, 'auth.ts'), 'export function login() {}\n');
    await cli('task', 'create', 'Untouched');

    expect(await cli('task', 'trash', '1')).toEqual(
      expect.objectContaining({
        success: true,
        trashed: true,
        taskNumber: 1,
        branch,
        branchKept: true,
        unmergedCommits: 1,
        uncommittedFiles: 1,
        worktreeTrashed: worktreePath,
        restore: 'ouijit task restore 1',
      }),
    );
    expect(fs.existsSync(worktreePath)).toBe(false);
    expect(git(project, 'branch', '--list', branch)).toContain(branch);
    expect((await cli<Array<{ taskNumber: number }>>('task', 'list')).map((t) => t.taskNumber)).toEqual([2]);
    expect(await cli('task', 'get', '1').catch((error: Error) => error.message)).toMatch(/not found/);
    expect(await cli('trash', 'list')).toEqual({
      tasks: [expect.objectContaining({ projectPath: project, taskNumber: 1, name: 'Fix auth', branch })],
      chats: [],
      retentionDays: 30,
    });

    const restored = await cli<{ success: boolean; worktreePath: string; task: { taskNumber: number } }>(
      'task',
      'restore',
      '1',
    );
    expect(restored).toMatchObject({ success: true, task: { taskNumber: 1, branch } });
    expect(fs.readFileSync(path.join(restored.worktreePath, 'auth.ts'), 'utf8')).toContain('login');
    expect(git(restored.worktreePath, 'status', '--porcelain')).toContain('auth.ts');
    expect((await cli('trash', 'list')).tasks).toEqual([]);
    const missing = await ouid.cli(['task', 'restore', '1', '--project', project]);
    expect(missing.code).not.toBe(0);

    expect(await cli('task', 'trash', '1', '--permanent')).toEqual(
      expect.objectContaining({ success: true, deleted: true, taskNumber: 1, branch, branchDeleted: true }),
    );
    expect(git(project, 'branch', '--list', branch)).toBe('');
    expect((await cli('trash', 'list')).tasks).toEqual([]);
    expect((await cli<Array<{ taskNumber: number }>>('task', 'list')).map((t) => t.taskNumber)).toEqual([2]);
  });
});

describe('the Trash view', () => {
  test('lists trashed tasks and chats, and deletes one, or everything, for good: branches, worktrees and chats included', async () => {
    const world = createWorld();
    const trash = installFakeTrash(world);
    const ouid = await startOuid(world, { env: trash.env });
    const project = await addProject(ouid, 'app');
    openWindow(ouid);
    const agent = await fakeAcpAgent(ouid);
    const chats = chatsOf(ouid, agent, project);
    const cli = <T = Record<string, unknown>>(...args: string[]) => ouid.run<T>([...args, '--project', project]);
    const list = () => ouid.call<TrashContents>('trash:list');
    const stored = (id: string) => ouid.call<unknown>('chat:snapshot', id).catch(() => null);

    const first = await cli<Started>('task', 'create-and-start', 'Fix auth', '--skip-hook');
    git(first.worktreePath, 'commit', '-q', '--allow-empty', '-m', 'wip');
    const second = await cli<Started>('task', 'create-and-start', 'Docs', '--skip-hook');
    await chats.start('pty-task-chat', { taskId: 1, label: 'Fix auth', cwd: first.worktreePath });
    await chats.start('pty-project-chat', { label: 'App' });
    await ouid.call('chat:prompt', 'pty-project-chat', { text: 'Hello.' }, 'auto');
    await agent.waitForPrompt((p) => p.session === 'pty-project-chat' && textOf(p).includes('Hello.'));
    agent.release('pty-project-chat');
    await chats.idle('pty-project-chat');
    await chats.start('pty-other-chat', {});
    await ouid.call('settings:set-global', 'homeChat:agent', 'acp');
    await ouid.call('settings:set-global', 'homeChat:sandbox', 'none');
    const home = (await ouid.call<{ info: { id: string } }>('homeChat:new')).info.id;
    await chats.idle(home);
    const conversation = path.join(await ouid.call<string>('homeChat:dir'), 'conversations', home);

    expect(await list()).toEqual({ tasks: [], chats: [], retentionDays: 30 });
    await ouid.call('task:trash', project, 1);
    expect(fs.existsSync(first.worktreePath)).toBe(false);
    expect(trash.contents()).toEqual([path.basename(first.worktreePath)]);
    await ouid.call('chat:trash', 'pty-project-chat');
    await ouid.call('homeChat:delete', home);
    const listed = await list();
    expect(listed.tasks).toEqual([
      {
        projectPath: project,
        taskNumber: 1,
        name: 'Fix auth',
        branch: first.task.branch,
        trashedAt: expect.any(String),
      },
    ]);
    expect(listed.chats).toEqual(
      expect.arrayContaining([
        { id: 'pty-project-chat', title: 'App', projectPath: project, trashedAt: expect.any(String), messages: 1 },
        { id: home, title: 'New chat', trashedAt: expect.any(String), messages: 0 },
      ]),
    );
    expect(listed.chats).toHaveLength(2);
    expect(await stored('pty-task-chat')).not.toBeNull();
    expect(await stored('pty-project-chat')).not.toBeNull();

    expect(await ouid.call('trash:purge-task', project, 1)).toEqual({ success: true });
    expect(git(project, 'branch', '--list', first.task.branch)).toBe('');
    expect(git(project, 'for-each-ref', 'refs/ouijit/')).toBe('');
    expect(await stored('pty-task-chat')).toBeNull();
    expect(await ouid.call('task:get-by-number', project, 1)).toBeNull();
    expect((await ouid.call('task:restore', project, 1)) as { success: boolean }).toMatchObject({ success: false });
    expect(await ouid.call('trash:purge-task', project, 1)).toMatchObject({ success: false });

    await ouid.call('trash:purge-chat', 'pty-project-chat');
    expect(await stored('pty-project-chat')).toBeNull();
    expect((await list()).chats.map((chat) => chat.id)).toEqual([home]);
    await expect(ouid.call('chat:restore', 'pty-project-chat')).rejects.toThrow();

    await ouid.call('task:trash', project, 2);
    await ouid.call('chat:trash', 'pty-other-chat');
    expect((await list()).tasks.map((task) => task.taskNumber)).toEqual([2]);
    await ouid.call('trash:empty');
    expect(await list()).toEqual({ tasks: [], chats: [], retentionDays: 30 });
    expect(git(project, 'branch', '--list', second.task.branch)).toBe('');
    expect(fs.existsSync(second.worktreePath)).toBe(false);
    expect(fs.existsSync(conversation)).toBe(false);
    expect(trash.contents().sort()).toEqual(
      [path.basename(first.worktreePath), path.basename(second.worktreePath), home].sort(),
    );
    expect(await stored(home)).toBeNull();
    expect(await stored('pty-other-chat')).toBeNull();
    expect((await cli<Array<{ taskNumber: number }>>('task', 'list')).map((t) => t.taskNumber)).toEqual([]);
  });
});
