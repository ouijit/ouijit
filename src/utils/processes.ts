import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Pids of processes with a file under `dir` open or mapped, as one run from it has. */
export async function usersOf(dir: string): Promise<number[]> {
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync('/usr/sbin/lsof', ['-n', '-t', '+D', dir]).catch(
      (error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }),
    );
    return stdout.split('\n').filter(Boolean).map(Number);
  }
  const users: number[] = [];
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if ((await fs.promises.readFile(`/proc/${pid}/maps`, 'utf8')).includes(`${dir}/`)) users.push(Number(pid));
    } catch {
      // gone, or another user's
    }
  }
  return users;
}
