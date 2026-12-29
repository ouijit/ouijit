import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import type * as net from 'node:net';
import * as path from 'node:path';
import { getLogger } from '../logger';
import { getUserDataPath } from '../paths';
import { localLabel, loginAgentPath } from './launch';
import { installDir, ownerFile } from './localInstall';

/**
 * The resources of the app that runs this ouid. Deleting the app, or putting
 * back one from before ouid, leaves none named `ouid`, and nothing that will
 * ever connect again: ouid would otherwise run, holding its terminals, until
 * logout, and launchd start it again at login.
 */
let ownerResources: string | undefined;

/**
 * A quarantined app macOS runs from a randomised copy (App Translocation), or
 * one opened from a mounted disk image, has a path that goes away when it
 * quits while the app itself is still there.
 */
function vanishesOnQuit(resources: string): boolean {
  return resources.includes('/AppTranslocation/') || resources.startsWith('/Volumes/');
}

export function setOwner(resources: string | undefined, userData = getUserDataPath()): void {
  if (!resources || vanishesOnQuit(resources)) return;
  ownerResources = resources;
  const file = ownerFile(userData);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.new`, `${resources}\n`);
    fs.renameSync(`${file}.new`, file);
  } catch (error) {
    getLogger()
      .scope('ouid')
      .warn('could not write down its app', { error: String(error) });
  }
}

function ownerGone(): boolean {
  return !!ownerResources && !fs.existsSync(path.join(ownerResources, 'ouid'));
}

const IDLE_MS = 10 * 60_000;

/** Retires once its app is gone and no client has been connected for `idleMs`. */
export function watchOwner(server: net.Server, retire: (reason: string) => void, idleMs = IDLE_MS): void {
  let lastSeen = Date.now();
  server.on('connection', (socket) => {
    lastSeen = Date.now();
    socket.once('close', () => (lastSeen = Date.now()));
  });
  setInterval(
    () =>
      server.getConnections((error, connected) => {
        if (error || connected) return void (lastSeen = Date.now());
        if (!ownerGone() || Date.now() - lastSeen < idleMs) return;
        retire(`its app at ${ownerResources} no longer runs a server`);
      }),
    Math.min(idleMs, 60_000),
  ).unref();
}

/** What the app installed and started for it, gone; its user data stays. */
export function removeServer(userData: string): void {
  const label = localLabel(userData);
  fs.rmSync(installDir(userData), { recursive: true, force: true });
  fs.rmSync(ownerFile(userData), { force: true });
  fs.rmSync(path.join(userData, 'ouid', 'launchd', `${label}.plist`), { force: true });
  if (process.platform !== 'darwin') return;
  fs.rmSync(loginAgentPath(label), { force: true });
  // launchd ends this process with the job; it would otherwise start it again at login.
  spawn('/bin/launchctl', ['bootout', `gui/${process.getuid?.()}/${label}`], {
    detached: true,
    stdio: 'ignore',
  }).unref();
}
