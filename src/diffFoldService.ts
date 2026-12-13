/**
 * What a reader has folded away in a worktree's diff, kept across the panel
 * closing: Viewed marks by path, or by section for one part of a split file;
 * lens parts by group id; folders by path and a trailing `/`, under their part's
 * id inside a lens.
 *
 * A Viewed mark holds only while its file is as it was when marked: the agent is
 * still writing in this tree, and a file it has touched since has not been read.
 * Anything under a lens part holds only while that writing of the lens is stored
 * for one of the worktree's comparisons, so a rewritten lens starts unfolded.
 */

import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, readlink } from 'node:fs/promises';
import path from 'node:path';
import { getDiffFolds, applyDiffFolds, getWorktreeLensGroups } from './db';
import { parseLens, writingOf, writingOfPart } from './lens/lens';
import type { DiffFoldChange } from './types';

/**
 * What git diffs: a symlink's target path rather than what it points at, and a
 * file's executable bit alongside its bytes. A deleted file is read as its
 * deletion, and a directory (a submodule) as being one, so either hashes like
 * any content. Null when it is unreadable otherwise, which says nothing about
 * whether it changed.
 */
async function contentHash(worktreePath: string, file: string): Promise<string | null> {
  const at = path.join(worktreePath, file);
  try {
    const stat = await lstat(at);
    if (stat.isDirectory()) return 'directory';
    const hash = createHash('sha1');
    if (stat.isSymbolicLink()) {
      hash.update('symlink\0').update(await readlink(at));
    } else if (stat.isFile()) {
      hash.update(stat.mode & 0o111 ? 'executable\0' : 'file\0');
      for await (const chunk of createReadStream(at)) hash.update(chunk);
    } else {
      return null;
    }
    return hash.digest('hex');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : null;
  }
}

/** One read of each file, however many parts of it are marked. */
function hasher(worktreePath: string): (file: string) => Promise<string | null> {
  const hashes = new Map<string, Promise<string | null>>();
  return (file) => {
    if (!hashes.has(file)) hashes.set(file, contentHash(worktreePath, file));
    return hashes.get(file)!;
  };
}

async function liveWritings(worktreePath: string): Promise<Set<string>> {
  const groups = (await getWorktreeLensGroups(worktreePath)).map(parseLens).filter((parsed) => parsed !== null);
  return new Set(groups.map(writingOf));
}

/**
 * IPC handlers run concurrently, and a write that hashes files would otherwise
 * land after a later one that did not, or a sweep delete a mark set while it read.
 */
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const result = turn.then(run);
  turn = result.catch(() => undefined);
  return result;
}

async function sweep(
  worktreePath: string,
  live: Set<string>,
  hashOf: (file: string) => Promise<string | null>,
): Promise<string[]> {
  const rows = await getDiffFolds(worktreePath);
  const hashes = await Promise.all(rows.map((row) => (row.path === null ? null : hashOf(row.path))));
  const held: string[] = [];
  const gone: string[] = [];
  rows.forEach((row, at) => {
    const current = (row.lens === '' || live.has(row.lens)) && (hashes[at] === null || hashes[at] === row.content_hash);
    (current ? held : gone).push(row.id);
  });
  await applyDiffFolds(worktreePath, gone, []);
  return held;
}

export function foldsInDiff(worktreePath: string): Promise<string[]> {
  return inTurn(async () => {
    // A worktree moved to the trash would read every marked file as deleted.
    const hashOf = existsSync(worktreePath) ? hasher(worktreePath) : async () => null;
    return sweep(worktreePath, await liveWritings(worktreePath), hashOf);
  });
}

export function setDiffFolds(worktreePath: string, changes: readonly DiffFoldChange[]): Promise<string[]> {
  return inTurn(async () => {
    const live = await liveWritings(worktreePath);
    const hashOf = hasher(worktreePath);
    const added = changes
      .filter((change) => change.folded)
      .map(async ({ id, file }) => {
        const writing = writingOfPart(id);
        return {
          worktree_path: worktreePath,
          id,
          lens: live.has(writing) ? writing : '',
          path: file ?? null,
          content_hash: file ? await hashOf(file) : null,
        };
      });
    await applyDiffFolds(
      worktreePath,
      changes.filter((change) => !change.folded).map((change) => change.id),
      await Promise.all(added),
    );
    // Edited files are released by the list that follows the diff changing, not
    // by rereading every marked file on each click.
    return sweep(worktreePath, live, async () => null);
  });
}
