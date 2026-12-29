/**
 * Updates for a copy the install script made. A version is downloaded and
 * checked beside the running one, and window.ts opens it once every window of
 * the older one has quit.
 *
 * `website/public/install.sh` works on the same folder, so what either writes
 * there the other has to understand.
 */

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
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
import {
  currentFolder,
  forget,
  installLock,
  isChecked,
  markChecked,
  recordedNames,
  remember,
  versionFolder,
} from './record';
import type { InstallWindow } from './window';

const execFileAsync = promisify(execFile);
const linuxLog = getLogger().scope('updater:linux');

const ARCHIVE = assetName(IDENTITY, 'linux', process.arch, 'tar.xz');
const STAGING = '.staging-';
const START_CHECK_MS = 30_000;
/** A download that receives nothing for this long has failed. */
const STALLED_MS = 60_000;
const PROGRESS_MS = 5000;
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
  window: InstallWindow;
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

export function linuxInstaller(options: LinuxInstallOptions, events: InstallerEvents): UpdateInstaller {
  const { root, window } = options;
  const folderOf = (version: string) =>
    recordedNames(root, 'versions').find((name) => name.split('+')[0] === version && isChecked(root, name));

  let inFlight: Promise<Outcome> | null = null;
  let abort: AbortController | null = null;
  let lastWork: Promise<unknown> = Promise.resolve();

  /** False, with `work` not run, while another process has the lock. This one's own work waits its turn. */
  function locked(work: () => Promise<void>): Promise<boolean> {
    const run = async () => {
      const lock = installLock(root);
      if (!lock.take('alone')) return false;
      try {
        await work();
      } finally {
        lock.release();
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
  async function startCheck(folder: string, version: string, staging: string): Promise<void> {
    const scratch = path.join(staging, 'check');
    fs.mkdirSync(scratch);
    const executable = path.join(folder, IDENTITY.slug);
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

  async function removeUnused(name: string): Promise<void> {
    if (name === currentFolder(root) || name === window.folder) return;
    if ((await usersOf(versionFolder(root, name))).length) return;
    linuxLog.info('removing a version', { name });
    await remove('versions', name);
  }

  async function remove(list: 'versions' | 'staging', name: string): Promise<void> {
    // Read again for each one, as what is there can have been replaced meanwhile.
    if (!recordedNames(root, list).includes(name)) return;
    const folder = list === 'versions' ? versionFolder(root, name) : path.join(root, name);
    await fs.promises.rm(folder, { recursive: true, force: true });
    forget(root, list, name);
  }

  /** What an install or update that was cut off left, going by the record. With the lock. */
  async function clearLeftovers(): Promise<void> {
    for (const name of recordedNames(root, 'staging')) await remove('staging', name);
    for (const name of recordedNames(root, 'versions')) if (!isChecked(root, name)) await removeUnused(name);
  }

  /** As the script names one, which `compareVersions` puts after the one it is installed beside. */
  function freeFolder(version: string): string {
    for (let n = 1; ; n++) {
      const name = n === 1 ? version : `${version}+${n}`;
      if (!fs.lstatSync(versionFolder(root, name), { throwIfNoEntry: false })) return name;
    }
  }

  async function install(release: Release, control: AbortController): Promise<void> {
    const { version } = release;
    const asset = (extension: string) => assetOf(release, 'linux', extension)!.url;
    const manifest = parseManifest(await text(read(asset('manifest'), control)), version);

    const { bavail, bsize } = await fs.promises.statfs(root);
    // The archive, and what it unpacks to at a bit over three times its size.
    const need = manifest.size * 5;
    if (bavail * bsize < need) throw new UpdateError(`it needs ${Math.ceil(need / 1e6)} MB free in ${root}`, true);

    await clearLeftovers();
    const name = `${STAGING}${randomBytes(6).toString('hex')}`;
    const staging = path.join(root, name);
    remember(root, 'staging', name);
    fs.mkdirSync(staging);
    try {
      const archive = path.join(staging, ARCHIVE);
      await downloadArchive(asset('tar.xz'), manifest, archive, control);
      const unpacked = path.join(staging, 'app');
      fs.mkdirSync(unpacked);
      await execFileAsync('tar', ['-xJpf', archive, '-C', unpacked, '--strip-components=1']);
      fs.rmSync(archive);
      const folder = freeFolder(version);
      remember(root, 'versions', folder);
      fs.renameSync(unpacked, versionFolder(root, folder));
      await startCheck(versionFolder(root, folder), version, staging);
      markChecked(root, folder);
    } finally {
      await clearLeftovers();
    }
  }

  async function prepare(release: Release, control: AbortController): Promise<Outcome> {
    const { version } = release;
    try {
      if (!folderOf(version)) {
        const ran = await locked(async () => {
          // The script may have added it since.
          if (!folderOf(version)) await install(release, control);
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
    events.downloaded(version);
    return { kind: 'downloaded', version };
  }

  async function removeOldVersions(): Promise<void> {
    await clearLeftovers();
    for (const name of recordedNames(root, 'versions')) if (semverGt(window.folder, name)) await removeUnused(name);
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
    prepareRestart: () => (window.leave() ? null : 'Ouijit is open more than once. Quit the others, then try again'),
    async restart() {
      abort?.abort();
      await lastWork.catch(() => undefined);
      try {
        window.switchToNewest();
        options.relaunch(path.join(root, 'current', IDENTITY.slug));
      } catch (error) {
        window.stay();
        events.installFailed(error instanceof Error ? error : new Error(String(error)));
      }
    },
    close: () => abort?.abort(),
    removeOldVersions: async () => void (await locked(removeOldVersions)),
  };
}
