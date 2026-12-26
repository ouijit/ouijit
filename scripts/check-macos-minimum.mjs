#!/usr/bin/env node
// Usage: node scripts/check-macos-minimum.mjs <app>
//
// Fails if anything in a macOS build is made for a newer macOS than the app's
// Info.plist says it runs on. Every `npm run package` and `npm run make` runs it.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { machOFiles } from './build-ouid-payload.mjs';

/** The macOS each architecture in `file` needs, from either load command that says so. */
function macosNeeded(file) {
  const commands = execFileSync('vtool', ['-show-build', file], { encoding: 'utf8' });
  const found = commands.matchAll(/^\s*minos (\S+)|LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version (\S+)/gm);
  return [...found].map(([, minos, version]) => minos ?? version);
}

const isNewer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

export function checkMacosMinimum(app) {
  const plist = path.join(app, 'Contents', 'Info.plist');
  const minimum = execFileSync('plutil', ['-extract', 'LSMinimumSystemVersion', 'raw', plist], {
    encoding: 'utf8',
  }).trim();
  const files = machOFiles(app);
  if (files.length === 0) throw new Error(`Nothing to check in ${app}`);
  const problems = files.flatMap((file) => {
    const needed = macosNeeded(file);
    if (needed.length > 0 && !needed.some((version) => isNewer(version, minimum))) return [];
    return `  ${path.relative(app, file)}: ${needed.join(', ') || 'does not say'}`;
  });
  if (problems.length > 0) throw new Error(`Made for a newer macOS than the app's ${minimum}:\n${problems.join('\n')}`);
  console.log(`Everything in ${path.basename(app)} runs on macOS ${minimum}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    checkMacosMinimum(path.resolve(process.argv[2]));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
