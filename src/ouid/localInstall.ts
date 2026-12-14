/**
 * This computer's ouid, installed out of the app the way another machine's is:
 * copied from the payload the app ships into a directory of its own under
 * userData, so nothing runs from inside a bundle an update replaces.
 *
 *   <userData>/ouid/install/<version>/   one complete install each, stamped
 *   <userData>/ouid/install/current      the one launchd starts
 *
 * launchd runs ouid through `current`, so the same job starts whichever
 * version was installed last. One still running an older version, and its
 * holders, keep that version's directory until they have all gone.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { ouidSocketPathFor } from '../paths';
import { installDecision, stampsFor, type Stamps } from './installs';
import { bootoutJob, localLabel } from './launch';
import { connectSocket } from './wire';

const execFileAsync = promisify(execFile);

const SERVER_APP = 'Ouijit.app';
const SERVER_EXECUTABLE = path.join(SERVER_APP, 'Contents', 'MacOS', 'Ouijit');
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** LaunchServices does not look in hidden folders, and without it a privacy prompt names the bare executable. */
function registerWithLaunchServices(app: string): void {
  if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) return;
  execFile(LSREGISTER, ['-f', app], () => undefined);
}
const RUNTIME = 'shipped';
const STAGING = '.staging-';

export interface LocalInstall {
  /** The installed version's own directory. */
  root: string;
  program: string[];
  version: string;
  generation: number;
  upgraded: boolean;
}

function installDir(userData: string): string {
  return path.join(userData, 'ouid', 'install');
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

function installed(dir: string, upgraded: boolean): LocalInstall {
  const current = path.join(dir, 'current');
  const stamps = readStamps(current);
  return {
    root: fs.realpathSync(current),
    program: [runtimeOf(current), path.join(current, 'ouid.cjs')],
    version: stamps.version ?? '',
    generation: Number(stamps.generation),
    upgraded,
  };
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
  const current = fs.readlinkSync(path.join(dir, 'current'));
  for (const name of fs.readdirSync(dir)) {
    const version = path.join(dir, name);
    if (name === 'current' || name === current) continue;
    if (name.startsWith(STAGING) || !(await usersOf(version)).length)
      fs.rmSync(version, { recursive: true, force: true });
  }
}

function copyResolved(from: string, to: string): void {
  if (!fs.statSync(from).isDirectory()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to, { recursive: true });
  for (const name of fs.readdirSync(from)) copyResolved(path.join(from, name), path.join(to, name));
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
 * hello. An ouid already running goes on running what it started from until
 * it is stopped; started again, it runs this.
 */
export async function ensureLocalInstall(options: {
  userData: string;
  payloadDir: string;
  version: string;
}): Promise<LocalInstall> {
  const dir = installDir(options.userData);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stamps = stampsFor(options.version, RUNTIME);
  const current = path.join(dir, 'current');
  if (installDecision(readStamps(current), stamps) !== 'install') {
    await prune(dir);
    return installed(dir, false);
  }

  const staging = path.join(dir, `${STAGING}${randomBytes(4).toString('hex')}`);
  const link = `${staging}.link`;
  // All of it, other systems' holders and SQLite builds too: this ouid installs other machines from it.
  copyResolved(options.payloadDir, staging);
  for (const [name, value] of Object.entries(stamps)) fs.writeFileSync(path.join(staging, name), value);
  const name = freeName(dir, options.version.replace(/[^\w.+-]/g, '_'));
  fs.renameSync(staging, path.join(dir, name));
  fs.symlinkSync(name, link);
  fs.renameSync(link, current);
  if (process.platform === 'darwin') registerWithLaunchServices(path.join(dir, name, SERVER_APP));

  await prune(dir);
  return installed(dir, true);
}

/** Stop ouid and its job, end its holders, and remove the install and the job's plist. */
export async function uninstallLocal(userData: string): Promise<void> {
  const label = localLabel(userData);
  if (process.platform === 'darwin') await bootoutJob(label);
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
  fs.rmSync(path.join(userData, 'ouid', 'launchd', `${label}.plist`), { force: true });
}
