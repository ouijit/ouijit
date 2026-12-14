/**
 * ouid runs as the app's own binary, so to macOS it is a running Ouijit:
 * with the window gone, a Dock click activates ouid rather than launching
 * the app, and the Dock's Quit sends ouid a Quit Apple Event. ouid answers
 * for the app it is mistaken for, and quits only with the system.
 */

import { execFileSync, spawn } from 'node:child_process';
import { app, powerMonitor } from 'electron';
import { getLogger } from '../logger';
import { typedPush } from '../ipc/helpers';
import { exitBecause } from './main';

function windowAppRunning(): boolean {
  const ps = execFileSync('ps', ['-Ao', 'command='], { encoding: 'utf8' });
  return ps.split('\n').some((line) => {
    const command = line.trim();
    return (command === process.execPath || command.startsWith(`${process.execPath} `)) && !command.includes('--ouid');
  });
}

function showTheApp(): void {
  const log = getLogger().scope('ouid');
  if (windowAppRunning()) {
    log.info('activated as the app; asking the app to show its window');
    typedPush('app:show');
    return;
  }
  const bundle = process.execPath.slice(0, process.execPath.indexOf('.app/') + '.app'.length);
  log.info('activated as the app; launching it', { bundle });
  spawn('/usr/bin/open', ['-n', bundle], { detached: true, stdio: 'ignore' }).unref();
}

export function standInForTheApp(): void {
  if (process.platform !== 'darwin' || !app.isPackaged) return;
  let systemEnding = false;
  powerMonitor.on('shutdown', () => {
    systemEnding = true;
  });
  app.on('before-quit', (event) => {
    const log = getLogger().scope('ouid');
    if (systemEnding) {
      exitBecause('the system is logging out or shutting down');
      return;
    }
    event.preventDefault();
    log.info('refused a request to quit: it was meant for the app');
  });
  app.on('activate', showTheApp);
}
