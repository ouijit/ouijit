/**
 * Compile the terminal holder (src/ouid/holder.c) into resources/bin, where
 * resolveBundledBinary finds it in dev and tests. Packaged builds compile it
 * again in forge's afterCopy, for the target's architectures.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Read by macOS for the privacy prompts of what runs in a terminal, the holder
// being responsible for its programs (see disclaim in holder.c).
const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.ouijit.holder</string>
  <key>CFBundleName</key><string>Ouijit</string>
  <key>NSMicrophoneUsageDescription</key><string>Allows programs run in Ouijit terminals to use the microphone.</string>
  <key>NSCameraUsageDescription</key><string>Allows programs run in Ouijit terminals to use the camera.</string>
</dict>
</plist>
`;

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
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'ouijit-holder-'));
  try {
    let extra = ['-lutil'];
    if (process.platform === 'darwin') {
      const plist = path.join(scratch, 'Info.plist');
      writeFileSync(plist, INFO_PLIST);
      extra = ['-sectcreate', '__TEXT', '__info_plist', plist];
    }
    execFileSync('cc', ['-O2', '-Wall', '-Wextra', ...archFlags, '-o', outfile, source, ...extra], {
      stdio: 'inherit',
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return outfile;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(`Built ${buildHolder(path.resolve(import.meta.dirname, '../resources/bin/ouijit-holder'))}`);
}
