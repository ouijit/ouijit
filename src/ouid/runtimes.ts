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
  const sums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
  const expected = sums
    .split('\n')
    .find((line) => line.trim().endsWith(` ${file}`))
    ?.split(/\s+/)[0];
  if (!expected) throw new Error(`No Node ${version} for ${flavor}`);
  const archive = await download(`${base}/${file}`);
  if (createHash('sha256').update(archive).digest('hex') !== expected) throw new Error(`${file} failed its checksum`);
  unpack(archive, dir, 1);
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

/** nono for the target at `version`, from its GitHub release. nono builds Linux for glibc only. */
export async function nonoFor(target: Target, version: string): Promise<string | null> {
  if (target.musl) return null;
  const triple = `${target.arch === 'x64' ? 'x86_64' : 'aarch64'}-${target.os === 'darwin' ? 'apple-darwin' : 'unknown-linux-gnu'}`;
  const dir = cacheDir(`nono-v${version}-${triple}`);
  const binary = path.join(dir, 'nono');
  if (fs.existsSync(binary)) return binary;
  const archive = await download(
    `https://github.com/nolabs-ai/nono/releases/download/v${version}/nono-v${version}-${triple}.tar.gz`,
  );
  unpack(archive, dir, 0);
  return binary;
}
