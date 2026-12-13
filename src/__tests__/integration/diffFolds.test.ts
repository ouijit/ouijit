import { describe, test, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { _resetCacheForTesting, saveDiffLens } from '../../db';
import { viewedFiles, setFileViewed, foldsInDiff, setDiffFolded } from '../../diffFoldService';
import { worktreeSubjectKey } from '../../lens/subjectKeys';
import { parseLens, sectionKey, writingOf, type LensGroup } from '../../lens/lens';

let tree: string;

async function write(file: string, content: string): Promise<void> {
  await fs.writeFile(path.join(tree, file), content);
}

async function storeLens(groups: LensGroup[], base: string | null = null): Promise<string> {
  const body = JSON.stringify({ groups });
  await saveDiffLens(tree, worktreeSubjectKey(tree, base), 'pin', body, null);
  return writingOf(parseLens(body)!);
}

beforeEach(async () => {
  _resetCacheForTesting();
  tree = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-diff-folds-'));
  await write('a.ts', 'export const a = 1;\n');
  await write('b.ts', 'export const b = 1;\n');
});

describe("what is folded in a worktree's diff", () => {
  test('a file marked viewed stays viewed until it changes', async () => {
    expect(await setFileViewed(tree, 'a.ts', true)).toEqual(['a.ts']);
    expect((await setFileViewed(tree, 'b.ts', true)).sort()).toEqual(['a.ts', 'b.ts']);

    await write('a.ts', 'export const a = 2;\n');
    expect(await viewedFiles(tree)).toEqual(['b.ts']);

    // Let go for good: putting the old content back does not restore the mark.
    await write('a.ts', 'export const a = 1;\n');
    expect(await viewedFiles(tree)).toEqual(['b.ts']);

    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-diff-folds-'));
    await fs.writeFile(path.join(other, 'b.ts'), 'export const b = 1;\n');
    expect(await viewedFiles(other)).toEqual([]);

    expect(await setFileViewed(tree, 'b.ts', false)).toEqual([]);

    // A deleted file is viewed while it stays deleted.
    await fs.rm(path.join(tree, 'a.ts'));
    await setFileViewed(tree, 'a.ts', true);
    expect(await viewedFiles(tree)).toEqual(['a.ts']);
    await write('a.ts', 'back again\n');
    expect(await viewedFiles(tree)).toEqual([]);
  });

  test('inside a lens, folds and part marks last as long as that writing of it', async () => {
    const first = await storeLens([{ title: 'Storage', slices: [{ path: 'a.ts' }, { path: 'b.ts' }] }]);
    const part = `${first}:0`;
    const folder = sectionKey(part, 'src');
    // Another comparison of the same worktree, with its own lens.
    const branch = await storeLens([{ title: 'Branch', slices: [{ path: 'a.ts' }] }], 'main');

    await setDiffFolded(tree, part, true, first);
    await setDiffFolded(tree, folder, true, first);
    await setDiffFolded(tree, `${branch}:0`, true, branch);
    await setDiffFolded(tree, 'docs', true);
    await setFileViewed(tree, 'a.ts', false, [sectionKey(part, 'a.ts')]);
    await setFileViewed(tree, 'b.ts', true);
    expect((await foldsInDiff(tree)).sort()).toEqual([part, folder, `${branch}:0`, 'docs'].sort());
    expect((await viewedFiles(tree)).sort()).toEqual([sectionKey(part, 'a.ts'), 'b.ts'].sort());

    // A part mark holds to its file's content like a whole one.
    await write('a.ts', 'export const a = 2;\n');
    expect(await viewedFiles(tree)).toEqual(['b.ts']);
    await setFileViewed(tree, 'a.ts', false, [sectionKey(part, 'a.ts')]);

    // Rewritten, the lens starts unfolded; the other comparison's lens and the
    // folders outside any lens are untouched.
    await storeLens([{ title: 'Storage, again', slices: [{ path: 'a.ts' }, { path: 'b.ts' }] }]);
    expect((await foldsInDiff(tree)).sort()).toEqual([`${branch}:0`, 'docs'].sort());
    expect(await viewedFiles(tree)).toEqual(['b.ts']);

    expect(await setDiffFolded(tree, 'docs', false)).toEqual([`${branch}:0`]);
  });
});
