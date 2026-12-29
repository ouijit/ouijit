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

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ouidSocketPathFor } from '../paths';
import { installDecision, stampsFor, type Stamps } from './installs';
import { bootoutJob, localLabel } from './launch';
import { connectOuid } from './secret';
import { registerWithLaunchServices } from '../macAppBundle';
import { usersOf } from '../utils/processes';

const SERVER_APP = 'Ouijit Server.app';
const SERVER_EXECUTABLE = path.join(SERVER_APP, 'Contents', 'MacOS', 'Ouijit Server');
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

export function installDir(userData: string): string {
  return path.join(userData, 'ouid', 'install');
}

/**
 * Names the resources of the app that last used this ouid, or on Linux of each
 * that has, one a line. The install script (`website/public/install.sh`) reads
 * it before it removes ouid.
 */
export function ownerFile(userData: string): string {
  return path.join(userData, 'ouid', 'owner');
}

/** Those the file names on Linux. The install script adds to it too, so it is read each time. */
export function owners(userData: string): string[] {
  if (process.platform !== 'linux') return [];
  try {
    return fs.readFileSync(ownerFile(userData), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

/** Whether an app whose resources these are can no longer start an ouid. */
export function areGone(resources: string[]): boolean {
  return resources.every((dir) => !fs.existsSync(path.join(dir, 'ouid')));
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

/**
 * Stop ouid and its job, end its holders, and remove the install and the job's
 * plist. On Linux another copy of the app may be using the same ouid, so there
 * only ouid itself can say that it is free to go. False if it was left.
 */
export async function uninstallLocal(userData: string, resources: string): Promise<boolean> {
  if (process.platform === 'linux') return retireLocal(userData, resources);
  const label = localLabel(userData);
  if (process.platform === 'darwin') await bootoutJob(label);
  const socket = ouidSocketPathFor(userData);
  const connection = await connectOuid(userData, { timeoutMs: 2000 }).catch(() => null);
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
  fs.rmSync(ownerFile(userData), { force: true });
  fs.rmSync(path.join(userData, 'ouid', 'launchd', `${label}.plist`), { force: true });
  return true;
}

async function retireLocal(userData: string, resources: string): Promise<boolean> {
  const dir = installDir(userData);
  const connection = await connectOuid(userData, { timeoutMs: 5000 }).catch(() => null);
  if (connection) {
    const agreed = await connection.invoke('ouid:retire', [resources]).catch(() => false);
    connection.close();
    if (!agreed) return false;
    const deadline = Date.now() + 10_000;
    while (isAlive(connection.hello.pid) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
    return true;
  }
  if (!fs.existsSync(dir)) return true;
  // None answered, so with anything still running there is nothing to say whose it is.
  if ((await usersOf(dir)).length || !areGone(owners(userData).filter((owner) => owner !== resources))) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(ownerFile(userData), { force: true });
  return true;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
