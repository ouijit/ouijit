/**
 * Compile the terminal holder (src/ouid/holder.c) into resources/bin, where
 * resolveBundledBinary finds it in dev and tests. Packaged builds compile it
 * again in forge's afterCopy, for the target's architectures.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * On macOS for both architectures, so the one holder also serves a Mac of
 * either kind reached over SSH.
 *
 * @param {string} outfile @param {{ force?: boolean }} [options]
 */
export function buildHolder(outfile, { force = false } = {}) {
  const source = path.resolve(import.meta.dirname, '../src/ouid/holder.c');
  try {
    const built = statSync(outfile).mtimeMs;
    const fresh = built >= statSync(source).mtimeMs && built >= statSync(import.meta.filename).mtimeMs;
    if (fresh && !force) return outfile;
  } catch {
    // not built yet
  }
  mkdirSync(path.dirname(outfile), { recursive: true });
  const archFlags = process.platform === 'darwin' ? ['-arch', 'arm64', '-arch', 'x86_64'] : [];
  const extra = process.platform === 'darwin' ? [] : ['-lutil'];
  execFileSync('cc', ['-O2', '-Wall', '-Wextra', ...archFlags, '-o', outfile, source, ...extra], { stdio: 'inherit' });
  return outfile;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Built ${buildHolder(path.resolve(import.meta.dirname, '../resources/bin/ouijit-holder'))}`);
}
