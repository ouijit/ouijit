import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { _resetCacheForTesting, saveDiffLens } from '../../db';
import { foldsInDiff, setDiffFolds } from '../../diffFoldService';
import { worktreeSubjectKey } from '../../lens/subjectKeys';
import { parseLens, sectionKey, writingOf } from '../../lens/lens';

let tree: string;

async function write(file: string, content: string): Promise<void> {
  await fs.writeFile(path.join(tree, file), content);
}

async function storeLens(title: string, base: string | null = null): Promise<string> {
  const body = JSON.stringify({ groups: [{ title, slices: [{ path: 'a.ts' }, { path: 'b.ts' }] }] });
  await saveDiffLens(tree, worktreeSubjectKey(tree, base), 'pin', body, null);
  return writingOf(parseLens(body)!);
}

const folded = async () => (await foldsInDiff(tree)).sort();

beforeEach(async () => {
  _resetCacheForTesting();
  tree = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-diff-folds-'));
  await write('a.ts', 'export const a = 1;\n');
  await write('b.ts', 'export const b = 1;\n');
});

afterEach(async () => {
  await fs.rm(tree, { recursive: true, force: true });
});

describe("what is folded in a worktree's diff", () => {
  test('a Viewed mark holds until its file changes, not while its worktree is gone, and a deleted file stays viewed while deleted', async () => {
    await setDiffFolds(tree, [
      { id: 'a.ts', folded: true, file: 'a.ts' },
      { id: 'b.ts', folded: true, file: 'b.ts' },
    ]);
    expect(await folded()).toEqual(['a.ts', 'b.ts']);

    await fs.rename(tree, `${tree}-trashed`);
    expect(await folded()).toEqual(['a.ts', 'b.ts']);
    await fs.rename(`${tree}-trashed`, tree);

    await write('a.ts', 'export const a = 2;\n');
    expect(await folded()).toEqual(['b.ts']);
    // Let go for good: putting the old content back does not restore the mark.
    await write('a.ts', 'export const a = 1;\n');
    expect(await folded()).toEqual(['b.ts']);

    await fs.rm(path.join(tree, 'a.ts'));
    await setDiffFolds(tree, [
      { id: 'a.ts', folded: true, file: 'a.ts' },
      { id: 'b.ts', folded: false },
    ]);
    expect(await folded()).toEqual(['a.ts']);
    await write('a.ts', 'back again\n');
    expect(await folded()).toEqual([]);

    // A file that becomes a directory, or whose directory becomes a file, is gone.
    await fs.mkdir(path.join(tree, 'lib'));
    await write('lib/c.ts', 'export const c = 1;\n');
    await setDiffFolds(tree, [
      { id: 'a.ts', folded: true, file: 'a.ts' },
      { id: 'lib/c.ts', folded: true, file: 'lib/c.ts' },
    ]);
    await fs.rm(path.join(tree, 'a.ts'));
    await fs.mkdir(path.join(tree, 'a.ts'));
    await fs.rm(path.join(tree, 'lib'), { recursive: true });
    await write('lib', 'now a file\n');
    expect(await folded()).toEqual([]);

    // A symlink is its target path, and a file its executable bit too, as git diffs them.
    await write('twin.ts', 'export const b = 1;\n');
    await fs.symlink('b.ts', path.join(tree, 'link'));
    await setDiffFolds(tree, [
      { id: 'b.ts', folded: true, file: 'b.ts' },
      { id: 'link', folded: true, file: 'link' },
    ]);
    await write('b.ts', 'export const b = 2;\n');
    await fs.rm(path.join(tree, 'link'));
    await fs.symlink('twin.ts', path.join(tree, 'link'));
    await setDiffFolds(tree, [{ id: 'b.ts', folded: true, file: 'b.ts' }]);
    expect(await folded()).toEqual(['b.ts']);
    await fs.chmod(path.join(tree, 'b.ts'), 0o755);
    expect(await folded()).toEqual([]);
  });

  test('inside a lens, folds and part marks last as long as that writing of it', async () => {
    const first = await storeLens('Storage');
    const part = `${first}:0`;
    // Another comparison of the same worktree, with its own lens.
    const branch = await storeLens('Branch', 'main');

    await setDiffFolds(tree, [
      { id: part, folded: true },
      { id: sectionKey(part, 'src/'), folded: true },
      { id: sectionKey(part, 'a.ts'), folded: true, file: 'a.ts' },
      { id: 'b.ts', folded: true, file: 'b.ts' },
      { id: 'docs/', folded: true },
    ]);
    await setDiffFolds(tree, [{ id: `${branch}:0`, folded: true }]);
    expect(await folded()).toEqual(
      [part, sectionKey(part, 'src/'), sectionKey(part, 'a.ts'), 'b.ts', 'docs/', `${branch}:0`].sort(),
    );

    // A part mark holds to its file's content like a whole one.
    await write('a.ts', 'export const a = 2;\n');
    expect(await folded()).not.toContain(sectionKey(part, 'a.ts'));

    // Rewritten, the lens starts unfolded; the other comparison's lens and
    // everything outside a lens are untouched.
    await storeLens('Storage, again');
    expect(await folded()).toEqual(['b.ts', 'docs/', `${branch}:0`].sort());
  });
});
