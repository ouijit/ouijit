/**
 * What a reader has folded away in a worktree's diff, kept across the panel
 * closing: Viewed marks, lens parts and folders, all as ids in one set.
 *
 * A Viewed mark holds only while its file is as it was when marked: the agent is
 * still writing in this tree, and a file it has touched since has not been read.
 * Anything under a lens part holds only while that writing of the lens is stored
 * for one of the worktree's comparisons, so a rewritten lens starts unfolded.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getDiffFolds, saveDiffFolds, deleteDiffFolds, getWorktreeLensGroups } from './db';
import { parseLens, writingOf } from './lens/lens';
import type { DiffFoldChange } from './types';

/** A deleted file is read as its deletion, so absence hashes like any content. */
async function contentHash(worktreePath: string, file: string): Promise<string> {
  try {
    return createHash('sha1')
      .update(await readFile(path.join(worktreePath, file)))
      .digest('hex');
  } catch {
    return 'absent';
  }
}

export async function foldsInDiff(worktreePath: string): Promise<string[]> {
  const live = new Set((await getWorktreeLensGroups(worktreePath)).map((body) => writingOf(parseLens(body) ?? [])));
  const kept: string[] = [];
  const stale: string[] = [];
  for (const row of await getDiffFolds(worktreePath)) {
    const current =
      (row.lens === '' || live.has(row.lens)) &&
      (row.path === null || (await contentHash(worktreePath, row.path)) === row.content_hash);
    (current ? kept : stale).push(row.id);
  }
  await deleteDiffFolds(worktreePath, stale);
  return kept;
}

/** `lens` is the writing of the lens on screen; an id under one of its parts starts with it. */
export async function setDiffFolds(
  worktreePath: string,
  changes: readonly DiffFoldChange[],
  lens = '',
): Promise<string[]> {
  const scope = (id: string) => (lens && id.startsWith(`${lens}:`) ? lens : '');
  await deleteDiffFolds(
    worktreePath,
    changes.filter((change) => !change.folded).map((change) => change.id),
  );
  const rows = changes
    .filter((change) => change.folded)
    .map(async ({ id, file }) => ({
      worktree_path: worktreePath,
      id,
      lens: scope(id),
      path: file ?? null,
      content_hash: file ? await contentHash(worktreePath, file) : null,
    }));
  await saveDiffFolds(await Promise.all(rows));
  return foldsInDiff(worktreePath);
}
