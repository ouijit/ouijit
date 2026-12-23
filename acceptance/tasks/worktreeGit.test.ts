import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until, type Ouid } from '../harness/ouid';

interface Started {
  task: { taskNumber: number; branch: string };
  worktreePath: string;
}

interface ChangedFile {
  path: string;
  status: string;
  oldPath?: string;
  additions: number;
  deletions: number;
}

interface FileDiff {
  path: string;
  hunks: Array<{
    header: string;
    lines: Array<{ type: string; content: string; oldLineNo?: number; newLineNo?: number }>;
  }>;
  binary?: boolean;
}

interface Result {
  success: boolean;
  error?: string;
  mergedBranch?: string;
  conflictFiles?: string[];
}

/** A world whose HOME names a git author, as a user's own does, so ouid's squash commits have one. */
async function gitWorld(): Promise<{ ouid: Ouid; project: string; git: (dir: string, ...args: string[]) => string }> {
  const ouid = await startOuid();
  fs.writeFileSync(path.join(ouid.world.home, '.gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n');
  const project = await addProject(ouid);
  const git = (dir: string, ...args: string[]) => {
    const result = spawnSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, HOME: ouid.world.home },
    });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  return { ouid, project, git };
}

const startTask = (ouid: Ouid, project: string, name: string) =>
  ouid.run<Started>(['task', 'create-and-start', name, '--skip-hook', '--project', project]);

const added = (diff: FileDiff | null) =>
  diff?.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.type === 'addition').map((line) => line.content));

