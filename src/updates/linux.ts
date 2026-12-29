/**
 * Updates for a copy the install script made. A version is downloaded and
 * checked beside the running one, and `current` points at it only once the app
 * quits: another window opened before that has to be the same version as this.
 *
 * `website/public/install.sh` works on the same folder, so what either writes
 * there the other has to understand.
 */

import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { IDENTITY, assetName } from '../appIdentities.mjs';
import { getLogger } from '../logger';
import { describeError } from '../utils/describeError';
import { usersOf } from '../utils/processes';
import { semverGt } from '../utils/semver';
import { assetOf, type InstallerEvents, type Outcome, type Release, type UpdateInstaller } from './installer';

const execFileAsync = promisify(execFile);
const linuxLog = getLogger().scope('updater:linux');

const ARCHIVE = assetName(IDENTITY, 'linux', process.arch, 'tar.xz');
const CHECKED = '.checked';
const STAGING = '.staging-';
const START_CHECK_MS = 30_000;
/** A download that receives nothing for this long has failed. */
const STALLED_MS = 60_000;
const PROGRESS_MS = 5000;
/** Run under the lock: points `current` at $2 through a new symlink $3, unless it no longer names $1. */
const SWITCH = '[ "$(readlink current)" = "$1" ] || exit 3; rm -f "$3"; ln -s "$2" "$3" && mv -fT "$3" current';
const CHANGED = 3;

/** An update that did not work out, in words for the user. `again` as in `Outcome`. */
class UpdateError extends Error {
  constructor(
    message: string,
    readonly again: boolean,
  ) {
    super(message);
  }
}

export interface LinuxInstallOptions {
  root: string;
  runningVersion: string;
  fetch(url: string, init: { signal: AbortSignal }): Promise<Response>;
  /** Quits, and opens `executable` once this process has gone. */
  relaunch(executable: string): void;
}

interface Manifest {
  size: number;
  sha256: string;
}

function parseManifest(contents: string, version: string): Manifest {
  const lines = contents.split('\n').filter(Boolean);
  const values = new Map(lines.map((line) => [line.split('=', 1)[0], line.slice(line.indexOf('=') + 1)]));
  const size = values.get('size') ?? '';
  const sha256 = values.get('sha256') ?? '';
  if (
    values.size !== lines.length ||
    values.get('version') !== version ||
    values.get('archive') !== ARCHIVE ||
    !/^[1-9]\d{0,11}$/.test(size) ||
    !/^[0-9a-f]{64}$/.test(sha256)
  )
    throw new UpdateError("the release's manifest can't be read", false);
  return { size: Number(size), sha256 };
}

/**
 * The lock the script takes too, held by a child so that it goes with this
 * process however that ends. Null while something else has it.
 */
export async function lock(root: string): Promise<(() => Promise<void>) | null> {
  const child = spawn('flock', ['-n', path.join(root, '.lock'), 'sh', '-c', 'echo held; exec cat'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
    child.once('error', () => resolve());
  });
  const held = new Promise<true>((resolve) => child.stdout.once('data', () => resolve(true)));
  if (!(await Promise.race([held, closed]))) return null;
  return () => {
    child.stdin.end();
    return closed;
  };
}

/** Whether another app runs from this install: a main process, not one of Chromium's helpers. */
function isOpenElsewhere(versions: string): boolean {
  return fs.readdirSync('/proc').some((pid) => {
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return false;
    try {
      const [version, name, ...inside] = path.relative(versions, fs.readlinkSync(`/proc/${pid}/exe`)).split(path.sep);
      if (version === '..' || name !== IDENTITY.slug || inside.length) return false;
      // Most helpers write their arguments with spaces between, not NULs.
      return !/[\0 ]--type=/.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'));
    } catch {
      return false; // gone, or another user's
    }
  });
}

