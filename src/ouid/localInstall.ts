/**
 * This computer's ouid, installed out of the app the way another machine's is:
 * copied from the payload the app ships into a directory of its own under
 * userData, so nothing runs from inside a bundle an update replaces.
 *
 *   <userData>/ouid/install/<version>/   one complete install each, stamped
 *   <userData>/ouid/install/current      the one launchd starts
 *
 * launchd runs ouid through `current`, so an ouid asked to restart after an
 * upgrade comes back as the new version under the same job. One still running
 * an older version, and its holders, keep that version's directory until they
 * have all gone.
 */

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { ouidSocketPathFor } from '../paths';
import { installDecision, stampsFor, type Stamps } from './installs';
import { bootoutJob, OUID_LABEL } from './launch';
import { connectSocket } from './wire';

const execFileAsync = promisify(execFile);

const SERVER_EXECUTABLE = path.join('Ouijit Server.app', 'Contents', 'MacOS', 'Ouijit Server');
const RUNTIME = 'shipped';
const STAGING = '.staging-';

export interface LocalInstall {
  /** The installed version's own directory. */
  root: string;
  /** What launchd runs. */
  program: string[];
  version: string;
  generation: number;
  upgraded: boolean;
}

function installDir(userData: string): string {
  return path.join(userData, 'ouid', 'install');
}

/** The job's label and where its plist lives, both keyed by userData so two copies of the app never share one. */
export function localJob(userData: string): { label: string; dir: string } {
  const hash = createHash('sha256').update(userData).digest('hex').slice(0, 8);
  return { label: `${OUID_LABEL}.${hash}`, dir: path.join(userData, 'ouid', 'launchd') };
}

function runtimeOf(dir: string): string {
  return path.join(dir, process.platform === 'darwin' ? SERVER_EXECUTABLE : path.join('node', 'bin', 'node'));
}

function readStamps(dir: string): Stamps {
  const read = (name: string) => {
    try {
      return fs.readFileSync(path.join(dir, name), 'utf8').trim();
    } catch {
      return undefined;
    }
  };
  return { version: read('version'), runtime: read('runtime'), generation: read('generation') };
}

function installed(dir: string, userData: string, upgraded: boolean): LocalInstall {
  const current = path.join(dir, 'current');
  const stamps = readStamps(current);
  return {
    root: fs.realpathSync(current),
    program: [runtimeOf(current), path.join(current, 'ouid.cjs'), `--user-data=${userData}`],
    version: stamps.version ?? '',
    generation: Number(stamps.generation),
    upgraded,
  };
}

/** What a local install needs from the payload: not other systems' holders and SQLite builds, nor the holder's source. */
function wanted(payloadDir: string): (file: string) => boolean {
  const remote = path.join(payloadDir, 'bin', 'remote');
  const prebuilds = path.join(payloadDir, 'node_modules', 'better-sqlite3', 'prebuilds');
  return (file) =>
    file !== remote &&
    file !== path.join(payloadDir, 'holder.c') &&
    !(path.dirname(file) === prebuilds && !path.basename(file).startsWith(`${process.platform}-`));
}

/** Pids of processes with a file under `dir` open or mapped: an ouid run from it, or a holder. */
async function usersOf(dir: string): Promise<number[]> {
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync('/usr/sbin/lsof', ['-n', '-t', '+D', dir]).catch(
      (error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }),
    );
    return stdout.split('\n').filter(Boolean).map(Number);
  }
  const users: number[] = [];
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      if (fs.readFileSync(`/proc/${pid}/maps`, 'utf8').includes(`${dir}/`)) users.push(Number(pid));
    } catch {
      // gone, or another user's
    }
  }
  return users;
}

async function prune(dir: string): Promise<void> {
  const current = fs.realpathSync(path.join(dir, 'current'));
  for (const name of fs.readdirSync(dir)) {
    const version = path.join(dir, name);
    if (name === 'current' || version === current) continue;
    if (name.startsWith(STAGING) || !(await usersOf(version)).length)
      fs.rmSync(version, { recursive: true, force: true });
  }
}

/** Ask the ouid serving `userData`, if one does, to restart once its chats' turns end. */
async function restartRunning(userData: string): Promise<void> {
  const connection = await connectSocket(ouidSocketPathFor(userData), { timeoutMs: 2000 }).catch(() => null);
  if (!connection) return;
  // It answers only once its chats have finished, and then exits.
  await Promise.race([
    connection.invoke('ouid:restart', []).catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  connection.close();
}

function freeName(dir: string, version: string): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? version : `${version}.${n}`;
    if (!fs.existsSync(path.join(dir, name))) return name;
  }
}

/**
 * Install `payloadDir` unless what is installed is this version already, or
 * newer, which is left in place for the caller to find out about from its
 * hello. An upgrade restarts a running ouid onto it once its chats finish.
 */
export async function ensureLocalInstall(options: {
  userData: string;
  payloadDir: string;
  version: string;
}): Promise<LocalInstall> {
  const dir = installDir(options.userData);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(dir).filter((name) => name.startsWith(STAGING))) {
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
  const stamps = stampsFor(options.version, RUNTIME);
  const current = path.join(dir, 'current');
  if (installDecision(readStamps(current), stamps) !== 'install') return installed(dir, options.userData, false);

  const staging = path.join(dir, `${STAGING}${randomBytes(4).toString('hex')}`);
  fs.cpSync(options.payloadDir, staging, { recursive: true, dereference: true, filter: wanted(options.payloadDir) });
  for (const [name, value] of Object.entries(stamps)) fs.writeFileSync(path.join(staging, name), value);
  const name = freeName(dir, options.version.replace(/[^\w.+-]/g, '_'));
  fs.renameSync(staging, path.join(dir, name));
  const link = path.join(dir, `${STAGING}link`);
  fs.symlinkSync(name, link);
  fs.renameSync(link, current);

  await restartRunning(options.userData);
  await prune(dir);
  return installed(dir, options.userData, true);
}

/** Stop ouid and its job, end its holders, and remove the install and the job's plist. */
export async function uninstallLocal(userData: string): Promise<void> {
  const job = localJob(userData);
  if (process.platform === 'darwin') await bootoutJob(job.label);
  const socket = ouidSocketPathFor(userData);
  const connection = await connectSocket(socket, { timeoutMs: 2000 }).catch(() => null);
  if (connection) {
    await connection.invoke('ouid:stop-for-update', []).catch(() => undefined);
    connection.close();
    const deadline = Date.now() + 10_000;
    while (fs.existsSync(socket) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const dir = installDir(userData);
  if (fs.existsSync(dir)) {
    for (const pid of await usersOf(dir)) {
      try {
        if (pid !== process.pid) process.kill(pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(path.join(job.dir, `${job.label}.plist`), { force: true });
}
