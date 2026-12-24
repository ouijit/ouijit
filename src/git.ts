import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { formatAge } from './utils/formatDate';
import { execGit, execGitBuffer, execGitSync } from './gitCommand';
import { getTaskProtectedRefs } from './db';
import { refsMovedOutsideGit } from './protectedRefs';
import type { ChangedFile, GitFileStatus } from './gitTypes';
export type { ChangedFile, GitFileStatus } from './gitTypes';

export interface GitStatus {
  branch: string;
  isDirty: boolean;
}

export interface UncommittedChanges {
  filesChanged: number;
  insertions: number;
  deletions: number;
}

export interface ExtendedGitStatus {
  branch: string;
  ahead: number;
  behind: number;
  uncommitted: UncommittedChanges | null;
}

export interface RecentBranch {
  name: string;
  commitsAhead: number;
  lastCommitAge: string; // "2d", "5h", "1w"
}

export interface GitDropdownInfo {
  current: ExtendedGitStatus;
  recentBranches: RecentBranch[];
  mainBranch: string;
}

export interface DiffLine {
  type: 'context' | 'addition' | 'deletion';
  content: string;
  oldLineNo?: number;
  newLineNo?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  hunks: DiffHunk[];
  /**
   * Git could not diff the file as text. There are no hunks in that case, so a
   * viewer needs this to tell "nothing to show" from "not text".
   */
  binary?: boolean;
}

/** One version of a binary file, read out of the object database. */
export interface BlobContent {
  byteSize: number;
  /** Base64 of the blob. Absent when the blob is past the caller's cap. */
  base64?: string;
}

/** Where a terminal's work merges, for working out what its diff compares against until the reader picks. */
export interface DiffDefaults {
  projectPath: string;
  mergeTarget?: string;
}

export interface BranchInfo {
  name: string;
  isMain: boolean;
}

export function listBranches(projectPath: string): BranchInfo[] {
  try {
    const mainBranch = getMainBranch(projectPath);

    // Get all local branches sorted by most recent commit
    const result = execGitSync(
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/'],
      projectPath,
    )
      .toString()
      .trim();

    if (!result) return [];

    return result
      .split('\n')
      .filter((name) => name.trim())
      .map((name) => ({
        name: name.trim(),
        isMain: name.trim() === mainBranch,
      }));
  } catch {
    return [];
  }
}

/** One ref a branch diff can be taken against. */
export interface DiffBaseRef {
  /** `main`, or `origin/main` for a remote-tracking one. */
  ref: string;
  /** The branch name, the same on either side of a remote. */
  branch: string;
  /** The remote carrying it, or null for a local branch. */
  remote: string | null;
}

/** The refs a branch diff can be taken against. */
export interface DiffBases {
  /** Sorted by branch name, so a branch sits beside the remotes carrying it. */
  refs: DiffBaseRef[];
  /** What the current branch tracks (`origin/feat-x`), when it tracks anything. */
  upstream: string | null;
  /** The remote to reach for when nothing says otherwise. */
  defaultRemote: string | null;
  /** When this repo last fetched, epoch ms, or null if it never has. */
  lastFetch: number | null;
}

export async function listDiffBases(projectPath: string): Promise<DiffBases> {
  const [local, remote, upstream, lastFetch] = await Promise.all([
    refNames(projectPath, 'refs/heads/', false),
    refNames(projectPath, 'refs/remotes/', true),
    upstreamOf(projectPath),
    lastFetchTime(projectPath),
  ]);

  // `origin/HEAD` is a symbolic ref for the remote's default branch; diffing
  // against it says nothing the branch it points at does not.
  const refs = [...local, ...remote.filter((r) => !r.ref.endsWith('/HEAD'))];
  refs.sort((a, b) => a.branch.localeCompare(b.branch) || a.ref.localeCompare(b.ref));

  // From the refs, not `git remote`: a remote never fetched from carries no
  // ref, so there is nothing to compare against.
  const remotes = new Set(remote.map((r) => r.remote).filter((name): name is string => name !== null));
  const upstreamRemote = upstream?.split('/')[0];

  return {
    refs,
    upstream,
    defaultRemote: upstreamRemote ?? (remotes.has('origin') ? 'origin' : (remotes.values().next().value ?? null)),
    lastFetch,
  };
}

async function refNames(projectPath: string, prefix: string, remote: boolean): Promise<DiffBaseRef[]> {
  try {
    // Not `:short`, which turns `refs/remotes/origin/HEAD` into a bare `origin`.
    const out = await gitAsync(['for-each-ref', '--format=%(refname:lstrip=2)', prefix], projectPath);
    return out
      .split('\n')
      .filter(Boolean)
      .map((ref) => ({
        ref,
        // A remote-tracking ref is `<remote>/<branch>`, so the first segment is
        // always the remote.
        branch: remote ? ref.slice(ref.indexOf('/') + 1) : ref,
        remote: remote ? ref.slice(0, ref.indexOf('/')) : null,
      }));
  } catch {
    return [];
  }
}

