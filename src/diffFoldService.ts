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
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { getDiffFolds, applyDiffFolds, getWorktreeLensGroups } from './db';
import { parseLens, writingOf, writingOfPart } from './lens/lens';
import type { DiffFoldChange } from './types';

/**
 * A deleted file is read as its deletion, so absence hashes like any content.
 * Null when it is unreadable otherwise (a submodule is a directory), which says
 * nothing about whether it changed.
 */
async function contentHash(worktreePath: string, file: string): Promise<string | null> {
  const hash = createHash('sha1');
  try {
    for await (const chunk of createReadStream(path.join(worktreePath, file))) hash.update(chunk);
    return hash.digest('hex');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : null;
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
  const unchanged = async (file: string, was: string | null) => {
    const hash = await hashOf(file);
    return hash === null || hash === was;
  };
  const current = await Promise.all(
    rows.map(
      async (row) =>
        (row.lens === '' || live.has(row.lens)) && (row.path === null || (await unchanged(row.path, row.content_hash))),
    ),
  );
  await applyDiffFolds(
    worktreePath,
    rows.filter((_, at) => !current[at]).map((row) => row.id),
    [],
  );
  return rows.filter((_, at) => current[at]).map((row) => row.id);
}

export function foldsInDiff(worktreePath: string): Promise<string[]> {
  return inTurn(async () => sweep(worktreePath, await liveWritings(worktreePath), hasher(worktreePath)));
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
    return sweep(worktreePath, live, hashOf);
  });
}
