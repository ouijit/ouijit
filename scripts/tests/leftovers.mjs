/** Finds the processes a test run started that are still running. It only looks. */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';

const SETTLE_MS = 5000;

const output = (command, args) => spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout ?? '';

/** Each process here: `{ pid, parent, command, about }`, `about` being all that could tie it to a run. */
function processes() {
  if (process.platform === 'linux') {
    return fs
      .readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .flatMap((pid) => {
        try {
          const read = (name) => fs.readFileSync(`/proc/${pid}/${name}`, 'utf8').replaceAll('\0', ' ').trim();
          const [state, parent] = read('stat').replace(/^.*\) /s, '').split(' ');
          if (state === 'Z') return [];
          const command = read('cmdline');
          const about = `${command} ${read('environ')} ${fs.readlinkSync(`/proc/${pid}/cwd`)}`;
          return [{ pid: Number(pid), parent: Number(parent), command, about }];
        } catch {
          return []; // Gone meanwhile, or another user's.
        }
      });
  }
  const listed = (flags) =>
    output('ps', [flags, '-o', 'pid=,ppid=,state=,command=']).split('\n').flatMap((line) => {
      const [, pid, parent, state, rest] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
      return pid && !state.startsWith('Z') ? [{ pid: Number(pid), parent: Number(parent), rest }] : [];
    });
  const commands = new Map(listed('-Aww').map(({ pid, rest }) => [pid, rest]));
  // macOS keeps the environment of its own programs, such as a shell, to itself; they are still found by where they stand.
  const cwds = new Map();
  let at = 0;
  for (const line of output('lsof', ['-w', '-a', '-d', 'cwd', '-u', String(process.getuid()), '-Fpn']).split('\n')) {
    if (line[0] === 'p') at = Number(line.slice(1));
    if (line[0] === 'n') cwds.set(at, line.slice(1));
  }
  return listed('-AwwE').map(({ pid, parent, rest }) => ({
    pid,
    parent,
    command: commands.get(pid) ?? rest,
    about: `${rest} ${cwds.get(pid) ?? ''}`,
  }));
}

/**
 * What a run started that is still running: named for its directory, started
 * with it as `TMPDIR`, or standing in it. Not this process, nor its children,
 * which are the workers.
 */
export function leftovers(runDir) {
  return processes().filter(
    ({ pid, parent, about }) => about.includes(runDir) && pid !== process.pid && parent !== process.pid,
  );
}

/** Resolves once nothing is left, or after long enough for whatever is ending to have ended. */
export async function settled(runDir) {
  const deadline = Date.now() + SETTLE_MS;
  while (leftovers(runDir).length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
}
