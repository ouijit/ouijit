/**
 * What a reader has folded away in a worktree's diff, kept across the panel
 * closing.
 *
 * A viewed mark holds only while its file is as it was when marked: the agent is
 * still writing in this tree, and a file it has touched since has not been read.
 * Anything inside a lens — a part folded, a folder in one, one part of a file
 * marked — holds only while that writing of the lens is stored for one of the
 * worktree's comparisons, so a rewritten lens starts unfolded.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  getDiffFolds,
  setDiffFold,
  deleteDiffFoldsInLenses,
  getWorktreeLensGroups,
  getDiffViewedFiles,
  replaceDiffViewedFile,
  deleteDiffViewedFiles,
} from './db';
import { parseLens, writingOf, writingOfPart } from './lens/lens';

async function liveWritings(worktreePath: string): Promise<Set<string>> {
  const live = new Set<string>();
  for (const body of await getWorktreeLensGroups(worktreePath)) {
    const groups = parseLens(body);
    if (groups) live.add(writingOf(groups));
  }
  return live;
}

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

/** Whole files by path and parts by section key, in one list: neither can be taken for the other. */
export async function viewedFiles(worktreePath: string): Promise<string[]> {
  const live = await liveWritings(worktreePath);
  const hashes = new Map<string, Promise<string>>();
  const hashOf = (file: string) => {
    if (!hashes.has(file)) hashes.set(file, contentHash(worktreePath, file));
    return hashes.get(file)!;
  };

  const viewed: string[] = [];
  const stale = [];
  for (const row of await getDiffViewedFiles(worktreePath)) {
    const current =
      (await hashOf(row.path)) === row.content_hash && (!row.section || live.has(writingOfPart(row.section)));
    if (current) viewed.push(row.section || row.path);
    else stale.push(row);
  }
  await deleteDiffViewedFiles(stale);
  return viewed;
}

/** Replaces every mark on the file: the whole of it, or the parts read so far. */
export async function setFileViewed(
  worktreePath: string,
  file: string,
  whole: boolean,
  sections: readonly string[] = [],
): Promise<string[]> {
  const marks = whole ? [''] : sections;
  const content_hash = marks.length > 0 ? await contentHash(worktreePath, file) : '';
  await replaceDiffViewedFile(
    worktreePath,
    file,
    marks.map((section) => ({ worktree_path: worktreePath, path: file, section, content_hash })),
  );
  return viewedFiles(worktreePath);
}

export async function foldsInDiff(worktreePath: string): Promise<string[]> {
  const live = await liveWritings(worktreePath);
  const rows = await getDiffFolds(worktreePath);
  const kept = rows.filter((row) => row.lens === '' || live.has(row.lens));
  const gone = new Set(rows.filter((row) => !kept.includes(row)).map((row) => row.lens));
  await deleteDiffFoldsInLenses(worktreePath, [...gone]);
  return kept.map((row) => row.fold);
}

/** `lens` is the writing the fold sits in, left out for one outside any lens. */
export async function setDiffFolded(worktreePath: string, fold: string, folded: boolean, lens = ''): Promise<string[]> {
  await setDiffFold({ worktree_path: worktreePath, lens, fold }, folded);
  return foldsInDiff(worktreePath);
}
