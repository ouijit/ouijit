import { execFile, execFileSync, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { getTaskHoldingPath } from './db';
import { getUserDataPath } from './paths';

const execFileAsync = promisify(execFile);

/**
 * Settings no repository can override on a host git call. A sandboxed agent
 * writes the worktrees these calls run in, and each of these keys names a
 * program for git to run.
 */
export const HARDENED_GIT_CONFIG = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'protocol.ext.allow=never',
  '-c',
  'core.sshCommand=ssh',
];

/** A project's own `.git` directory, found from the path Ouijit stores for it; null when it has none. */
export function mainGitDirOf(projectPath: string): string | null {
  const dotGit = path.join(projectPath, '.git');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return dotGit;
  const cached = linkedGitDirs.get(projectPath);
  if (cached) return cached;
  const out = execFileSync('git', [...HARDENED_GIT_CONFIG, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: projectPath,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (out) linkedGitDirs.set(projectPath, out);
  return out || null;
}

const linkedGitDirs = new Map<string, string>();

const adminDirCache = new Map<string, string>();

/**
 * The directory under `<commonDir>/worktrees` that git made for this worktree.
 * Found by its `gitdir` back-pointer, because the worktree's own `.git` file is
 * the sandbox's to rewrite. A sandbox can rewrite its own entry's `gitdir` too,
 * so two entries claiming one worktree is refused rather than guessed at.
 */
export function worktreeAdminDir(commonDir: string, worktreePath: string): string {
  const root = path.join(commonDir, 'worktrees');
  const real = fs.realpathSync(worktreePath);
  const pointsHere = (id: string): boolean => {
    try {
      const entry = path.join(root, id);
      const target = path.resolve(entry, fs.readFileSync(path.join(entry, 'gitdir'), 'utf8').trim());
      return path.basename(target) === '.git' && fs.realpathSync(path.dirname(target)) === real;
    } catch {
      return false;
    }
  };

  const key = `${root}\0${real}`;
  const cached = adminDirCache.get(key);
  if (cached && pointsHere(path.basename(cached))) return cached;

  // git names the entry after the worktree's folder unless that name was taken.
  const named = path.basename(real);
  const matches = pointsHere(named) ? [named] : fs.readdirSync(root).filter(pointsHere);
  if (matches.length !== 1) {
    throw new Error(`${worktreePath} is not one of the worktrees git has recorded in ${root}`);
  }
  const dir = path.join(root, matches[0]);
  adminDirCache.set(key, dir);
  return dir;
}

interface GitLocation {
  args: string[];
  env?: Record<string, string>;
  /** Carries a HEAD the call moved back to the worktree's own entry. */
  settle?: () => void;
}

/**
 * A git dir Ouijit owns, standing in for a worktree's entry under
 * `.git/worktrees`. The sandbox writes that entry, and git takes its refs from
 * the entry's `commondir` file even when `GIT_COMMON_DIR` says otherwise, so a
 * rewritten `commondir` would show the reviewer another repository's branches.
 * The stand-in carries only what git reads there: `commondir`, fixed here, and
 * a copy of `HEAD`. The index stays the worktree's own, through `GIT_INDEX_FILE`.
 */
function makeStandInGitDir(commonDir: string, adminDir: string): string {
  const dir = path.join(getUserDataPath(), 'git-worktrees', createHash('sha1').update(adminDir).digest('hex'));
  fs.mkdirSync(dir, { recursive: true });
  writeIfChanged(path.join(dir, 'commondir'), `${commonDir}\n`);
  return dir;
}

function copyHead(adminDir: string, standInDir: string): string {
  const head = fs.readFileSync(path.join(adminDir, 'HEAD'), 'utf8');
  if (!/^(ref: refs\/heads\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\n?$/.test(head)) {
    throw new Error(`${adminDir}/HEAD is not a branch or a commit`);
  }
  writeIfChanged(path.join(standInDir, 'HEAD'), head);
  return head;
}

function writeIfChanged(file: string, contents: string): void {
  try {
    if (fs.readFileSync(file, 'utf8') === contents) return;
  } catch {
    // Not written yet.
  }
  fs.writeFileSync(file, contents);
}

/** Written beside and renamed over, so a symlink the sandbox left at `file` is replaced rather than followed. */
function replaceFile(file: string, contents: string): void {
  const temp = `${file}.ouijit-${process.pid}`;
  fs.writeFileSync(temp, contents, { flag: 'wx' });
  fs.renameSync(temp, file);
}

interface TaskRepository {
  worktreePath: string;
  commonDir: string;
  adminDir: string;
  standInDir: string;
}

const taskRepositories = new Map<string, TaskRepository>();

function findTaskRepository(dir: string): TaskRepository | null {
  const task = getTaskHoldingPath(dir);
  if (!task) return null;
  const commonDir = mainGitDirOf(task.projectPath);
  if (!commonDir) return null;
  const adminDir = worktreeAdminDir(commonDir, task.worktreePath);
  const standInDir = makeStandInGitDir(commonDir, adminDir);
  const repository = { worktreePath: task.worktreePath, commonDir, adminDir, standInDir };
  taskRepositories.set(dir, repository);
  return repository;
}

/**
 * The admin dir is checked again on every call, as `worktreeAdminDir` does:
 * the sandbox can rewrite the entry's `gitdir` at any time.
 */
function taskRepository(dir: string): TaskRepository | null {
  const cached = taskRepositories.get(dir);
  if (cached) {
    try {
      if (worktreeAdminDir(cached.commonDir, cached.worktreePath) === cached.adminDir) return cached;
    } catch {
      // Removed or re-pointed since; look it up afresh.
    }
    taskRepositories.delete(dir);
  }
  return findTaskRepository(dir);
}

/** Where git looks for a repository when run in `dir`: in a task's worktree, the git dirs Ouijit made for it. */
function locate(dir: string): GitLocation {
  const repository = taskRepository(path.resolve(dir));
  if (!repository) return { args: HARDENED_GIT_CONFIG };
  const { worktreePath, commonDir, adminDir, standInDir } = repository;
  const head = copyHead(adminDir, standInDir);
  return {
    args: [...HARDENED_GIT_CONFIG, `--git-dir=${standInDir}`, `--work-tree=${worktreePath}`],
    env: { GIT_COMMON_DIR: commonDir, GIT_INDEX_FILE: path.join(adminDir, 'index') },
    settle: () => {
      const moved = fs.readFileSync(path.join(standInDir, 'HEAD'), 'utf8');
      if (moved !== head) replaceFile(path.join(adminDir, 'HEAD'), moved);
    },
  };
}

function withLocation(dir: string, args: string[], options: ExecFileOptions) {
  const location = locate(dir);
  return {
    argv: [...location.args, ...args],
    options: {
      ...options,
      cwd: dir,
      ...(location.env && { env: { ...(options.env ?? process.env), ...location.env } }),
    },
    settle: location.settle ?? (() => {}),
  };
}

/** Runs git in `dir` on the host, against the repository Ouijit recorded for it. */
export async function execGit(
  args: string[],
  dir: string,
  options: Omit<ExecFileOptions, 'cwd'> = {},
): Promise<{ stdout: string; stderr: string }> {
  const { argv, options: opts, settle } = withLocation(dir, args, options);
  try {
    return await execFileAsync('git', argv, { ...opts, encoding: 'utf8' });
  } finally {
    settle();
  }
}

/** `execGit`, for a caller reading bytes. */
export async function execGitBuffer(
  args: string[],
  dir: string,
  options: Omit<ExecFileOptions, 'cwd'> = {},
): Promise<Buffer> {
  const { argv, options: opts, settle } = withLocation(dir, args, options);
  try {
    return (await execFileAsync('git', argv, { ...opts, encoding: 'buffer' })).stdout;
  } finally {
    settle();
  }
}

/** `execGit`, blocking. */
export function execGitSync(args: string[], dir: string, options: Omit<ExecFileOptions, 'cwd'> = {}): string {
  const { argv, options: opts, settle } = withLocation(dir, args, options);
  try {
    return execFileSync('git', argv, { stdio: ['pipe', 'pipe', 'pipe'], ...opts, encoding: 'utf8' });
  } finally {
    settle();
  }
}
