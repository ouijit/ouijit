#!/usr/bin/env node
/**
 * The archive the install script and the Linux updater install from, and the
 * manifest they check it against, made from a packaged folder.
 *
 * Usage: node scripts/pack-linux-archive.mjs <packaged folder> <dest dir> <version>
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { IDENTITY, assetName } from '../src/appIdentities.mjs';

/** Returns the archive and the manifest, in that order. */
export function packLinuxArchive(packaged, dest, { identity, arch, version, level = '-6' }) {
  fs.mkdirSync(dest, { recursive: true });
  const archive = path.join(dest, assetName(identity, 'linux', arch, 'tar.xz'));
  const manifest = path.join(dest, assetName(identity, 'linux', arch, 'manifest'));
  fs.rmSync(manifest, { force: true });
  const packed = spawnSync(
    'tar',
    [
      '--sort=name',
      '--owner=0',
      '--group=0',
      '--numeric-owner',
      '-cJf',
      archive,
      '-C',
      path.dirname(packaged),
      path.basename(packaged),
    ],
    { stdio: 'inherit', env: { ...process.env, XZ_OPT: `${level} -T0` } },
  );
  if (packed.status !== 0) throw new Error(`tar could not pack ${packaged}: ${packed.error ?? packed.status}`);
  const lines = {
    version,
    archive: path.basename(archive),
    size: fs.statSync(archive).size,
    sha256: createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
  };
  fs.writeFileSync(
    manifest,
    Object.entries(lines)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  );
  return [archive, manifest];
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  const [packaged, dest, version] = process.argv.slice(2);
  if (!version) {
    console.error('usage: pack-linux-archive.mjs <packaged folder> <dest dir> <version>');
    process.exit(2);
  }
  for (const file of packLinuxArchive(path.resolve(packaged), dest, { identity: IDENTITY, arch: 'x64', version }))
    console.log(file);
}
