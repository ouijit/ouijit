/** Updates on macOS, which Squirrel.Mac downloads, checks the signature of and installs. */

import { app, autoUpdater } from 'electron';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { getLogger } from '../logger';
import { assetOf, type InstallerEvents, type Outcome, type Release, type UpdateInstaller } from './installer';

const updaterLog = getLogger().scope('updater');

const zipOf = (release: Release) => assetOf(release, process.platform, 'zip')?.url;

/** Its events come from one app-wide autoUpdater, so this is made once. */
export function squirrelInstaller(events: InstallerEvents): UpdateInstaller {
  /**
   * The feed Squirrel reads a release from, served by this process in
   * update.electronjs.org's shape. That service skips every pre-release, so a
   * beta could not update through it, and serves any release not marked one, so
   * which release a build takes is decided in the updater's `takes` instead.
   */
  let offered: Release | null = null;
  let feedServer: Promise<http.Server> | null = null;

  async function releaseFeed(release: Release): Promise<string> {
    offered = release;
    feedServer ??= new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => {
        const zip = offered && zipOf(offered);
        if (request.url !== '/feed' || !offered || !zip) {
          response.writeHead(204).end();
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ url: zip, name: offered.version, notes: '' }));
      });
      server.unref();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    const { port } = (await feedServer).address() as AddressInfo;
    return `http://127.0.0.1:${port}/feed`;
  }

  /** Squirrel's check in progress: one at a time, since its events do not say which check they answer. */
  let inFlight: Promise<Outcome> | null = null;
  let settle: ((outcome: Outcome) => void) | null = null;
  /** Squirrel has found an update for the check in progress and is downloading it. */
  let downloading = false;
  /** Restart was chosen and Squirrel is installing: an error now is the install failing. */
  let installing = false;

  function askSquirrel(feed: string): Promise<Outcome> {
    if (inFlight) return inFlight;
    inFlight = new Promise((resolve) => (settle = resolve));
    autoUpdater.setFeedURL({
      url: feed,
      headers: { 'User-Agent': `${app.getName()}/${app.getVersion()} (${process.platform}: ${process.arch})` },
    });
    autoUpdater.checkForUpdates();
    return inFlight;
  }

  function settleSquirrel(outcome: Outcome): void {
    const done = settle;
    inFlight = null;
    settle = null;
    downloading = false;
    done?.(outcome);
  }

  function installFailed(error: Error): void {
    installing = false;
    events.installFailed(error);
  }

  autoUpdater.on('error', (error) => {
    updaterLog.warn('updater error', { error: error.message });
    if (installing) return installFailed(error);
    settleSquirrel({ kind: 'error' });
  });
  autoUpdater.on('update-available', () => {
    updaterLog.info('update available, downloading');
    downloading = true;
    events.downloading();
  });
  autoUpdater.on('update-not-available', () => {
    updaterLog.info('no update available');
    settleSquirrel({ kind: 'none' });
  });
  autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
    const version = releaseName ? releaseName.replace(/^v/, '') : null;
    updaterLog.info('update downloaded', { version });
    events.downloaded(version);
    settleSquirrel({ kind: 'downloaded', version });
  });

  return {
    takes: (release) => !!zipOf(release),
    async download(source) {
      if ('feed' in source) return askSquirrel(source.feed);
      updaterLog.info('asking Squirrel for an update', { version: source.release.version });
      return askSquirrel(await releaseFeed(source.release));
    },
    get downloading() {
      return downloading;
    },
    giveUp() {
      updaterLog.warn('Squirrel did not answer in time');
      settleSquirrel({ kind: 'error' });
    },
    prepareRestart: () => null,
    restart() {
      installing = true;
      try {
        autoUpdater.quitAndInstall();
      } catch (error) {
        installFailed(error instanceof Error ? error : new Error(String(error)));
      }
    },
    close() {
      feedServer?.then(
        (server) => server.close(),
        () => undefined,
      );
      feedServer = null;
      offered = null;
    },
    removeOldVersions: async () => {},
  };
}
