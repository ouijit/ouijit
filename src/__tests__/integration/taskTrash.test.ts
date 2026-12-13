import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { execSync } from 'node:child_process';
import {
  createTask,
  getChatRepo,
  getProjectTasks,
  getTaskByNumber,
  setTaskDescription,
  _resetCacheForTesting,
} from '../../db';
import { setWorktreesRoot } from '../../paths';
import { setTrashItem } from '../../platform';
import { saveAttachment } from '../../attachments';
import { purgeTask, restoreTask, taskTrashRisk, trashTask } from '../../taskTrash';
import { listTrash, purgeTrash } from '../../trash';
import { foldsInDiff, setDiffFolded, setFileViewed, viewedFiles } from '../../diffFoldService';

const DAY = 24 * 60 * 60 * 1000;

let tmpDir: string;
let repoDir: string;
let trashDir: string;

function git(args: string, cwd = repoDir): string {
  return execSync(`git ${args}`, { cwd, encoding: 'utf8' }).trim();
}

/** A started task on its own branch, with `commits` commits not on main. */
async function startedTask(taskNumber: number, branch: string, commits: number): Promise<string> {
  const worktree = path.join(tmpDir, 'worktrees', 'project', `T-${taskNumber}`);
  git(`worktree add -q -b ${branch} "${worktree}"`);
  for (let i = 0; i < commits; i++) {
    fs.writeFileSync(path.join(worktree, `${branch}-${i}.txt`), `${i}\n`);
    git(`add -A`, worktree);
    git(`commit -q -m "${branch} ${i}"`, worktree);
  }
  await createTask(repoDir, taskNumber, `Task ${taskNumber}`, { branch, worktreePath: worktree, mergeTarget: 'main' });
  return worktree;
}

function chatWithMessages(id: string, taskNumber: number, messages: string[]): void {
  const now = new Date().toISOString();
  getChatRepo().save(
    {
      id,
      project_path: repoDir,
      task_id: taskNumber,
      cwd: repoDir,
      worktree_path: null,
      agent: 'claude',
      agent_session_id: null,
      sandbox: null,
      role: 'card',
      info: JSON.stringify({ label: 'chat' }),
      seq: messages.length,
      created_at: now,
      updated_at: now,
    },
    messages.map((text, i) => ({
      nodeId: `n${i}`,
      position: i,
      body: JSON.stringify({ id: `n${i}`, kind: 'user_message', text, createdAt: i }),
    })),
    [],
  );
}

beforeEach(async () => {
  _resetCacheForTesting();
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ouijit-trash-'));
  repoDir = path.join(tmpDir, 'project');
  trashDir = path.join(tmpDir, 'system-trash');
  await fsp.mkdir(repoDir);
  await fsp.mkdir(trashDir);
  setWorktreesRoot(path.join(tmpDir, 'worktrees'));
  setTrashItem((p) => fsp.rename(p, path.join(trashDir, `${path.basename(p)}-${Date.now()}`)));
  git('init -q -b main');
  git('config user.email t@t');
  git('config user.name t');
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n');
  fs.writeFileSync(path.join(repoDir, 'old.txt'), 'old\n');
  git('add -A');
  git('commit -q -m init');
});

afterEach(async () => {
  setTrashItem(async (p) => fsp.rm(p, { recursive: true, force: true }));
  await fsp.rm(tmpDir, { recursive: true, force: true });
});

