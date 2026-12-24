import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { addProject, startOuid, until } from './harness/ouid';

test('a world reaches nothing of this machine’s Ouijit: its nono is the stand-in, and nothing under the real HOME is on its PATH', async () => {
  const ouid = await startOuid();
  const project = await addProject(ouid);
  const log = path.join(ouid.world.root, 'resources', 'bin', 'nono.log');
  const out = path.join(ouid.world.root, 'path.txt');
  const spawned = await ouid.call<{ success: boolean; error?: string }>('pty:spawn', {
    cwd: project,
    projectPath: project,
    cols: 80,
    rows: 24,
    sandbox: 'nono',
    command: `printf '%s' "$PATH" > ${out}`,
  });
  expect(spawned).toMatchObject({ success: true });
  const printed = await until(
    'the sandboxed command wrote its PATH',
    () => fs.existsSync(out) && fs.readFileSync(out, 'utf8'),
  );
  expect(fs.readFileSync(log, 'utf8')).toMatch(/^run .* -- /m);
  const home = os.homedir() + path.sep;
  const underHome = printed
    .split(path.delimiter)
    .filter(
      (dir) => dir.startsWith(home) && !dir.startsWith(ouid.world.root) && dir !== path.dirname(process.execPath),
    );
  expect(underHome).toEqual([]);
});