export function linuxInstaller(options: LinuxInstallOptions, events: InstallerEvents): UpdateInstaller {
  const { root, runningVersion } = options;
  const versions = path.join(root, 'versions');
  const current = path.join(root, 'current');
  const isChecked = (version: string) => fs.existsSync(path.join(versions, version, CHECKED));

  /** Checked, and for the next start to open. */
  let ready: string | null = null;
  let inFlight: Promise<Outcome> | null = null;
  let abort: AbortController | null = null;
  let lastWork: Promise<unknown> = Promise.resolve();

  /** False, with `work` not run, while another process has the lock. This one's own work waits its turn. */
  function locked(work: () => Promise<void>): Promise<boolean> {
    const run = async () => {
      const unlock = await lock(root);
      if (!unlock) return false;
      try {
        await work();
      } finally {
        await unlock();
      }
      return true;
    };
    const done = lastWork.then(run, run);
    lastWork = done;
    return done;
  }

  /** What `url` holds, ending in an error if nothing arrives for STALLED_MS. */
  async function* read(url: string, control: AbortController): AsyncGenerator<Buffer> {
    const { signal } = control;
    const abortStalled = () => control.abort();
    let stalled = setTimeout(abortStalled, STALLED_MS);
    try {
      const response = await options.fetch(url, { signal });
      if (!response.ok || !response.body) throw new UpdateError(`the download answered ${response.status}`, true);
      const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0], { signal });
      for await (const chunk of body) {
        clearTimeout(stalled);
        stalled = setTimeout(abortStalled, STALLED_MS);
        yield chunk;
      }
    } finally {
      clearTimeout(stalled);
    }
  }

  async function downloadArchive(url: string, manifest: Manifest, file: string, control: AbortController) {
    const hash = createHash('sha256');
    let size = 0;
    let told = 0;
    await pipeline(
      read(url, control),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > manifest.size) break;
          hash.update(chunk);
          if (Date.now() - told > PROGRESS_MS) {
            told = Date.now();
            events.downloading();
          }
          yield chunk;
        }
      },
      fs.createWriteStream(file),
      { signal: control.signal },
    );
    if (size !== manifest.size || hash.digest('hex') !== manifest.sha256)
      throw new UpdateError('the download is damaged', false);
  }

  /** As the script does it: from `versions/`, which is all the AppArmor profile covers. */
  async function startCheck(version: string, staging: string): Promise<void> {
    const scratch = path.join(staging, 'check');
    fs.mkdirSync(scratch);
    const executable = path.join(versions, version, IDENTITY.slug);
    const answer = await execFileAsync(executable, ['--ozone-platform=headless', '--check-install'], {
      env: { ...process.env, TMPDIR: scratch },
      timeout: START_CHECK_MS,
      killSignal: 'SIGKILL',
    }).catch((error: Error & { stderr?: string }) => {
      linuxLog.warn('an update does not start', { version, error: error.message, output: error.stderr?.slice(-2000) });
      return { stdout: '' };
    });
    if (answer.stdout.trimEnd().split('\n').at(-1) !== version)
      throw new UpdateError(`Ouijit ${version} does not start on this computer`, false);
  }

  async function install(release: Release, control: AbortController): Promise<void> {
    const { version } = release;
    const asset = (extension: string) => assetOf(release, 'linux', extension)!.url;
    const manifest = parseManifest(await text(read(asset('manifest'), control)), version);

    const { bavail, bsize } = await fs.promises.statfs(root);
    // The archive, and what it unpacks to at a bit over three times its size.
    const need = manifest.size * 5;
    if (bavail * bsize < need) throw new UpdateError(`it needs ${Math.ceil(need / 1e6)} MB free in ${root}`, true);

    const staging = fs.mkdtempSync(path.join(root, STAGING));
    const folder = path.join(versions, version);
    try {
      const archive = path.join(staging, ARCHIVE);
      await downloadArchive(asset('tar.xz'), manifest, archive, control);
      const unpacked = path.join(staging, 'app');
      fs.mkdirSync(unpacked);
      await execFileAsync('tar', ['-xJpf', archive, '-C', unpacked, '--strip-components=1']);
      fs.rmSync(archive);
      fs.rmSync(path.join(unpacked, CHECKED), { force: true });
      // With no stamp, it was never finished.
      await fs.promises.rm(folder, { recursive: true, force: true });
      fs.renameSync(unpacked, folder);
      await startCheck(version, staging);
      fs.writeFileSync(path.join(folder, CHECKED), '');
    } finally {
      if (!isChecked(version)) await fs.promises.rm(folder, { recursive: true, force: true });
      await fs.promises.rm(staging, { recursive: true, force: true });
    }
  }

  async function prepare(release: Release, control: AbortController): Promise<Outcome> {
    const { version } = release;
    try {
      if (!isChecked(version)) {
        const ran = await locked(async () => {
          // The script may have added it since.
          if (!isChecked(version)) await install(release, control);
        });
        if (!ran) throw new UpdateError('another install or update is running', true);
      }
    } catch (error) {
      const message = describeError(error);
      linuxLog.warn('update failed', { version, error: message });
      if (error instanceof UpdateError) return { kind: 'error', reason: message, again: error.again };
      return { kind: 'error', again: true };
    }
    linuxLog.info('update ready', { version });
    ready = version;
    events.downloaded(version);
    return { kind: 'downloaded', version };
  }

  /**
   * Points `current` at what is ready, unless the script has installed a later
   * one meanwhile. Synchronous, for an app that is quitting. What stopped it,
   * if something did; the version is then offered again at the next start.
   */
  function switchVersion(): string | null {
    for (;;) {
      if (!ready || !isChecked(ready)) return null;
      const link = fs.readlinkSync(current);
      const target = path.basename(link);
      // `old-` is the script's, on a version it is in the middle of repairing.
      if (isChecked(target) && !semverGt(ready, target.replace(/^old-/, ''))) return null;
      // The next start would replace the background server with one that app refuses.
      if (isOpenElsewhere(versions)) return 'Ouijit is open more than once. Quit the others, then try again';
      const links = [link, path.join('versions', ready), `${STAGING}current-${process.pid}`];
      const { status } = spawnSync('flock', ['-n', '.lock', 'sh', '-c', SWITCH, 'sh', ...links], { cwd: root });
      if (status === 0) return null;
      if (status !== CHANGED) return 'another install or update is running';
    }
  }

  async function removeOldVersions(): Promise<void> {
    for (const name of fs.readdirSync(root))
      if (name.startsWith(STAGING)) await fs.promises.rm(path.join(root, name), { recursive: true, force: true });
    const target = path.basename(fs.readlinkSync(current));
    for (const version of fs.readdirSync(versions)) {
      if (version === target || version === runningVersion) continue;
      if (isChecked(version) && semverGt(version, runningVersion)) continue;
      const folder = path.join(versions, version);
      if ((await usersOf(folder)).length) continue;
      linuxLog.info('removing an old version', { version });
      await fs.promises.rm(folder, { recursive: true, force: true });
    }
  }

  return {
    takes: (release) => ['manifest', 'tar.xz'].every((extension) => assetOf(release, 'linux', extension)),
    download(source) {
      if ('feed' in source) return Promise.resolve({ kind: 'error' });
      if (inFlight) return inFlight;
      const control = new AbortController();
      abort = control;
      inFlight = prepare(source.release, control).finally(() => (inFlight = null));
      return inFlight;
    },
    get downloading() {
      return inFlight !== null;
    },
    giveUp: () => abort?.abort(),
    async restart() {
      abort?.abort();
      // This app's own work has the lock until it has ended.
      await lastWork.catch(() => undefined);
      try {
        const stopped = switchVersion();
        if (stopped) return events.installFailed(new Error(stopped), stopped);
        options.relaunch(path.join(current, IDENTITY.slug));
      } catch (error) {
        events.installFailed(error instanceof Error ? error : new Error(String(error)));
      }
    },
    close() {
      abort?.abort();
      try {
        const stopped = switchVersion();
        if (stopped) linuxLog.info('left the update for the next start', { version: ready, reason: stopped });
      } catch (error) {
        linuxLog.warn('could not switch to the update', { version: ready, error: describeError(error) });
      }
    },
    removeOldVersions: async () => void (await locked(removeOldVersions)),
  };
}