describe('a trashed task', () => {
  test('keeps its branch, description, chats, uncommitted changes and diff folds, and comes back whole', async () => {
    const worktree = await startedTask(1, 'feature', 3);
    const tip = git('rev-parse feature');
    const attachment = (await saveAttachment(new Uint8Array([1, 2, 3]), 'png')).path!;
    const description = `${'Plan. '.repeat(60)}![](${attachment})`;
    await setTaskDescription(repoDir, 1, description);
    chatWithMessages('pty-chat-1', 1, ['Start on the parser', 'Now the tests']);
    fs.writeFileSync(path.join(worktree, 'README.md'), 'hello, edited\n');
    fs.writeFileSync(path.join(worktree, 'new.txt'), 'untracked\n');
    fs.rmSync(path.join(worktree, 'old.txt'));
    git('add README.md', worktree);
    await setFileViewed(worktree, 'README.md', true);
    await setDiffFolded(worktree, 'docs', true);

    expect(await taskTrashRisk(repoDir, 1)).toEqual({
      branch: 'feature',
      base: 'main',
      unmergedCommits: 3,
      uncommittedFiles: 3,
      descriptionLength: description.length,
    });

    const trashed = await trashTask(repoDir, 1);
    expect(trashed).toMatchObject({
      success: true,
      trashed: true,
      branch: 'feature',
      branchKept: true,
      unmergedCommits: 3,
      uncommittedFiles: 3,
      worktreeTrashed: worktree,
      restore: 'ouijit task restore 1',
    });
    expect(await getTaskByNumber(repoDir, 1)).toBeNull();
    expect(await getProjectTasks(repoDir)).toEqual([]);
    expect(getChatRepo().listForTask(repoDir, 1)).toEqual([]);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git('rev-parse feature')).toBe(tip);
    expect(fs.existsSync(attachment)).toBe(true);
    expect(listTrash().tasks).toEqual([
      expect.objectContaining({ projectPath: repoDir, taskNumber: 1, name: 'Task 1', branch: 'feature' }),
    ]);

    const restored = await restoreTask(repoDir, 1);
    expect(restored).toMatchObject({ success: true, worktreePath: worktree });
    expect(restored.changesAt).toBeUndefined();
    const task = await getTaskByNumber(repoDir, 1);
    expect(task).toMatchObject({ prompt: description, branch: 'feature', worktreePath: worktree });
    expect(getChatRepo().nodes(getChatRepo().listForTask(repoDir, 1)[0].id)).toHaveLength(2);
    expect(git('rev-parse HEAD', worktree)).toBe(tip);
    expect(fs.readFileSync(path.join(worktree, 'README.md'), 'utf8')).toBe('hello, edited\n');
    expect(fs.readFileSync(path.join(worktree, 'new.txt'), 'utf8')).toBe('untracked\n');
    expect(fs.existsSync(path.join(worktree, 'old.txt'))).toBe(false);
    expect(await viewedFiles(worktree)).toEqual(['README.md']);
    expect(await foldsInDiff(worktree)).toEqual(['docs']);
    const status = execSync('git status --porcelain', { cwd: worktree, encoding: 'utf8' });
    expect(status.split('\n').filter(Boolean).sort()).toEqual([' D old.txt', ' M README.md', '?? new.txt']);
    expect(git('for-each-ref refs/ouijit/trash')).toBe('');
    expect(listTrash().tasks).toEqual([]);
  });

  test('is deleted for good once its time is up, its unmerged branch left in place', async () => {
    await startedTask(1, 'unmerged', 2);
    await startedTask(2, 'merged', 0);
    await createTask(repoDir, 3, 'Never started');
    const attachment = (await saveAttachment(new Uint8Array([4, 5, 6]), 'png')).path!;
    await setTaskDescription(repoDir, 3, `![](${attachment})`);
    chatWithMessages('pty-chat-2', 2, ['hello']);
    for (const n of [1, 2, 3]) expect((await trashTask(repoDir, n)).success).toBe(true);

    await purgeTrash({ all: false, now: Date.now() + 29 * DAY });
    expect(listTrash().tasks).toHaveLength(3);

    await purgeTrash({ all: false, now: Date.now() + 31 * DAY });
    expect(listTrash().tasks).toEqual([]);
    expect(git('branch --list unmerged')).toContain('unmerged');
    expect(git('branch --list merged')).toBe('');
    expect(git('for-each-ref refs/ouijit/trash')).toBe('');
    expect(getChatRepo().get('pty-chat-2')).toBeUndefined();
    expect(fs.existsSync(attachment)).toBe(false);
    expect(await restoreTask(repoDir, 1)).toMatchObject({ success: false });
  });

  test('deleted for good by hand takes its branch, unmerged commits, diff folds and all', async () => {
    const worktree = await startedTask(1, 'doomed', 2);
    await setFileViewed(worktree, 'doomed-0.txt', true);
    await setDiffFolded(worktree, 'docs', true);
    await trashTask(repoDir, 1);
    expect(await purgeTask(repoDir, 1, { deleteBranch: true })).toEqual({ success: true });
    expect(git('branch --list doomed')).toBe('');
    // The path is handed out again the next time a task numbered 1 starts.
    expect(await viewedFiles(worktree)).toEqual([]);
    expect(await foldsInDiff(worktree)).toEqual([]);
    expect(listTrash().tasks).toEqual([]);
  });

  test('restored after its branch was deleted by hand gets the branch back from what the trash held', async () => {
    const worktree = await startedTask(1, 'deleted-later', 2);
    const tip = git('rev-parse deleted-later');
    fs.writeFileSync(path.join(worktree, 'wip.txt'), 'wip\n');
    await trashTask(repoDir, 1);
    git('branch -D deleted-later');

    expect(await restoreTask(repoDir, 1)).toMatchObject({ success: true, worktreePath: worktree });
    expect(git('rev-parse deleted-later')).toBe(tip);
    expect(fs.readFileSync(path.join(worktree, 'wip.txt'), 'utf8')).toBe('wip\n');
  });
});
