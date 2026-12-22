/**
 * What another machine needs to run ouid that this one may not have for its
 * system: Node itself, koffi's native half and nono. Each is fetched once from
 * where it is published, checked where the publisher gives a checksum, and
 * kept under ouid's own directory for the next machine like it.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getOuidDir } from '../paths';
import { makeCliExecutable } from './cliExecutable.mjs';
import nodeRuntime from './nodeRuntime.json';

export interface Target {
  os: 'darwin' | 'linux';
  arch: 'x64' | 'arm64';
  musl: boolean;
}

export function targetName(target: Target): string {
  return `${target.os}-${target.arch}${target.musl ? '-musl' : ''}`;
}

/** The target `uname -sm` and libc describe, or null for a system ouid does not run on. */
export function parseTarget(uname: string, libc: string): Target | null {
  const [system = '', machine = ''] = uname.trim().split(/\s+/);
  const os = system === 'Darwin' ? 'darwin' : system === 'Linux' ? 'linux' : null;
  const arch = /^(x86_64|amd64)$/.test(machine) ? 'x64' : /^(arm64|aarch64)$/.test(machine) ? 'arm64' : null;
  return os && arch ? { os, arch, musl: os === 'linux' && libc.trim() === 'musl' } : null;
}

export function localTarget(): Target {
  return { os: process.platform as Target['os'], arch: process.arch as Target['arch'], musl: false };
}

function cacheDir(name: string): string {
  return path.join(getOuidDir(), 'runtimes', name);
}

async function download(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Unpack a .tar.gz into `dest`, whole or not at all. */
function unpack(archive: Buffer, dest: string, strip: number): void {
  const staging = `${dest}.partial`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  execFileSync('tar', ['-xzf', '-', '-C', staging, `--strip-components=${strip}`], { input: archive });
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(staging, dest);
}

/** Node for the target, at the version this ouid runs on: the official build, checked against its SHASUMS256. */
export async function nodeFor(target: Target, version = process.versions.node): Promise<string> {
  const flavor = `${target.os}-${target.arch}${target.musl ? '-musl' : ''}`;
  const dir = cacheDir(`node-v${version}-${flavor}`);
  const binary = path.join(dir, 'bin', 'node');
  if (fs.existsSync(binary)) return binary;
  const base = target.musl
    ? `https://unofficial-builds.nodejs.org/download/release/v${version}`
    : `https://nodejs.org/dist/v${version}`;
  const file = `node-v${version}-${flavor}.tar.gz`;
  unpack(await verified(base, 'SHASUMS256.txt', file), dir, 1);
  return binary;
}

/** koffi's native package for the target, from npm, checked against the registry's integrity hash. */
export async function koffiFor(target: Target, version: string): Promise<string> {
  const name = `koffi-${target.os}-${target.arch}`;
  const dir = cacheDir(`${name}-${version}`);
  if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
  const registry = `https://registry.npmjs.org/@koromix/${name}`;
  const meta = JSON.parse((await download(`${registry}/${version}`)).toString('utf8')) as {
    dist: { tarball: string; integrity: string };
  };
  const archive = await download(meta.dist.tarball);
  const [algorithm, digest] = meta.dist.integrity.split('-');
  if (createHash(algorithm).update(archive).digest('base64') !== digest) throw new Error(`${name} failed its checksum`);
  unpack(archive, dir, 1);
  return dir;
}

/** The sha256 a release's checksum file gives for `file`. */
function checksumOf(sums: string, file: string): string | undefined {
  return sums
    .split('\n')
    .find((line) => line.trim().endsWith(` ${file}`))
    ?.split(/\s+/)[0];
}

async function verified(base: string, sumsFile: string, file: string): Promise<Buffer> {
  const expected = checksumOf((await download(`${base}/${sumsFile}`)).toString('utf8'), file);
  if (!expected) throw new Error(`No checksum published for ${file}`);
  const archive = await download(`${base}/${file}`);
  if (createHash('sha256').update(archive).digest('hex') !== expected) throw new Error(`${file} failed its checksum`);
  return archive;
}

/**
 * nono for the target at `version`, from its GitHub release, checked against
 * the release's SHA256SUMS. nono builds musl for x86_64 only.
 */
export async function nonoFor(target: Target, version: string): Promise<string> {
  if (target.musl && target.arch !== 'x64') throw new Error('nono has no build for musl on arm64');
  const libc = target.musl ? 'musl' : 'gnu';
  const triple = `${target.arch === 'x64' ? 'x86_64' : 'aarch64'}-${target.os === 'darwin' ? 'apple-darwin' : `unknown-linux-${libc}`}`;
  const dir = cacheDir(`nono-v${version}-${triple}`);
  const binary = path.join(dir, 'nono');
  if (fs.existsSync(binary)) return binary;
  const base = process.env.OUIJIT_NONO_RELEASES ?? 'https://github.com/nolabs-ai/nono/releases/download';
  unpack(await verified(`${base}/v${version}`, 'SHA256SUMS.txt', `nono-v${version}-${triple}.tar.gz`), dir, 0);
  return binary;
}

/**
 * The `ouijit` command for the target: its Node, at the version the blob was
 * made with, with the blob in it. One is kept per target, for the blob of this
 * build.
 */
export async function cliFor(target: Target, blob: string): Promise<string> {
  const made = createHash('sha256').update(fs.readFileSync(blob)).digest('hex').slice(0, 16);
  const prefix = `ouijit-${targetName(target)}-`;
  const binary = path.join(cacheDir(`${prefix}${made}`), 'ouijit');
  if (fs.existsSync(binary)) return binary;
  const runtimes = path.dirname(cacheDir(prefix));
  for (const older of fs.existsSync(runtimes) ? fs.readdirSync(runtimes) : []) {
    if (older.startsWith(prefix)) fs.rmSync(path.join(runtimes, older), { recursive: true, force: true });
  }
  await makeCliExecutable(await nodeFor(target, nodeRuntime.version), blob, binary, target.os);
  return binary;
}
