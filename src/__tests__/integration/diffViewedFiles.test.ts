import { describe, test, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { _resetCacheForTesting } from '../../db';
import { viewedFiles, setFileViewed } from '../../diffViewedService';

let tree: string;

async function write(file: string, content: string): Promise<void> {
  await fs.writeFile(path.join(tree, file), content);
}

beforeEach(async () => {
  _resetCacheForTesting();
  tree = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-diff-viewed-'));
  await write('a.ts', 'export const a = 1;\n');
  await write('b.ts', 'export const b = 1;\n');
});

describe('a file marked viewed stays viewed until it changes', () => {
  test('survives a fresh read, and is let go once the file is edited', async () => {
    expect(await setFileViewed(tree, 'a.ts', true)).toEqual(['a.ts']);
    expect((await setFileViewed(tree, 'b.ts', true)).sort()).toEqual(['a.ts', 'b.ts']);
    expect((await viewedFiles(tree)).sort()).toEqual(['a.ts', 'b.ts']);

    await write('a.ts', 'export const a = 2;\n');
    expect(await viewedFiles(tree)).toEqual(['b.ts']);

    // Let go for good: putting the old content back does not restore the mark.
    await write('a.ts', 'export const a = 1;\n');
    expect(await viewedFiles(tree)).toEqual(['b.ts']);

    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'ouijit-diff-viewed-'));
    await fs.writeFile(path.join(other, 'b.ts'), 'export const b = 1;\n');
    expect(await viewedFiles(other)).toEqual([]);

    expect(await setFileViewed(tree, 'b.ts', false)).toEqual([]);
  });

  test('a deleted file stays viewed while it stays deleted', async () => {
    await fs.rm(path.join(tree, 'a.ts'));
    await setFileViewed(tree, 'a.ts', true);
    expect(await viewedFiles(tree)).toEqual(['a.ts']);

    await write('a.ts', 'back again\n');
    expect(await viewedFiles(tree)).toEqual([]);
  });
});
