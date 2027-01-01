import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import type * as net from 'node:net';
import * as path from 'node:path';
import { getLogger } from '../logger';
import { getUserDataPath } from '../paths';
import { localLabel, loginAgentPath } from './launch';
import { areGone, installDir, ownerFile, owners } from './localInstall';

/**
 * The resources of the app that last ran this ouid. Deleting the app, or
 * putting back one from before ouid, leaves none named `ouid`, and nothing that
 * will ever connect again: ouid would otherwise run, holding its terminals,
 * until logout, and launchd start it again at login.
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
    fs.writeFileSync(`${file}.new`, [...new Set([...owners(userData), resources])].map((line) => `${line}\n`).join(''));
    fs.renameSync(`${file}.new`, file);
  } catch (error) {
    getLogger()
      .scope('ouid')
      .warn('could not write down its app', { error: String(error) });
  }
}

/** On Linux several copies of the app can use one ouid, and one of them being deleted leaves it to the rest. */
function ownerGone(): boolean {
  if (!ownerResources) return false;
  return areGone([ownerResources, ...owners(getUserDataPath())]);
}

const IDLE_MS = 10 * 60_000;

/** Retires at once for the app at `resources`, the one client connected, unless another app that is still there has used it. */
export let retireFor: (resources: string) => Promise<boolean> = () => Promise.resolve(false);

/**
 * Retires once its app is gone and no client has been connected for `idleMs`.
 * `retire` stops taking connections before it returns.
 */
export function watchOwner(server: net.Server, retire: (reason: string) => void, idleMs = IDLE_MS): void {
  retireFor = (resources) =>
    new Promise((resolve) =>
      server.getConnections((error, connected) => {
        const others = [ownerResources ?? resources, ...owners(getUserDataPath())].filter((dir) => dir !== resources);
        const unused = !error && connected === 1 && areGone(others);
        resolve(unused);
        if (unused) retire(`its app at ${resources} is being uninstalled`);
      }),
    );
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
