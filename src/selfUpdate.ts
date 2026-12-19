/**
 * Updating a Linux install laid out by the install script:
 *
 *   <root>/versions/<version>/   an unpacked release
 *   <root>/current -> versions/<version>
 *
 * with <root> at ${XDG_DATA_HOME:-~/.local/share}/ouijit. The launcher and the
 * .desktop entry reach the app only through `current`, so swapping that link is
 * the whole update. Shared by `ouijit update` and the app's updater, so it uses
 * Node alone: no Electron here.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { REPO_URL } from './constants/links';
import { realLocation, relativeWithin } from './utils/pathSafety';
import { semverGt } from './utils/semver';

const INSTALL_SCRIPT = 'curl -fsSL https://ouijit.com/install.sh | sh';
const RELEASES_PAGE = `${REPO_URL}/releases/latest`;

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
  managed: true;
  root: string;
  current: string;
  running: string;
}

export type Install = ManagedInstall | { managed: false; reason: string };

interface UpdateCheck {
  current: string;
  latest: string;
  url: string;
  available: boolean;
}

function installRoot(): string {
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(data, 'ouijit');
}

/**
 * Whether the Ouijit at `selfPath` (the running CLI file or the app's path) is
 * one this module manages, and if not, what its owner should do instead.
 */
export function findInstall(
  selfPath: string,
  { root = installRoot(), platform = process.platform }: { root?: string; platform?: NodeJS.Platform } = {},
): Install {
  if (platform === 'darwin') {
    return {
      managed: false,
      reason: 'On macOS, Ouijit updates itself: open the app, and it offers to restart once an update has downloaded.',
    };
  }
  if (platform !== 'linux') {
    return { managed: false, reason: `ouijit update only manages Linux installs, not ${platform}.` };
  }

  const self = realLocation(path.resolve(selfPath));
  const rel = relativeWithin(path.join(root, 'versions'), self);

  if (!rel) {
    const where = path.dirname(self);
    if (/^\/(usr|opt)\//.test(self)) {
      return {
        managed: false,
        reason:
          `This Ouijit is at ${where}, installed from a package. Update it the way it was installed: ` +
          `download the latest .deb from ${RELEASES_PAGE} and run sudo apt install ./ouijit-linux-x64.deb, ` +
          `or switch to an install ouijit update manages with: ${INSTALL_SCRIPT}`,
      };
    }
    return {
      managed: false,
      reason: `This Ouijit at ${where} was not installed by the install script, so ouijit update does not manage it. Install one it does with: ${INSTALL_SCRIPT}`,
    };
  }

  const link = readCurrentLink(root);
  if (!link) {
    return {
      managed: false,
      reason: `${path.join(root, 'current')} is missing, so the install is incomplete. Reinstall with: ${INSTALL_SCRIPT}`,
    };
  }
  return { managed: true, root, current: link, running: rel.split(path.sep)[0] };
}

function readCurrentLink(root: string): string | null {
  try {
    return path.basename(fs.readlinkSync(path.join(root, 'current')));
  } catch {
    return null;
  }
}

/** The version `current` points at now, which an update since `findInstall` moves. */
export function installedVersion(root: string): string | null {
  return readCurrentLink(root);
}

function request(source: ReleaseSource, url: string, headers: Record<string, string> = {}): Promise<Response> {
  return (source.fetch ?? fetch)(url, { headers: { 'User-Agent': 'ouijit-updater', ...headers } });
}

export async function fetchLatestRelease(source: ReleaseSource = GITHUB_RELEASES): Promise<Release> {
  const response = await request(source, `${source.api}/releases/latest`, {
    Accept: 'application/vnd.github.v3+json',
  });
  if (!response.ok) throw new Error(`Looking up the latest release failed (HTTP ${response.status})`);
  const release = (await response.json()) as { tag_name: string; html_url: string };
  return { version: release.tag_name.replace(/^v/, ''), url: release.html_url };
}

export async function checkForUpdate(
  install: ManagedInstall,
  source: ReleaseSource = GITHUB_RELEASES,
): Promise<UpdateCheck> {
  const latest = await fetchLatestRelease(source);
  const current = installedVersion(install.root) ?? install.current;
  return { current, latest: latest.version, url: latest.url, available: semverGt(latest.version, current) };
}

export function linuxAsset(arch: string): string {
  return `ouijit-linux-${arch}.tar.gz`;
}

async function expectedChecksum(source: ReleaseSource, version: string, arch: string): Promise<string> {
  const asset = linuxAsset(arch);
  const response = await request(source, `${source.downloads}/v${version}/SHA256SUMS`);
  if (response.status === 404) {
    throw new Error(
      `Release ${version} publishes no SHA256SUMS, so ouijit update cannot verify it. Install it with: ${INSTALL_SCRIPT}`,
    );
  }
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
async function prune(root: string, keep: string[]): Promise<string[]> {
  const versionsDir = fs.realpathSync(path.join(root, 'versions'));
  const kept = new Set([...keep, ...versionsInUse(versionsDir)]);
  const pruned: string[] = [];
  for (const version of fs.readdirSync(versionsDir)) {
    // The install script stages into versions/.install-*.
    if (kept.has(version) || version.startsWith('.')) continue;
    await fs.promises.rm(path.join(versionsDir, version), { recursive: true, force: true });
    pruned.push(version);
  }
  return pruned;
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Quitting the app or killing the CLI mid-update skips `applyUpdate`'s own cleanup. */
async function removeAbandonedStaging(root: string): Promise<void> {
  for (const entry of fs.readdirSync(root)) {
    const pid = /^\.update-(\d+)-/.exec(entry)?.[1];
    if (!pid || isRunning(Number(pid))) continue;
    await fs.promises.rm(path.join(root, entry), { recursive: true, force: true });
  }
}

interface Applied {
  from: string;
  to: string;
  pruned: string[];
}

export async function applyUpdate(
  install: ManagedInstall,
  version: string,
  {
    source = GITHUB_RELEASES,
    arch = process.arch,
    onProgress = () => {},
  }: { source?: ReleaseSource; arch?: string; onProgress?: (message: string) => void } = {},
): Promise<Applied> {
  const { root } = install;
  const from = installedVersion(root) ?? install.current;
  const asset = linuxAsset(arch);
  const dest = path.join(root, 'versions', version);

  await removeAbandonedStaging(root);
  // In the install root, so the final rename stays on one filesystem.
  const staging = fs.mkdtempSync(path.join(root, `.update-${process.pid}-`));
  try {
    // A version directory only ever appears whole, by rename, so one already
    // there was installed by a concurrent update or an interrupted one.
    if (!fs.existsSync(dest)) {
      onProgress(`Downloading Ouijit ${version}`);
      const archive = path.join(staging, asset);
      await downloadVerified(source, version, arch, archive);
      onProgress('Checksum verified, unpacking');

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
        // A concurrent update can install the same version during the download.
        if (!fs.existsSync(dest)) throw error;
      }
    }

    const link = path.join(staging, 'current');
    fs.symlinkSync(path.join('versions', version), link);
    fs.renameSync(link, path.join(root, 'current'));
    onProgress(`Switched to Ouijit ${version}`);
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }

  const pruned = await prune(root, [version, from, install.running]);
  return { from, to: version, pruned };
}
