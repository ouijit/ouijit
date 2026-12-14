import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, describe, expect, test } from 'vitest';
import { crashLooping, readStarts, recordStart } from '../ouid/output';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-output-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('ouid output', () => {
  test('an ouid started with nowhere to print writes to its log, which is capped, and its starts tell a crash loop from a restart', () => {
    const entry = path.join(dir, 'keep.cjs');
    buildSync({
      stdin: {
        contents: `require('./output').keepOutput(process.argv[2]); console.log('out'); console.error('FATAL err');`,
        resolveDir: path.resolve(__dirname, '../ouid'),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['koffi'],
      outfile: entry,
      nodePaths: [path.resolve(__dirname, '../../node_modules')],
    });
    const ouidDir = path.join(dir, 'ouid');
    const log = path.join(ouidDir, 'ouid.out.log');
    const run = (stdio: 'ignore' | 'pipe') =>
      spawnSync(process.execPath, [entry, ouidDir], {
        stdio,
        env: { ...process.env, NODE_PATH: path.resolve(__dirname, '../../node_modules') },
      });

    expect(run('ignore').status).toBe(0);
    expect(fs.readFileSync(log, 'utf8')).toBe('out\nFATAL err\n');
    // Output someone is reading stays with them.
    expect(String(run('pipe').stdout)).toBe('out\n');
    expect(fs.readFileSync(log, 'utf8')).toBe('out\nFATAL err\n');
    // Past its cap the log is moved aside once, at the next start.
    fs.appendFileSync(log, 'x'.repeat(2_000_001));
    run('ignore');
    expect(fs.readFileSync(log, 'utf8')).toBe('out\nFATAL err\n');
    expect(fs.statSync(`${log}.1`).size).toBeGreaterThan(2_000_000);

    const now = 1_000_000;
    recordStart(ouidDir, now - 120_000);
    for (const ago of [40_000, 30_000, 20_000]) recordStart(ouidDir, now - ago);
    expect(crashLooping(readStarts(ouidDir), now)).toBe(false);
    recordStart(ouidDir, now - 10_000);
    expect(crashLooping(readStarts(ouidDir), now)).toBe(false);
    recordStart(ouidDir, now);
    expect(crashLooping(readStarts(ouidDir), now)).toBe(true);
    expect(crashLooping(readStarts(ouidDir), now + 60_000)).toBe(false);
    for (let i = 0; i < 30; i++) recordStart(ouidDir, now + i);
    expect(readStarts(ouidDir)).toHaveLength(20);
  });
});