describe("a task's worktree as the window reads it", () => {
  test('its edits show in the status, the file diffs and the branch diff, against whichever base the reader picks', async () => {
    const { ouid, project, git } = await gitWorld();
    const remote = path.join(ouid.world.root, 'remote.git');
    git(ouid.world.root, 'clone', '-q', '--bare', project, remote);
    git(project, 'remote', 'add', 'origin', remote);
    git(project, 'fetch', '-q', 'origin');
    git(project, 'branch', '-q', '--set-upstream-to=origin/main', 'main');

    const started = await startTask(ouid, project, 'Read the diff');
    const { worktreePath: worktree } = started;
    const branch = started.task.branch;
    fs.writeFileSync(path.join(worktree, 'committed.ts'), 'export const a = 1;\n');
    git(worktree, 'add', 'committed.ts');
    git(worktree, 'commit', '-q', '-m', 'Add committed.ts');
    fs.appendFileSync(path.join(worktree, 'README.md'), 'more words\n');
    fs.writeFileSync(path.join(worktree, 'new.ts'), 'one\ntwo');

    const defaults = { projectPath: project, mergeTarget: 'main' };
    const status = await ouid.call<Record<string, unknown>>('get-git-file-status', worktree, undefined, defaults);
    expect(status).toEqual({
      branch,
      mainBranch: 'main',
      base: 'main',
      defaultBase: 'main',
      commitsAheadOfMain: 1,
      changedFiles: [
        { path: 'README.md', status: 'M', additions: 1, deletions: 0 },
        { path: 'committed.ts', status: 'A', additions: 1, deletions: 0 },
      ],
      untrackedFiles: [{ path: 'new.ts', status: '?', additions: 2, deletions: 0 }],
    });
    const uncommitted = await ouid.call<{ base: string; changedFiles: ChangedFile[]; commitsAheadOfMain: number }>(
      'get-git-file-status',
      worktree,
      'HEAD',
      defaults,
    );
    expect(uncommitted).toMatchObject({ base: 'HEAD', commitsAheadOfMain: 0 });
    expect(uncommitted.changedFiles.map((file) => file.path)).toEqual(['README.md']);
    expect(await ouid.call('get-git-file-status', path.join(ouid.world.root, 'projects'))).toBeNull();

    const other = path.join(ouid.world.root, 'other');
    git(ouid.world.root, 'init', '-q', '-b', 'main', other);
    git(other, 'commit', '-q', '--allow-empty', '-m', 'other');
    const commondir = path.join(project, '.git', 'worktrees', path.basename(worktree), 'commondir');
    const recordedCommondir = fs.readFileSync(commondir, 'utf8');
    fs.writeFileSync(commondir, `${path.join(other, '.git')}\n`);
    expect(await ouid.call('get-git-file-status', worktree, undefined, defaults)).toEqual(status);
    fs.writeFileSync(commondir, recordedCommondir);

    const committed = await ouid.call<FileDiff>('worktree:get-file-diff', worktree, 'main', 'committed.ts');
    expect(committed).toMatchObject({ path: 'committed.ts', binary: false });
    expect(committed.hunks[0].lines).toEqual([{ type: 'addition', content: 'export const a = 1;', newLineNo: 1 }]);
    const readme = await ouid.call<FileDiff>('worktree:get-file-diff', worktree, 'main', 'README.md', undefined, 0);
    expect(readme.hunks).toEqual([
      { header: '@@ -1,0 +2 @@', lines: [{ type: 'addition', content: 'more words', newLineNo: 2 }] },
    ]);
    expect(await ouid.call('worktree:get-file-diff', worktree, 'main', 'missing.ts')).toBeNull();

    expect(added(await ouid.call<FileDiff>('get-file-diff', worktree, 'new.ts', undefined, true))).toEqual([
      'one',
      'two',
    ]);
    const againstHead = await ouid.call<FileDiff>('get-file-diff', worktree, 'README.md', 3, false);
    expect(againstHead.hunks[0].lines).toEqual([
      { type: 'context', content: '# project', oldLineNo: 1, newLineNo: 1 },
      { type: 'addition', content: 'more words', newLineNo: 2 },
    ]);
    expect(await ouid.call('get-file-diff', worktree, 'committed.ts', undefined, false)).toBeNull();

    expect(await ouid.call('worktree:get-diff', project, branch)).toEqual({
      filesChanged: 1,
      insertions: 1,
      deletions: 0,
      files: [{ path: 'committed.ts', status: 'A', additions: 1, deletions: 0 }],
    });
    expect(await ouid.call('worktree:get-diff', project, branch, branch)).toEqual({
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      files: [],
    });

    expect(await ouid.call('get-git-status', worktree)).toEqual({ branch, isDirty: true });
    expect(await ouid.call('get-git-status', project)).toEqual({ branch: 'main', isDirty: false });
    expect(await ouid.call('get-git-status', path.join(ouid.world.root, 'projects'))).toBeNull();
    expect(await ouid.call('worktree:get-main-branch', project)).toBe('main');
    expect(await ouid.call('worktree:list-branches', project)).toEqual(
      expect.arrayContaining([
        { name: 'main', isMain: true },
        { name: branch, isMain: false },
      ]),
    );

    const elsewhere = path.join(ouid.world.root, 'elsewhere');
    git(ouid.world.root, 'clone', '-q', remote, elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'upstream.ts'), 'landed\n');
    git(elsewhere, 'add', '.');
    git(elsewhere, 'commit', '-q', '-m', 'Land upstream');
    git(elsewhere, 'push', '-q', 'origin', 'main');
    const fetchedBefore = Date.now();
    expect(await ouid.call('git-fetch-diff-base', project, 'origin/main')).toEqual({ success: true });
    expect(git(project, 'rev-parse', 'origin/main')).toBe(git(elsewhere, 'rev-parse', 'HEAD'));
    expect(await ouid.call<Result>('git-fetch-diff-base', project, 'main')).toEqual({
      success: false,
      error: 'main is not a remote-tracking branch',
    });
    expect((await ouid.call<Result>('git-fetch-diff-base', project, 'nowhere/main')).success).toBe(false);

    const bases = await ouid.call<{ refs: unknown[]; upstream: string; defaultRemote: string; lastFetch: number }>(
      'git-diff-bases',
      project,
    );
    expect(bases).toMatchObject({ upstream: 'origin/main', defaultRemote: 'origin' });
    expect(bases.lastFetch).toBeGreaterThan(fetchedBefore - 2000);
    expect(bases.refs).toEqual([
      { ref: 'main', branch: 'main', remote: null },
      { ref: 'origin/main', branch: 'main', remote: 'origin' },
      { ref: branch, branch, remote: null },
    ]);

    fs.appendFileSync(path.join(project, 'README.md'), 'local edit\n');
    const dropdown = await ouid.call<{
      current: unknown;
      recentBranches: Array<{ name: string; commitsAhead: number; lastCommitAge: string }>;
      mainBranch: string;
    }>('get-git-dropdown-info', project);
    expect(dropdown).toEqual({
      current: { branch: 'main', ahead: 0, behind: 1, uncommitted: { filesChanged: 1, insertions: 1, deletions: 0 } },
      recentBranches: [{ name: branch, commitsAhead: 1, lastCommitAge: 'now' }],
      mainBranch: 'main',
    });
    expect(await ouid.call('get-git-dropdown-info', path.join(ouid.world.root, 'projects'))).toBeNull();
  });

  test('branches are made, checked out and merged into main, and a task ships as one squash commit once its work is committed', async () => {
    const { ouid, project, git } = await gitWorld();

    expect(await ouid.call('git-create-branch', project, 'feature')).toEqual({ success: true });
    expect(await ouid.call('git-create-branch', project, 'feature')).toEqual({
      success: false,
      error: "Branch 'feature' already exists",
    });
    expect(await ouid.call('git-create-branch', project, 'bad..name')).toEqual({
      success: false,
      error: 'Invalid branch name',
    });
    fs.writeFileSync(path.join(project, 'feature.ts'), 'feature\n');
    git(project, 'add', '.');
    git(project, 'commit', '-q', '-m', 'Feature');
    expect(await ouid.call('git-checkout', project, 'nope')).toEqual({
      success: false,
      error: "Branch 'nope' not found",
    });
    expect(await ouid.call('git-checkout', project, 'main')).toEqual({ success: true });
    expect(fs.existsSync(path.join(project, 'feature.ts'))).toBe(false);
    expect(await ouid.call('git-merge-into-main', project)).toEqual({
      success: false,
      error: 'Already on main branch',
    });
    expect(await ouid.call('git-checkout', project, 'feature')).toEqual({ success: true });
    fs.writeFileSync(path.join(project, 'scratch.txt'), 'scratch\n');
    expect(await ouid.call('git-merge-into-main', project)).toEqual({
      success: false,
      error: 'Uncommitted changes. Commit or stash first.',
    });
    fs.rmSync(path.join(project, 'scratch.txt'));
    expect(await ouid.call('git-merge-into-main', project)).toEqual({ success: true, mergedBranch: 'feature' });
    expect(git(project, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(fs.existsSync(path.join(project, 'feature.ts'))).toBe(true);

    const shipped = await startTask(ouid, project, 'Ship me');
    fs.writeFileSync(path.join(shipped.worktreePath, 'shipped.ts'), 'one\n');
    expect(await ouid.call('worktree:ship', project, shipped.task.branch, 'Ship it')).toEqual({
      success: false,
      error: 'Uncommitted changes in worktree. Commit or stash first.',
    });
    git(shipped.worktreePath, 'add', '.');
    git(shipped.worktreePath, 'commit', '-q', '-m', 'first');
    fs.appendFileSync(path.join(shipped.worktreePath, 'shipped.ts'), 'two\n');
    git(shipped.worktreePath, 'commit', '-q', '-am', 'second');
    const mainBefore = git(project, 'rev-parse', 'main');
    expect(await ouid.call('worktree:ship', project, shipped.task.branch, 'Ship it')).toEqual({
      success: true,
      mergedBranch: shipped.task.branch,
    });
    expect(git(project, 'log', '--format=%s', `${mainBefore}..main`)).toBe('Ship it');
    expect(fs.readFileSync(path.join(project, 'shipped.ts'), 'utf8')).toBe('one\ntwo\n');

    const merged = await startTask(ouid, project, 'Merge me');
    fs.writeFileSync(path.join(merged.worktreePath, 'merged.ts'), 'merged\n');
    git(merged.worktreePath, 'add', '.');
    git(merged.worktreePath, 'commit', '-q', '-m', 'merged');
    expect(await ouid.call('worktree:merge', project, merged.task.branch)).toEqual({
      success: true,
      mergedBranch: merged.task.branch,
    });
    expect(git(project, 'log', '-1', '--format=%s', 'main')).toBe(merged.task.branch.replace(/-/g, ' '));

    const conflicting = await startTask(ouid, project, 'Conflict');
    fs.writeFileSync(path.join(conflicting.worktreePath, 'merged.ts'), 'theirs\n');
    git(conflicting.worktreePath, 'commit', '-q', '-am', 'theirs');
    fs.writeFileSync(path.join(project, 'merged.ts'), 'ours\n');
    git(project, 'commit', '-q', '-am', 'ours');
    expect(await ouid.call('worktree:ship', project, conflicting.task.branch)).toEqual({
      success: false,
      error: 'Merge conflicts. Resolve manually.',
      conflictFiles: ['merged.ts'],
    });
    expect(git(project, 'status', '--porcelain')).toBe('');
    expect(fs.readFileSync(path.join(project, 'merged.ts'), 'utf8')).toBe('ours\n');
  });

  test('a merge refuses when main moved since the task started other than by git on this computer', async () => {
    const { ouid, project, git } = await gitWorld();
    const recorded = git(project, 'rev-parse', 'main');
    const task = await startTask(ouid, project, 'Guarded');
    fs.writeFileSync(path.join(task.worktreePath, 'guarded.ts'), 'guarded\n');
    git(task.worktreePath, 'add', '.');
    git(task.worktreePath, 'commit', '-q', '-m', 'guarded');

    const planted = git(project, 'commit-tree', '-m', 'planted', '-p', 'main', 'main^{tree}');
    fs.writeFileSync(path.join(project, '.git', 'refs', 'heads', 'main'), `${planted}\n`);
    expect(await ouid.call('worktree:merge', project, task.task.branch)).toEqual({
      success: false,
      error: 'main moved since this task started, and not by git on this computer. Check it before merging.',
    });

    git(project, 'update-ref', 'refs/heads/main', recorded);
    expect(await ouid.call('worktree:merge', project, task.task.branch)).toEqual({
      success: true,
      mergedBranch: task.task.branch,
    });
  });
});

describe('opening a file in the editor', () => {
  test('runs the project’s editor command on the file and its line, and says why when it cannot', async () => {
    const { ouid, project } = await gitWorld();
    expect(await ouid.call('open-file-in-editor', project, project, 'README.md', 1)).toEqual({
      success: false,
      reason: 'no-editor',
    });

    const editorDir = path.join(ouid.world.root, 'editor');
    fs.mkdirSync(editorDir);
    const opened = path.join(ouid.world.root, 'opened.txt');
    const editor = path.join(editorDir, 'code');
    fs.writeFileSync(editor, `#!/bin/sh\nprintf '%s\\n' "$@" > '${opened}'\n`, { mode: 0o755 });
    await ouid.call('hooks:save', project, { type: 'editor', name: 'Editor', command: editor });

    expect(await ouid.call('open-file-in-editor', project, project, 'README.md', 7)).toEqual({ success: true });
    await until('the editor ran', () => fs.existsSync(opened) && fs.readFileSync(opened, 'utf8'));
    expect(fs.readFileSync(opened, 'utf8')).toBe(`-r\n-g\n${path.join(project, 'README.md')}:7:1\n`);

    fs.rmSync(opened);
    expect(await ouid.call('open-file-in-editor', project, project, 'README.md')).toEqual({ success: true });
    await until('the editor ran', () => fs.existsSync(opened) && fs.readFileSync(opened, 'utf8'));
    expect(fs.readFileSync(opened, 'utf8')).toBe(`${path.join(project, 'README.md')}\n`);

    expect(await ouid.call('open-file-in-editor', project, project, 'gone.md', 1)).toEqual({
      success: false,
      reason: 'missing-file',
    });

    await ouid.call('hooks:save', project, { type: 'editor', name: 'Editor', command: '/nowhere/zed --wait' });
    expect(await ouid.call('open-file-in-editor', project, project, 'README.md', 1)).toEqual({
      success: false,
      reason: 'launch-failed',
      editor: 'zed',
    });
  });
});
