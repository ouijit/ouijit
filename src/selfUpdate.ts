/**
 * Updating a Linux install laid out by the install script:
 *
 *   <root>/versions/<version>/   an unpacked release
 *   <root>/current -> versions/<version>
 *
 * The launcher and the .desktop entry reach the app only through `current`, so
 * swapping that link is the whole update.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { REPO_URL } from './constants/links';
import { realLocation, relativeWithin } from './utils/pathSafety';

export interface ReleaseSource {
  /** GitHub's REST base for the repo, answering `/releases/latest`. */
  api: string;
  /** Where `<base>/v<version>/<asset>` downloads from. */
  downloads: string;
  fetch?: typeof fetch;
}

export const GITHUB_RELEASES: ReleaseSource = {
  api: 'https://api.github.com/repos/ouijit/ouijit',
  downloads: `${REPO_URL}/releases/download`,
};

export interface Release {
  version: string;
  url: string;
}

export interface ManagedInstall {
  root: string;
  /** The version this process runs, which `current` may have moved past. */
  running: string;
}

/** The install script's install that the app at `appPath` runs from, or null for any other kind. */
export function findInstall(appPath: string): ManagedInstall | null {
  const versionDir = path.resolve(realLocation(appPath), '..', '..');
  const versions = path.dirname(versionDir);
  const root = path.dirname(versions);
  if (path.basename(versions) !== 'versions' || !installedVersion(root)) return null;
  return { root, running: path.basename(versionDir) };
}

/** The version `current` points at. */
export function installedVersion(root: string): string | null {
  try {
    const target = fs.readlinkSync(path.join(root, 'current'));
    return path.dirname(target) === 'versions' ? path.basename(target) : null;
  } catch {
    return null;
  }
}

function request(source: ReleaseSource, url: string, headers: Record<string, string> = {}): Promise<Response> {
  return (source.fetch ?? fetch)(url, { headers: { 'User-Agent': 'ouijit-updater', ...headers } });
}

export async function fetchLatestRelease(source: ReleaseSource): Promise<Release> {
  const response = await request(source, `${source.api}/releases/latest`, {
    Accept: 'application/vnd.github.v3+json',
  });
  if (!response.ok) throw new Error(`Looking up the latest release failed (HTTP ${response.status})`);
  const release = (await response.json()) as { tag_name: string; html_url: string };
  return { version: release.tag_name.replace(/^v/, ''), url: release.html_url };
}

export function linuxAsset(arch: string): string {
  return `ouijit-linux-${arch}.tar.gz`;
}

async function expectedChecksum(source: ReleaseSource, version: string, arch: string): Promise<string> {
  const asset = linuxAsset(arch);
  const response = await request(source, `${source.downloads}/v${version}/SHA256SUMS`);
  if (!response.ok) throw new Error(`Downloading SHA256SUMS for ${version} failed (HTTP ${response.status})`);
  const sums = await response.text();
  for (const line of sums.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (match && match[2] === asset) return match[1].toLowerCase();
  }
  throw new Error(`Release ${version} has no ${asset}, so there is no Linux ${arch} build of it to install`);
}

async function downloadVerified(source: ReleaseSource, version: string, arch: string, dest: string): Promise<void> {
  const asset = linuxAsset(arch);
  const expected = await expectedChecksum(source, version, arch);
  const url = `${source.downloads}/v${version}/${asset}`;
  const response = await request(source, url);
  if (!response.ok || !response.body) throw new Error(`Downloading ${url} failed (HTTP ${response.status})`);
  const hash = createHash('sha256');
  const hashing = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
    hashing,
    fs.createWriteStream(dest),
  );
  const actual = hash.digest('hex');
  if (actual !== expected) {
    throw new Error(`${asset} failed its checksum (expected ${expected}, got ${actual}), so nothing was installed`);
  }
}

/** Versions whose files a running process has open as its executable. */
function versionsInUse(versionsDir: string): Set<string> {
  const inUse = new Set<string>();
  let pids: string[];
  try {
    pids = fs.readdirSync('/proc').filter((entry) => /^\d+$/.test(entry));
  } catch {
    return inUse;
  }
  for (const pid of pids) {
    let exe: string;
    try {
      exe = fs.readlinkSync(`/proc/${pid}/exe`);
    } catch {
      continue;
    }
    const rel = relativeWithin(versionsDir, exe);
    if (rel) inUse.add(rel.split(path.sep)[0]);
  }
  return inUse;
}

/**
 * Deletes every version but `current`, the one it replaced, and any a running
 * process is using: an app still open on an older version loads files from
 * its own directory long after it starts.
 */
async function prune(root: string, keep: (string | null)[]): Promise<void> {
  const versionsDir = fs.realpathSync(path.join(root, 'versions'));
  const kept = new Set([...keep, ...versionsInUse(versionsDir)]);
  for (const version of fs.readdirSync(versionsDir)) {
    // The install script stages into versions/.install-*.
    if (kept.has(version) || version.startsWith('.')) continue;
    await fs.promises.rm(path.join(versionsDir, version), { recursive: true, force: true });
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Quitting the app mid-update skips `applyUpdate`'s own cleanup. */
async function removeAbandonedStaging(root: string): Promise<void> {
  for (const entry of fs.readdirSync(root)) {
    const pid = /^\.update-(\d+)-/.exec(entry)?.[1];
    if (!pid || isRunning(Number(pid))) continue;
    await fs.promises.rm(path.join(root, entry), { recursive: true, force: true });
  }
}

export async function applyUpdate(
  install: ManagedInstall,
  version: string,
  source: ReleaseSource,
  arch: string = process.arch,
): Promise<void> {
  const { root } = install;
  const from = installedVersion(root);
  const asset = linuxAsset(arch);
  const dest = path.join(root, 'versions', version);

  await removeAbandonedStaging(root);
  // In the install root, so the final rename stays on one filesystem.
  const staging = fs.mkdtempSync(path.join(root, `.update-${process.pid}-`));
  try {
    // A version directory only ever appears whole, by rename, so one already
    // there was installed by the install script, another window's update or an interrupted one.
    if (!fs.existsSync(dest)) {
      const archive = path.join(staging, asset);
      await downloadVerified(source, version, arch, archive);

      const unpacked = path.join(staging, 'unpacked');
      fs.mkdirSync(unpacked);
      await promisify(execFile)('tar', ['-xzf', archive, '-C', unpacked]);
      const app = path.join(unpacked, `ouijit-linux-${arch}`);
      if (!fs.existsSync(path.join(app, 'ouijit'))) {
        throw new Error(`${asset} does not hold ouijit-linux-${arch}/ouijit, so nothing was installed`);
      }
      try {
        fs.renameSync(app, dest);
      } catch (error) {
        // The install script can install the same version during the download.
        if (!fs.existsSync(dest)) throw error;
      }
    }

    const link = path.join(staging, 'current');
    fs.symlinkSync(path.join('versions', version), link);
    fs.renameSync(link, path.join(root, 'current'));
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }

  await prune(root, [version, from, install.running]);
}
