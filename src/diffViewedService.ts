/**
 * Which files of a worktree's diff have been marked read.
 *
 * A mark holds only while the file is as it was when marked: the agent is still
 * writing in this tree, and a file it has touched since has not been read.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getDiffViewedFiles, setDiffViewedFile, deleteDiffViewedFiles } from './db';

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

export async function viewedFiles(worktreePath: string): Promise<string[]> {
  const rows = await getDiffViewedFiles(worktreePath);
  const viewed: string[] = [];
  const stale: string[] = [];
  for (const row of rows) {
    if ((await contentHash(worktreePath, row.path)) === row.content_hash) viewed.push(row.path);
    else stale.push(row.path);
  }
  await deleteDiffViewedFiles(worktreePath, stale);
  return viewed;
}

export async function setFileViewed(worktreePath: string, file: string, viewed: boolean): Promise<string[]> {
  if (viewed) {
    await setDiffViewedFile({
      worktree_path: worktreePath,
      path: file,
      content_hash: await contentHash(worktreePath, file),
    });
  } else {
    await deleteDiffViewedFiles(worktreePath, [file]);
  }
  return viewedFiles(worktreePath);
}