/** What the checked-out branch tracks. Exits non-zero when it tracks nothing. */
async function upstreamOf(projectPath: string): Promise<string | null> {
  try {
    return (await gitAsync(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], projectPath)) || null;
  } catch {
    return null;
  }
}

/**
 * When this repo last fetched, from `FETCH_HEAD`'s mtime — git rewrites that
 * file on every fetch and keeps no other record. Read through `--git-path`: a
 * worktree's `.git` is a file, and FETCH_HEAD lives in the common directory.
 */
async function lastFetchTime(projectPath: string): Promise<number | null> {
  try {
    const fetchHead = await gitAsync(['rev-parse', '--git-path', 'FETCH_HEAD'], projectPath);
    const stats = await fs.stat(path.resolve(projectPath, fetchHead));
    return stats.mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Updates one remote-tracking ref. The refspec is spelled out because `git
 * fetch origin main` writes FETCH_HEAD and only opportunistically moves the
 * tracking ref this is meant to move.
 */
export async function fetchDiffBase(
  projectPath: string,
  ref: string,
  timeoutMs?: number,
): Promise<{ success: boolean; error?: string }> {
  const slash = ref.indexOf('/');
  if (slash <= 0) return { success: false, error: `${ref} is not a remote-tracking branch` };
  const remote = ref.slice(0, slash);
  const branch = ref.slice(slash + 1);
  return fetchRefspec(projectPath, remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`, timeoutMs);
}

/** Null when the path isn't a git repo or the commands fail. */
export function getGitStatus(projectPath: string): GitStatus | null {
  try {
    // Get current branch name
    let branch: string;
    try {
      branch = execGitSync(['rev-parse', '--abbrev-ref', 'HEAD'], projectPath).toString().trim();
    } catch {
      // Not a git repo or no commits yet
      return null;
    }

    // Check if working directory is dirty
    let isDirty = false;
    try {
      const status = execGitSync(['status', '--porcelain'], projectPath).toString();
      isDirty = status.length > 0;
    } catch {
      // If status fails, assume clean
      isDirty = false;
    }

    return { branch, isDirty };
  } catch {
    return null;
  }
}

/**
 * Cached because `getGitFileStatus` asks on every status refresh — a 30s timer
 * per project plus 3s after each burst of terminal output — and each miss
 * spawns a child process. A main branch does not change during a session.
 */
const projectMainBranchCache = new Map<string, string>();

function parseMainBranchOutput(stdout: string): string {
  if (!stdout) return 'main';
  const branches = stdout
    .split('\n')
    .map((b) => b.replace(/^\*?\s+/, '').trim())
    .filter(Boolean);
  if (branches.includes('main')) return 'main';
  if (branches.includes('master')) return 'master';
  return 'main';
}

/**
 * Detects the main branch (main or master). Sync, for the legacy sync helpers
 * in this file; prefer `getMainBranchAsync`.
 */
export function getMainBranch(projectPath: string): string {
  const cached = projectMainBranchCache.get(projectPath);
  if (cached) return cached;

  try {
    const result = execGitSync(['branch', '--list', 'main', 'master'], projectPath).toString();
    const main = parseMainBranchOutput(result);
    projectMainBranchCache.set(projectPath, main);
    return main;
  } catch {
    return 'main';
  }
}

/**
 * In-flight promises, so a cold cache hit by the status refresh, an open
 * DiffPanel and a merge at once spawns one `git branch --list`, not three.
 */
const mainBranchInflight = new Map<string, Promise<string>>();

/** Async variant for hot paths, so a cache miss doesn't block the main process. */
export async function getMainBranchAsync(projectPath: string): Promise<string> {
  const cached = projectMainBranchCache.get(projectPath);
  if (cached) return cached;

  const pending = mainBranchInflight.get(projectPath);
  if (pending) return pending;

  const fetchPromise = (async () => {
    try {
      const { stdout } = await execGit(['branch', '--list', 'main', 'master'], projectPath);
      const main = parseMainBranchOutput(stdout);
      projectMainBranchCache.set(projectPath, main);
      return main;
    } catch {
      return 'main';
    }
  })();

  mainBranchInflight.set(projectPath, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    mainBranchInflight.delete(projectPath);
  }
}

/** Drop the cached main branch for a project (call after a rename or fresh clone). */
export function invalidateMainBranchCache(projectPath?: string): void {
  if (projectPath == null) {
    projectMainBranchCache.clear();
    mainBranchInflight.clear();
  } else {
    projectMainBranchCache.delete(projectPath);
    mainBranchInflight.delete(projectPath);
  }
}

/** Null when the repo has no such remote, or isn't a repo at all. */
export async function getRemoteUrl(projectPath: string, remote = 'origin'): Promise<string | null> {
  try {
    const { stdout } = await execGit(['remote', 'get-url', remote], projectPath);
    const url = stdout.trim();
    return url || null;
  } catch {
    return null;
  }
}

/**
 * Fetches a refspec. The GitHub integration pulls a PR head into a namespaced
 * local ref with it, so the diff is readable from the object database without a
 * checkout, a worktree, or an entry in the user's branch list.
 */
export async function fetchRefspec(
  projectPath: string,
  remote: string,
  refspec: string,
  timeoutMs?: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    await execGit(['fetch', '--no-tags', '--force', remote, refspec], projectPath, {
      maxBuffer: 10 * 1024 * 1024,
      ...(timeoutMs && { timeout: timeoutMs }),
    });
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Fetch failed' };
  }
}

/** Resolve a revision to a full SHA, or null when it isn't present locally. */
export async function resolveRef(projectPath: string, rev: string): Promise<string | null> {
  try {
    const { stdout } = await execGit(['rev-parse', '--verify', `${rev}^{commit}`], projectPath);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Pushes a branch and sets upstream. The task-to-PR path needs the branch on
 * the remote before `gh pr create` can reference it.
 */
export async function pushBranch(
  projectPath: string,
  branch: string,
  remote = 'origin',
  options?: { force?: boolean },
): Promise<{ success: boolean; error?: string }> {
  const args = ['push', '--set-upstream'];
  if (options?.force) args.push('--force-with-lease');
  args.push(remote, branch);
  try {
    await execGit(args, projectPath, { maxBuffer: 10 * 1024 * 1024 });
    return { success: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Push failed';
    if (/non-fast-forward|rejected/i.test(message)) {
      return { success: false, error: 'Remote has commits this branch does not. Pull or force-push.' };
    }
    if (/Permission denied|could not read Username|Authentication failed/i.test(message)) {
      return { success: false, error: 'Push was rejected: no write access to the remote.' };
    }
    return { success: false, error: message.split('\n').slice(0, 3).join(' ').trim() || 'Push failed' };
  }
}

/**
 * Three-dot diff between two revisions, in `getWorktreeDiff`'s shape but pinned
 * to SHAs. GitHub computes a PR's diff as `base...head`, so only the SHAs it
 * reports yield line numbers valid as review anchors.
 */
export async function getRangeDiffFiles(
  projectPath: string,
  baseRev: string,
  headRev: string,
): Promise<ChangedFile[] | null> {
  const range = `${baseRev}...${headRev}`;
  try {
    return await diffFiles([range], projectPath);
  } catch {
    return null;
  }
}

/**
 * Per-file diff for a revision range. Mirrors `getWorktreeFileDiff` on SHAs.
 *
 * A rename needs `oldPath`: git pairs the two sides only when both are in the
 * pathspec, and otherwise reports the file as freshly added.
 */
export async function getRangeFileDiff(
  projectPath: string,
  baseRev: string,
  headRev: string,
  filePath: string,
  contextLines?: number,
  oldPath?: string,
): Promise<FileDiff | null> {
  const args = ['diff'];
  if (contextLines != null) args.push(`-U${contextLines}`);
  args.push(`${baseRev}...${headRev}`, '--', filePath);
  if (oldPath && oldPath !== filePath) args.push(oldPath);
  try {
    const { stdout } = await execGit(args, projectPath, { maxBuffer: 20 * 1024 * 1024 });
    return toFileDiff(filePath, stdout);
  } catch {
    return null;
  }
}

function getAheadBehind(projectPath: string): { ahead: number; behind: number } {
  try {
    const result = execGitSync(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], projectPath)
      .toString()
      .trim();
    const [ahead, behind] = result.split('\t').map(Number);
    return { ahead: ahead || 0, behind: behind || 0 };
  } catch {
    // No upstream or error
    return { ahead: 0, behind: 0 };
  }
}

function getUncommittedChanges(projectPath: string): UncommittedChanges | null {
  try {
    const result = execGitSync(['diff', '--shortstat', 'HEAD'], projectPath).toString().trim();
    if (!result) return null;

    // Parse: "3 files changed, 47 insertions(+), 12 deletions(-)"
    const filesMatch = result.match(/(\d+) files? changed/);
    const insertionsMatch = result.match(/(\d+) insertions?\(\+\)/);
    const deletionsMatch = result.match(/(\d+) deletions?\(-\)/);

    const filesChanged = filesMatch ? parseInt(filesMatch[1], 10) : 0;
    const insertions = insertionsMatch ? parseInt(insertionsMatch[1], 10) : 0;
    const deletions = deletionsMatch ? parseInt(deletionsMatch[1], 10) : 0;

    if (filesChanged === 0 && insertions === 0 && deletions === 0) return null;

    return { filesChanged, insertions, deletions };
  } catch {
    return null;
  }
}

function getRecentBranches(
  projectPath: string,
  currentBranch: string,
  mainBranch: string,
  limit: number = 5,
): RecentBranch[] {
  try {
    // Get recent branches with ahead-behind counts in a single command (Git 2.36+)
    // %(ahead-behind:ref) returns "ahead\tbehind" relative to the given ref
    let result: string;
    let useAheadBehind = true;

    try {
      result = execGitSync(
        [
          'for-each-ref',
          '--sort=-committerdate',
          `--format=%(refname:short)|%(committerdate:unix)|%(ahead-behind:${mainBranch})`,
          'refs/heads/',
          `--count=${limit + 2}`,
        ],
        projectPath,
      )
        .toString()
        .trim();
    } catch {
      // Fallback for older Git versions without %(ahead-behind)
      useAheadBehind = false;
      result = execGitSync(
        [
          'for-each-ref',
          '--sort=-committerdate',
          '--format=%(refname:short)|%(committerdate:unix)',
          'refs/heads/',
          `--count=${limit + 2}`,
        ],
        projectPath,
      )
        .toString()
        .trim();
    }

    if (!result) return [];

    const now = Math.floor(Date.now() / 1000);
    const branches: RecentBranch[] = [];

    for (const line of result.split('\n')) {
      const parts = line.split('|');
      const name = parts[0];
      const timestampStr = parts[1];
      if (!name || name === currentBranch || name === mainBranch) continue;
      if (branches.length >= limit) break;

      const timestamp = parseInt(timestampStr, 10);
      const age = now - timestamp;

      let commitsAhead = 0;
      if (useAheadBehind && parts[2]) {
        // Format: "ahead\tbehind"
        const [ahead] = parts[2].split('\t');
        commitsAhead = parseInt(ahead, 10) || 0;
      } else if (!useAheadBehind) {
        try {
          const countResult = execGitSync(['rev-list', '--count', `${mainBranch}..${name}`], projectPath)
            .toString()
            .trim();
          commitsAhead = parseInt(countResult, 10) || 0;
        } catch {
          commitsAhead = 0;
        }
      }

      branches.push({
        name,
        commitsAhead,
        lastCommitAge: formatAge(age),
      });
    }

    return branches;
  } catch {
    return [];
  }
}

export function getGitDropdownInfo(projectPath: string): GitDropdownInfo | null {
  try {
    // Get current branch
    let branch: string;
    try {
      branch = execGitSync(['rev-parse', '--abbrev-ref', 'HEAD'], projectPath).toString().trim();
    } catch {
      return null; // Not a git repo
    }

    const mainBranch = getMainBranch(projectPath);
    const { ahead, behind } = getAheadBehind(projectPath);
    const uncommitted = getUncommittedChanges(projectPath);
    const recentBranches = getRecentBranches(projectPath, branch, mainBranch);

    return {
      current: {
        branch,
        ahead,
        behind,
        uncommitted,
      },
      recentBranches,
      mainBranch,
    };
  } catch {
    return null;
  }
}

export function checkoutBranch(projectPath: string, branchName: string): { success: boolean; error?: string } {
  try {
    execGitSync(['checkout', branchName], projectPath);
    return { success: true };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';

    // Parse git error messages into user-friendly text
    if (errorMsg.includes('Your local changes')) {
      return {
        success: false,
        error: 'Uncommitted changes would be overwritten. Commit or stash first.',
      };
    }
    if (errorMsg.includes('did not match any')) {
      return { success: false, error: `Branch '${branchName}' not found` };
    }

    return { success: false, error: 'Checkout failed' };
  }
}

export function createBranch(projectPath: string, branchName: string): { success: boolean; error?: string } {
  try {
    execGitSync(['checkout', '-b', branchName], projectPath);
    return { success: true };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';

    // Parse git error messages into user-friendly text
    if (errorMsg.includes('already exists')) {
      return { success: false, error: `Branch '${branchName}' already exists` };
    }
    if (errorMsg.includes('Your local changes')) {
      return {
        success: false,
        error: 'Uncommitted changes would be overwritten. Commit or stash first.',
      };
    }
    if (errorMsg.includes('is not a valid branch name')) {
      return { success: false, error: 'Invalid branch name' };
    }

    return { success: false, error: 'Failed to create branch' };
  }
}

/** Checks out main and merges the current branch into it. */
export interface MergeResult {
  success: boolean;
  error?: string;
  conflictFiles?: string[];
  mergedBranch?: string;
}

/** git prints a merge's CONFLICT lines to stdout, which the error a failed command throws leaves out. */
function conflictedFiles(projectPath: string): string[] {
  try {
    return execGitSync(['diff', '--name-only', '--diff-filter=U'], projectPath).split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

export function mergeIntoMain(projectPath: string): MergeResult {
  try {
    // Get current branch name first
    let currentBranch: string;
    try {
      currentBranch = execGitSync(['rev-parse', '--abbrev-ref', 'HEAD'], projectPath).toString().trim();
    } catch {
      return { success: false, error: 'Not a git repository' };
    }

    const mainBranch = getMainBranch(projectPath);

    // Can't merge main into itself
    if (currentBranch === mainBranch) {
      return { success: false, error: 'Already on main branch' };
    }

    // Check for uncommitted changes
    try {
      const status = execGitSync(['status', '--porcelain'], projectPath).toString();
      if (status.length > 0) {
        return { success: false, error: 'Uncommitted changes. Commit or stash first.' };
      }
    } catch {
      return { success: false, error: 'Failed to check git status' };
    }

    // Checkout main
    try {
      execGitSync(['checkout', mainBranch], projectPath);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '';
      if (errorMsg.includes('Your local changes')) {
        return { success: false, error: 'Uncommitted changes would be overwritten' };
      }
      return { success: false, error: `Failed to checkout ${mainBranch}` };
    }

    // Merge the feature branch
    try {
      execGitSync(['merge', currentBranch], projectPath);
      return { success: true, mergedBranch: currentBranch };
    } catch {
      const conflictFiles = conflictedFiles(projectPath);
      // If merge fails, try to abort and go back
      try {
        execGitSync(['merge', '--abort'], projectPath);
      } catch {
        // Ignore abort errors
      }
      // Go back to the original branch
      try {
        execGitSync(['checkout', currentBranch], projectPath);
      } catch {
        // Ignore checkout errors
      }

      if (conflictFiles.length > 0) {
        return { success: false, error: 'Merge conflicts. Resolve manually.', conflictFiles };
      }
      return { success: false, error: 'Merge failed' };
    }
  } catch {
    return { success: false, error: 'Merge failed' };
  }
}

/**
 * Read from git's output rather than guessed from the extension: git decides
 * this from the content and `.gitattributes`, so a `.txt` marked binary and a
 * `.png` marked text both come out right.
 */
export function isBinaryDiff(diffOutput: string): boolean {
  return /^Binary files .* differ$/m.test(diffOutput) || diffOutput.includes('GIT binary patch');
}

/**
 * One revision's copy of a file, base64 encoded. Null when the path does not
 * exist at that revision, which is how an added or deleted file reports its
 * missing side. A blob past `maxBytes` comes back with its size and no content.
 */
export async function readBlob(
  projectPath: string,
  rev: string,
  filePath: string,
  maxBytes: number,
): Promise<BlobContent | null> {
  const spec = `${rev}:${filePath}`;

  let byteSize: number;
  try {
    const { stdout } = await execGit(['cat-file', '-s', spec], projectPath);
    byteSize = Number.parseInt(stdout.trim(), 10);
  } catch {
    return null;
  }
  if (!Number.isFinite(byteSize)) return null;
  if (byteSize > maxBytes) return { byteSize };

  try {
    const blob = await execGitBuffer(['cat-file', 'blob', spec], projectPath, { maxBuffer: maxBytes + 1024 });
    return { byteSize, base64: blob.toString('base64') };
  } catch {
    return { byteSize };
  }
}

export function parseDiff(diffOutput: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  const lines = diffOutput.split('\n');
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  for (const line of lines) {
    // Hunk header: @@ -1,3 +1,4 @@
    if (line.startsWith('@@')) {
      const match = line.match(/@@ -(\d+),?\d* \+(\d+),?\d* @@/);
      if (match) {
        currentHunk = { header: line, lines: [] };
        hunks.push(currentHunk);
        oldLine = parseInt(match[1], 10);
        newLine = parseInt(match[2], 10);
      }
      continue;
    }

    if (!currentHunk) continue;

    if (line.startsWith('+') && !line.startsWith('+++')) {
      currentHunk.lines.push({
        type: 'addition',
        content: line.substring(1),
        newLineNo: newLine++,
      });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      currentHunk.lines.push({
        type: 'deletion',
        content: line.substring(1),
        oldLineNo: oldLine++,
      });
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'context',
        content: line.substring(1),
        oldLineNo: oldLine++,
        newLineNo: newLine++,
      });
    }
  }

  return hunks;
}

function toFileDiff(filePath: string, diffOutput: string): FileDiff | null {
  if (!diffOutput.trim()) return null;
  return {
    path: filePath,
    hunks: parseDiff(diffOutput),
    binary: isBinaryDiff(diffOutput),
  };
}

/**
 * One file's diff, from whichever `git diff` argv the caller needs. `quiet` is
 * for `--no-index`, which exits 1 to mean "these differ" while still writing
 * the diff to stdout.
 */
async function readFileDiff(
  projectPath: string,
  filePath: string,
  args: string[],
  quiet = false,
): Promise<FileDiff | null> {
  try {
    const { stdout } = await execGit(['diff', ...args], projectPath, { maxBuffer: 10 * 1024 * 1024 });
    return toFileDiff(filePath, stdout);
  } catch (error) {
    if (quiet && error && typeof error === 'object' && 'stdout' in error) {
      return toFileDiff(filePath, String((error as { stdout: string }).stdout));
    }
    return null;
  }
}

function contextArgs(contextLines?: number): string[] {
  return contextLines != null ? [`-U${contextLines}`] : [];
}

/**
 * The whole of an untracked file, as additions. Exported so a caller whose file
 * list already reports the status can skip `getFileDiff`'s branch.
 */
export function getUntrackedFileDiff(
  projectPath: string,
  filePath: string,
  contextLines?: number,
): Promise<FileDiff | null> {
  return readFileDiff(projectPath, filePath, ['--no-index', ...contextArgs(contextLines), '/dev/null', filePath], true);
}

/** A tracked file's diff against HEAD. */
export function getTrackedFileDiff(
  projectPath: string,
  filePath: string,
  contextLines?: number,
): Promise<FileDiff | null> {
  return readFileDiff(projectPath, filePath, [...contextArgs(contextLines), 'HEAD', '--', filePath]);
}

/**
 * The diff for one file, tracked or not. `untracked` is required rather than
 * probed: working it out here means listing every untracked path in the repo,
 * once per file, and every caller already has the status.
 */
export function getFileDiff(
  projectPath: string,
  filePath: string,
  contextLines: number | undefined,
  untracked: boolean,
): Promise<FileDiff | null> {
  return untracked
    ? getUntrackedFileDiff(projectPath, filePath, contextLines)
    : getTrackedFileDiff(projectPath, filePath, contextLines);
}

/**
 * The two revisions a branch diff is taken between, as SHAs: branch names stay
 * put while the commits under them move, so they cannot say whether a diff has
 * changed. Null when either end cannot be resolved.
 */
export async function getBranchDiffPin(cwd: string, rev: string, targetBranch?: string): Promise<string | null> {
  try {
    const base = targetBranch || (await getMainBranchAsync(cwd));
    const [mergeBase, head] = await Promise.all([
      gitAsync(['merge-base', base, rev], cwd),
      gitAsync(['rev-parse', rev], cwd),
    ]);
    if (!mergeBase || !head) return null;
    return `${mergeBase}..${head}`;
  } catch {
    return null;
  }
}

/**
 * Runs git off the main thread, with this file's shared defaults. Throws on a
 * non-zero exit, which is how callers ask git a yes/no question.
 */
export async function gitAsync(args: string[], projectPath: string, maxBuffer?: number): Promise<string> {
  const { stdout } = await execGit(args, projectPath, maxBuffer ? { maxBuffer } : {});
  return stdout.trim();
}

// ── Shared diff parsing helpers ──────────────────────────────────────

const LISTING_MAX_BUFFER = 10 * 1024 * 1024;

async function diffFiles(diffArgs: string[], projectPath: string): Promise<ChangedFile[]> {
  const output = await gitAsync(['diff', '--raw', '--numstat', '-z', ...diffArgs], projectPath, LISTING_MAX_BUFFER);
  return parseRawNumstat(output);
}

/**
 * `-z` output: raw records first, `:<modes> <shas> <status>` then one path, or
 * two for a rename or copy; then numstat records, `<add>\t<del>\t<path>`, or
 * `<add>\t<del>\t` then two paths for a rename.
 */
function parseRawNumstat(output: string): ChangedFile[] {
  const tokens = output.split('\0');
  const files: ChangedFile[] = [];
  const counts = new Map<string, { additions: number; deletions: number }>();
  const count = (n: string) => (n === '-' ? 0 : parseInt(n, 10) || 0);
  for (let i = 0; i < tokens.length;) {
    const token = tokens[i++];
    if (!token) continue;
    if (token.startsWith(':')) {
      const status = token.slice(token.lastIndexOf(' ') + 1)[0];
      if (status === 'R' || status === 'C') {
        files.push({ path: tokens[i + 1], status: 'R', oldPath: tokens[i], additions: 0, deletions: 0 });
        i += 2;
      } else {
        files.push({ path: tokens[i++], status: status as ChangedFile['status'], additions: 0, deletions: 0 });
      }
    } else {
      const [additions, deletions, ...pathParts] = token.split('\t');
      const target = pathParts.join('\t') || tokens[(i += 2) - 1];
      counts.set(target, { additions: count(additions), deletions: count(deletions) });
    }
  }
  for (const file of files) Object.assign(file, counts.get(file.path));
  return files;
}

/** Past this, a file is reported without a line count rather than read. */
const UNTRACKED_COUNT_LIMIT = 2 * 1024 * 1024;

/** How many untracked files are read at once. */
const UNTRACKED_READ_BATCH = 16;

/**
 * Line counts keyed by path and stat, so the status poll's repeated listings
 * usually cost one `stat` each. Bounded: a long session in a repo with a busy
 * build directory would otherwise keep an entry per path ever seen.
 */
const untrackedLines = new Map<string, number>();
const UNTRACKED_CACHE_LIMIT = 5000;

/**
 * Untracked paths as changed files, with the lines each would add. Counted here
 * because `git diff --no-index` is a child process per file, on a poll that
 * runs every few seconds. Binary files report no lines.
 */
async function countUntracked(projectPath: string, paths: string[]): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  // In batches, or a repo with hundreds of untracked files opens them all.
  for (let i = 0; i < paths.length; i += UNTRACKED_READ_BATCH) {
    files.push(...(await Promise.all(paths.slice(i, i + UNTRACKED_READ_BATCH).map((p) => countOne(projectPath, p)))));
  }
  return files;
}

async function countOne(projectPath: string, relPath: string): Promise<ChangedFile> {
  const file: ChangedFile = { path: relPath, status: '?', additions: 0, deletions: 0 };
  try {
    const absolute = path.join(projectPath, relPath);
    const stats = await fs.stat(absolute);
    if (!stats.isFile() || stats.size > UNTRACKED_COUNT_LIMIT) return file;

    const key = `${absolute}\0${stats.size}\0${stats.mtimeMs}`;
    const cached = untrackedLines.get(key);
    if (cached !== undefined) {
      file.additions = cached;
      return file;
    }

    const contents = await fs.readFile(absolute);
    // The same test git uses: a NUL byte early on means it is not text.
    if (contents.subarray(0, 8000).includes(0)) return file;

    // `indexOf` scans in native code; the JS equivalent runs on the main
    // thread, and this is on a status poll.
    let lines = 0;
    for (let at = contents.indexOf(0x0a); at !== -1; at = contents.indexOf(0x0a, at + 1)) lines++;
    // A final line with no newline after it is still a line.
    if (contents.length > 0 && contents[contents.length - 1] !== 0x0a) lines++;

    if (untrackedLines.size >= UNTRACKED_CACHE_LIMIT) untrackedLines.clear();
    untrackedLines.set(key, lines);
    file.additions = lines;
  } catch {
    // Deleted since the listing, or unreadable: still worth listing, without
    // a count.
  }
  return file;
}

// ── Unified git file status ─────────────────────────────────────────

/**
 * Everything that differs between `diffBase` and the working tree.
 *
 * `--merge-base`, not a two-dot diff: the base moves on while a branch is
 * worked on, and commits landed there by others would otherwise show up
 * inverted as changes of yours.
 *
 * The comparison ends at the working tree, so uncommitted edits are included.
 * A `HEAD` base therefore yields the uncommitted changes alone, with no special
 * casing anywhere in here.
 */
export function getGitFileStatus(
  projectPath: string,
  diffBase?: string,
  defaultBase?: string,
): Promise<GitFileStatus | null> {
  const key = [path.resolve(projectPath), diffBase ?? '', defaultBase ?? ''].join('\0');
  const waiting = statusWaitingForSlot.get(key);
  if (waiting) return waiting;
  const run = (async () => {
    await takeStatusSlot();
    statusWaitingForSlot.delete(key);
    try {
      return await readGitFileStatus(projectPath, diffBase, defaultBase);
    } finally {
      releaseStatusSlot();
    }
  })();
  statusWaitingForSlot.set(key, run);
  return run;
}

/**
 * A request joins a run that has not started yet, never one that has: a run
 * already reading the worktree may miss the edit the request was made for.
 */
const statusWaitingForSlot = new Map<string, Promise<GitFileStatus | null>>();

/** Each run is up to four git processes at once. */
const STATUS_RUNS_AT_ONCE = 4;
let statusRunsActive = 0;
const statusSlotQueue: Array<() => void> = [];

function takeStatusSlot(): Promise<void> {
  if (statusRunsActive < STATUS_RUNS_AT_ONCE) {
    statusRunsActive++;
    return Promise.resolve();
  }
  return new Promise((resolve) => statusSlotQueue.push(resolve));
}

function releaseStatusSlot(): void {
  const next = statusSlotQueue.shift();
  if (next) next();
  else statusRunsActive--;
}

async function readGitFileStatus(
  projectPath: string,
  diffBase?: string,
  defaultBase?: string,
): Promise<GitFileStatus | null> {
  try {
    const mainBranch = await getMainBranchAsync(projectPath);
    const fallback = defaultBase || mainBranch;
    const base = diffBase || fallback;

    const [branchResult, changedResult, untrackedResult, commitsAheadResult] = await Promise.allSettled([
      gitAsync(['rev-parse', '--abbrev-ref', 'HEAD'], projectPath),
      diffFiles(['--merge-base', base], projectPath),
      gitAsync(['ls-files', '-z', '--others', '--exclude-standard'], projectPath, LISTING_MAX_BUFFER),
      gitAsync(['rev-list', '--count', `${base}..HEAD`], projectPath),
    ]);
    if (branchResult.status === 'rejected') return null; // Not a git repo

    const changedFiles = changedResult.status === 'fulfilled' ? changedResult.value : [];
    const untrackedPaths =
      untrackedResult.status === 'fulfilled' ? untrackedResult.value.split('\0').filter(Boolean) : [];
    const untrackedFiles = await countUntracked(projectPath, untrackedPaths);
    const commitsAheadOfMain =
      commitsAheadResult.status === 'fulfilled' ? parseInt(commitsAheadResult.value, 10) || 0 : 0;

    return {
      branch: branchResult.value,
      mainBranch,
      base,
      defaultBase: fallback,
      commitsAheadOfMain,
      changedFiles,
      untrackedFiles,
    };
  } catch {
    return null;
  }
}

export interface WorktreeDiffSummary {
  filesChanged: number;
  insertions: number;
  deletions: number;
  files: ChangedFile[];
}

export function getWorktreeDiff(
  projectPath: string,
  worktreeBranch: string,
  targetBranch?: string,
): WorktreeDiffSummary | null {
  const baseBranch = targetBranch || getMainBranch(projectPath);

  try {
    const files: ChangedFile[] = [];

    // Get numstat for additions/deletions per file
    const statsMap = new Map<string, { additions: number; deletions: number }>();
    let totalInsertions = 0;
    let totalDeletions = 0;

    try {
      const numstat = execGitSync(['diff', '--numstat', `${baseBranch}...${worktreeBranch}`], projectPath)
        .toString()
        .trim();

      if (numstat) {
        for (const line of numstat.split('\n')) {
          const parts = line.split('\t');
          if (parts.length >= 3) {
            const additions = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0;
            const deletions = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0;
            statsMap.set(parts[2], { additions, deletions });
            totalInsertions += additions;
            totalDeletions += deletions;
          }
        }
      }
    } catch {
      // Stats are optional
    }

    // Get file status (modified, added, deleted)
    const nameStatus = execGitSync(['diff', '--name-status', `${baseBranch}...${worktreeBranch}`], projectPath)
      .toString()
      .trim();

    if (nameStatus) {
      for (const line of nameStatus.split('\n')) {
        const parts = line.split('\t');
        if (parts.length >= 2) {
          const statusChar = parts[0][0] as ChangedFile['status'];
          const filePath = statusChar === 'R' && parts.length >= 3 ? parts[2] : parts[1];
          const stats = statsMap.get(filePath) || { additions: 0, deletions: 0 };

          if (statusChar === 'R' && parts.length >= 3) {
            files.push({ path: parts[2], status: 'R', oldPath: parts[1], ...stats });
          } else {
            files.push({ path: parts[1], status: statusChar, ...stats });
          }
        }
      }
    }

    return {
      filesChanged: files.length,
      insertions: totalInsertions,
      deletions: totalDeletions,
      files,
    };
  } catch {
    return null;
  }
}

/**
 * One file, under the same comparison `getGitFileStatus` lists — `--merge-base`
 * ending at the working tree — so its hunks match the counts in that row.
 * `gitPath` is the worktree being read, not the project.
 *
 * A rename needs `oldPath`: git pairs the two sides only when both are in the
 * pathspec, and otherwise reports the file as freshly added.
 */
export async function getWorktreeFileDiff(
  gitPath: string,
  base: string,
  filePath: string,
  oldPath?: string,
  contextLines?: number,
): Promise<FileDiff | null> {
  const args = [...contextArgs(contextLines), '--merge-base', base, '--', filePath];
  if (oldPath && oldPath !== filePath) args.push(oldPath);
  return readFileDiff(gitPath, filePath, args);
}

/** Squash-merges a branch into a target branch, defaulting to main. */
export function mergeWorktreeBranch(
  projectPath: string,
  branchToMerge: string,
  commitMessage?: string,
  targetBranch?: string,
): MergeResult {
  try {
    const mergeTo = targetBranch || getMainBranch(projectPath);

    const recorded = getTaskProtectedRefs(projectPath, branchToMerge);
    const moved = recorded ? refsMovedOutsideGit(projectPath, recorded) : [];
    if (moved.length > 0) {
      const names = moved.map((ref) => ref.replace(/^refs\/(heads|remotes)\//, '')).join(' and ');
      return {
        success: false,
        error: `${names} moved since this task started, and not by git on this computer. Check ${moved.length > 1 ? 'them' : 'it'} before merging.`,
      };
    }

    // Check for uncommitted changes in main repo
    try {
      const status = execGitSync(['status', '--porcelain'], projectPath).toString();
      if (status.length > 0) {
        return { success: false, error: 'Uncommitted changes in main repo. Commit or stash first.' };
      }
    } catch {
      return { success: false, error: 'Failed to check git status' };
    }

    // Get current branch
    let currentBranch: string;
    try {
      currentBranch = execGitSync(['rev-parse', '--abbrev-ref', 'HEAD'], projectPath).toString().trim();
    } catch {
      return { success: false, error: 'Not a git repository' };
    }

    // Checkout target branch if not already there
    if (currentBranch !== mergeTo) {
      try {
        execGitSync(['checkout', mergeTo], projectPath);
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : '';
        if (errorMsg.includes('Your local changes')) {
          return { success: false, error: 'Uncommitted changes would be overwritten' };
        }
        return { success: false, error: `Failed to checkout ${mergeTo}` };
      }
    }

    // Squash merge the worktree branch
    try {
      execGitSync(['merge', '--squash', branchToMerge], projectPath);
      // Create the squash commit with custom or default message
      const commitMsg = commitMessage || branchToMerge.replace(/-\d{10,}$/, '').replace(/-/g, ' ');
      execGitSync(['commit', '-m', commitMsg], projectPath);
      return { success: true, mergedBranch: branchToMerge };
    } catch {
      const conflictFiles = conflictedFiles(projectPath);
      // If merge fails, try to abort/reset
      try {
        execGitSync(['merge', '--abort'], projectPath);
      } catch {
        // merge --abort may fail if squash merge, try reset instead
        try {
          execGitSync(['reset', '--hard', 'HEAD'], projectPath);
        } catch {
          // Ignore reset errors
        }
      }
      // Go back to the original branch if we switched
      if (currentBranch !== mergeTo) {
        try {
          execGitSync(['checkout', currentBranch], projectPath);
        } catch {
          // Ignore checkout errors
        }
      }

      if (conflictFiles.length > 0) {
        return { success: false, error: 'Merge conflicts. Resolve manually.', conflictFiles };
      }
      return { success: false, error: 'Merge failed' };
    }
  } catch {
    return { success: false, error: 'Merge failed' };
  }
}
