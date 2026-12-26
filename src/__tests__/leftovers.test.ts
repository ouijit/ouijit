import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { leftovers } from '../../scripts/tests/leftovers.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'leftovers-')));
const started: number[] = [];
afterAll(() => {
  for (const pid of started) process.kill(pid, 'SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Started by a process that has since gone, as whatever a run leaves behind was. */
async function orphan(command: string, args: string[], options: { cwd?: string; env?: Record<string, string> }) {
  const script = `const c = require('node:child_process').spawn(process.argv[1], process.argv.slice(2), { detached: true, stdio: 'ignore' }); c.unref(); console.log(c.pid);`;
  const parent = spawn(process.execPath, ['-e', script, command, ...args], { cwd: '/', env: {}, ...options });
  let printed = '';
  parent.stdout.on('data', (chunk) => (printed += String(chunk)));
  await new Promise((resolve) => parent.once('close', resolve));
  started.push(Number(printed));
  return Number(printed);
}

test('a process a run leaves behind is found by its command, its environment or its folder, and others are not', async () => {
  const idle = ['-e', 'setInterval(() => {}, 1000)'];
  const named = await orphan(process.execPath, [...idle, path.join(dir, 'data')], {});
  const given = await orphan(process.execPath, idle, { env: { TMPDIR: dir } });
  const standing = await orphan('/bin/sleep', ['60'], { cwd: dir });
  const other = await orphan('/bin/sleep', ['60'], {});

  const found = leftovers(dir).map(({ pid }) => pid);
  expect(found).toEqual(expect.arrayContaining([named, given, standing]));
  expect(found).not.toContain(other);
});
