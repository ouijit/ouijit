/**
 * `ouijit --check-install`: whether this copy of the app starts on this
 * computer, asked by the install script and the Linux updater of a version
 * they have not switched to yet. It leaves nothing in the user's home. Run it
 * with `--ozone-platform=headless`, which Chromium reads before this does, or it
 * needs a display, and with `TMPDIR` in a folder to delete afterwards, since
 * Chromium writes its data there until it has exited.
 */

import { app, BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describeError } from './utils/describeError';

const TIMEOUT_MS = 25_000;

/** What ouid runs, which it finds not executable only when a terminal opens. */
const OUID_PROGRAMS = ['node/bin/node', 'bin/ouijit-holder', 'bin/ouijit', 'bin/nono'];

function unusablePrograms(): string[] {
  return OUID_PROGRAMS.map((name) => path.join(process.resourcesPath, 'ouid', name)).filter((file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return false;
    } catch {
      return true;
    }
  });
}

async function rendererRuns(): Promise<void> {
  await app.whenReady();
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await window.loadURL('about:blank');
  if ((await window.webContents.executeJavaScript('6 * 7')) !== 42) throw new Error('its window did not run a page');
  window.destroy();
}

export function checkInstall(): void {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-check-'));
  app.setPath('userData', scratch);
  // The libraries Chromium loads keep caches under these.
  Object.assign(process.env, { HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_CACHE_HOME: scratch });
  app.disableHardwareAcceleration();
  app.on('window-all-closed', () => {});

  const finish = (error?: string) => {
    if (error) process.stderr.write(`${app.getName()} ${app.getVersion()} cannot run here: ${error}\n`);
    else process.stdout.write(`${app.getVersion()}\n`);
    app.exit(error ? 1 : 0);
  };
  setTimeout(() => finish(`it did not start within ${TIMEOUT_MS / 1000} seconds`), TIMEOUT_MS);
  const unusable = unusablePrograms();
  if (unusable.length) return finish(`not executable: ${unusable.join(', ')}`);
  rendererRuns().then(
    () => finish(),
    (error: unknown) => finish(describeError(error)),
  );
}
