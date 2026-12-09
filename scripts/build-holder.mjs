/**
 * Compile the terminal holder (src/ouid/holder.c) into resources/bin, where
 * resolveBundledBinary finds it in dev and tests. Packaged builds compile it
 * again in forge's afterCopy, for the target's architectures.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** @param {string} outfile @param {{ arches?: string[] }} [options] */
export function buildHolder(outfile, { arches = [] } = {}) {
  const source = path.resolve(import.meta.dirname, '../src/ouid/holder.c');
  try {
    if (statSync(outfile).mtimeMs >= statSync(source).mtimeMs && arches.length === 0) return outfile;
  } catch {
    // not built yet
  }
  mkdirSync(path.dirname(outfile), { recursive: true });
  const archFlags = arches.flatMap((arch) => ['-arch', arch]);
  const libs = process.platform === 'linux' ? ['-lutil'] : [];
  execFileSync('cc', ['-O2', '-Wall', '-Wextra', ...archFlags, '-o', outfile, source, ...libs], { stdio: 'inherit' });
  return outfile;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Built ${buildHolder(path.resolve(import.meta.dirname, '../resources/bin/ouijit-holder'))}`);
}
