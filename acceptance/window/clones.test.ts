import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { startOuid, until } from '../harness/ouid';

interface CloneJob {
  projectPath: string;
  status: 'cloning' | 'failed';
  error?: string;
}

describe('a clone', () => {
  test('that cannot reach its host fails without leaving a folder, can be tried again, and goes once canceled', async () => {
    const ouid = await startOuid();
    const parent = path.join(ouid.world.root, 'clones');
    const project = path.join(parent, 'r');
    const told: CloneJob[][] = [];
    ouid.onPush((channel, args) => {
      if (channel === 'clone:changed') told.push(args[0] as CloneJob[]);
    });
    const failed = () =>
      until('the clone failed', async () =>
        (await ouid.call<CloneJob[]>('clone:list')).find((job) => job.status === 'failed'),
      );

    expect(
      await ouid.call('clone:start', { repo: { host: 'nowhere.invalid', owner: 'o', repo: 'r' }, parentDir: parent }),
    ).toEqual({ success: true, projectPath: project });
    expect(told[0]).toEqual([expect.objectContaining({ projectPath: project, status: 'cloning' })]);
    expect((await failed()).error).toBeTruthy();
    expect(fs.existsSync(project)).toBe(false);
    expect(fs.readdirSync(parent)).toEqual([]);

    expect(await ouid.call('clone:retry', project)).toEqual({ success: true, projectPath: project });
    await failed();
    await ouid.call('clone:cancel', project);
    expect(await ouid.call('clone:list')).toEqual([]);
    expect(told.at(-1)).toEqual([]);
    expect(await ouid.call('clone:retry', project)).toEqual({
      success: false,
      error: 'That clone is no longer listed',
    });
  }, 60_000);
});
