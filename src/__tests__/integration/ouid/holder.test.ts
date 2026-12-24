import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { spawnHolder } from '../../../ouid/holderLink';
import { tmpDir } from './ouidProcess';

const root = tmpDir('ouijit-holder-');

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('a terminal whose socket is deleted ends once no ouid is attached, since none could attach again', async () => {
  const socketPath = path.join(root, 'gone.sock');
  const { link, welcome } = await spawnHolder({
    socketPath,
    cols: 80,
    rows: 24,
    cwd: root,
    file: '/bin/sh',
    args: ['-c', 'sleep 60'],
    env: { PATH: '/usr/bin:/bin' },
  });
  const holder = Number(execFileSync('pgrep', ['-f', socketPath], { encoding: 'utf8' }).trim());
  fs.rmSync(socketPath);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(running(holder)).toBe(true);

  link.detach();
  await expect.poll(() => running(holder) || running(welcome.pid), { timeout: 5000 }).toBe(false);
});
