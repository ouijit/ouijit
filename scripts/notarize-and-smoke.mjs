#!/usr/bin/env node
// Usage: node scripts/notarize-and-smoke.mjs <arch>
//
// Notarizes the DMG `npm run make` left in out/make and smoke tests the build
// while Apple works on it. Passes only when all of it does. The smoke tests get
// a copy of the DMG each: stapling the ticket writes to the file, and macOS
// attaches an image once.
//
// An unsigned build is not updated over itself, as ShipIt installs only signed ones.

import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { notarizeDMGs } from '../forge.dmg.ts';

const arch = process.argv[2];
const dmg = path.resolve(`out/make/dmg/${arch}/ouijit-darwin-${arch}.dmg`);
const zip = path.resolve(`out/make/zip/darwin/${arch}/ouijit-darwin-${arch}.zip`);
for (const file of [dmg, zip]) if (!fs.existsSync(file)) throw new Error(`Missing ${file}`);

const copies = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-dmg-'));
function copyOfDmg(name) {
  const copy = path.join(copies, name);
  fs.copyFileSync(dmg, copy, fs.constants.COPYFILE_FICLONE);
  return copy;
}

const update = process.env.SKIP_SIGN ? [] : [`--update=${zip}`];
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('APPLE_')));

function run(script, args, minutes) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, script), ...args], {
      env,
      stdio: 'inherit',
      timeout: minutes * 60_000,
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => (code === 0 ? resolve() : reject(new Error(`ended with ${code ?? signal}`))));
  });
}

async function timed(name, work) {
  const started = Date.now();
  await work.then(
    () => console.log(`${name}: passed in ${Math.round((Date.now() - started) / 1000)}s`),
    (error) => {
      console.error(`${name}: FAILED: ${error.message}`);
      process.exitCode = 1;
    },
  );
}

await Promise.all([
  timed('Notarize the DMG', notarizeDMGs([dmg])),
  timed('Smoke test the app', run('smoke-packaged.mjs', [copyOfDmg('app.dmg')], 10)),
  timed(
    'Smoke test ouid and an update',
    run('smoke-ouid.mjs', [copyOfDmg('ouid.dmg'), ...update, '--skip-keychain'], 8),
  ),
]);
fs.rmSync(copies, { recursive: true, force: true });
