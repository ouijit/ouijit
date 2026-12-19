import path from 'node:path';
import { app, autoUpdater, BrowserWindow, dialog, net } from 'electron';
import { getLogger } from './logger';
import { typedPush } from './ipc/helpers';
import { getGlobalSetting, setGlobalSetting } from './db';
import { describeError } from './utils/describeError';
import { semverGt } from './utils/semver';
import {
  applyUpdate,
  fetchLatestRelease as fetchSelfUpdateRelease,
  findInstall,
  GITHUB_RELEASES,
  installedVersion,
  type ManagedInstall,
  type Release,
  type ReleaseSource,
} from './selfUpdate';

const updaterLog = getLogger().scope('updater');

const REPO = 'ouijit/ouijit';
const CHECK_INTERVAL = 60 * 60 * 1000;

let updateIntervalId: ReturnType<typeof setInterval> | null = null;

const releaseSource: ReleaseSource = { ...GITHUB_RELEASES, fetch: (input, init) => net.fetch(String(input), init) };

async function fetchLatestRelease(): Promise<Release | null> {
  try {
    return await fetchSelfUpdateRelease(releaseSource);
  } catch (error) {
    updaterLog.warn('release lookup failed', { error: describeError(error) });
    return null;
  }
}

/**
 * Squirrel.Mac re-downloads the whole ~100MB zip on every checkForUpdates and
 * keeps no record of what it already fetched, so an unguarded hourly check
 * re-fetches the same update for as long as the app stays open. Reading
 * GitHub's latest release costs a few KB, so it gates the expensive call: only
 * ask Squirrel for a version not asked for before. The cost is that a failed
 * download waits for the next launch.
 */
let requestedVersion: string | null = null;

async function checkForMacUpdate(): Promise<void> {
  const latest = await fetchLatestRelease();
  if (!latest) return;
  if (requestedVersion && !semverGt(latest.version, requestedVersion)) return;

  requestedVersion = latest.version;
  updaterLog.info('asking Squirrel for an update', { version: latest.version });
  autoUpdater.checkForUpdates();
}

function promptRestart(version: string | null, restart: () => void): void {
  dialog
    .showMessageBox({
      type: 'info',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update Ready',
      message: version ? `Ouijit ${version} is ready to install` : 'A new version is ready to install',
      detail: 'Restart to finish updating.',
    })
    .then(({ response }) => {
      if (response === 0) restart();
    })
    .catch((error: unknown) => {
      updaterLog.warn('restart prompt failed', {
        error: describeError(error),
      });
    });
}

function initMacUpdater(): void {
  const feedURL = `https://update.electronjs.org/${REPO}/${process.platform}-${process.arch}/${app.getVersion()}`;

  autoUpdater.setFeedURL({
    url: feedURL,
    headers: { 'User-Agent': `${app.getName()}/${app.getVersion()} (${process.platform}: ${process.arch})` },
  });

  autoUpdater.on('error', (error) => {
    updaterLog.warn('updater error', { error: error.message });
  });
  autoUpdater.on('update-available', () => {
    updaterLog.info('update available, downloading');
  });
  autoUpdater.on('update-not-available', () => {
    updaterLog.info('no update available');
  });
  autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
    const version = releaseName ? releaseName.replace(/^v/, '') : null;
    updaterLog.info('update downloaded', { version });
    promptRestart(version, () => autoUpdater.quitAndInstall());
  });

  const check = () => checkForMacUpdate();
  check();
  updateIntervalId = setInterval(check, CHECK_INTERVAL);
  updaterLog.info('macOS auto-updater initialized', { feedURL });
}

let lastNotifiedVersion: string | null = null;

export async function checkForLinuxUpdate(mainWindow: BrowserWindow): Promise<void> {
  const install = findInstall(app.getAppPath());
  if (install.managed) return updateManagedInstall(install);

  const release = await fetchLatestRelease();
  if (!release) return;

  const currentVersion = app.getVersion();

  if (semverGt(release.version, currentVersion) && release.version !== lastNotifiedVersion) {
    lastNotifiedVersion = release.version;
    typedPush(mainWindow, 'update-available', { version: release.version, url: release.url });
    updaterLog.info('update available', { current: currentVersion, latest: release.version });
  }
}

let pendingRelaunch: (() => void) | null = null;

/**
 * Relaunches once the app really quits. `app.relaunch` cannot be taken back, so
 * calling it before the quit prompt is answered would reopen the app after some
 * later quit; main calls `cancelRelaunch` when that prompt is cancelled.
 */
function quitAndRelaunch(execPath: string): void {
  cancelRelaunch();
  pendingRelaunch = () => app.relaunch({ execPath, args: process.argv.slice(1) });
  app.once('will-quit', pendingRelaunch);
  app.quit();
}

export function cancelRelaunch(): void {
  if (pendingRelaunch) app.removeListener('will-quit', pendingRelaunch);
  pendingRelaunch = null;
}

/**
 * Installs the latest release beside the running one and offers to relaunch
 * into it. `ouijit update` may already have installed it, in which case
 * there is only the relaunch to offer.
 */
async function updateManagedInstall(install: ManagedInstall): Promise<void> {
  const running = app.getVersion();
  const installed = installedVersion(install.root);
  let ready = installed && semverGt(installed, running) ? installed : null;

  const release = await fetchLatestRelease();
  if (release && semverGt(release.version, ready ?? running) && release.version !== requestedVersion) {
    requestedVersion = release.version;
    try {
      updaterLog.info('installing update', { current: running, latest: release.version });
      await applyUpdate(install, release.version, { source: releaseSource });
      ready = release.version;
    } catch (error) {
      requestedVersion = null;
      updaterLog.warn('update failed', { version: release.version, error: describeError(error) });
    }
  }

  if (!ready || ready === lastNotifiedVersion) return;
  lastNotifiedVersion = ready;
  const exe = path.join(install.root, 'current', path.basename(process.execPath));
  promptRestart(ready, () => quitAndRelaunch(exe));
}

function initLinuxUpdater(mainWindow: BrowserWindow): void {
  const check = () => checkForLinuxUpdate(mainWindow);
  check();
  updateIntervalId = setInterval(check, CHECK_INTERVAL);
  updaterLog.info('Linux update checker initialized');
}

export async function checkWhatsNew(mainWindow: BrowserWindow): Promise<void> {
  try {
    const currentVersion = app.getVersion();
    const lastSeen = await getGlobalSetting('lastSeenVersion');

    if (lastSeen === currentVersion) return;

    // Update immediately so we only show once, even if the fetch fails
    await setGlobalSetting('lastSeenVersion', currentVersion);

    // Don't show on first launch (no previous version recorded)
    if (!lastSeen) return;

    // Only show when the version actually increased (not a downgrade)
    if (!semverGt(currentVersion, lastSeen)) return;

    const response = await net.fetch(`${GITHUB_RELEASES.api}/releases/tags/v${currentVersion}`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
    });

    if (!response.ok) {
      updaterLog.warn('failed to fetch release notes', { status: response.status });
      return;
    }

    const release = (await response.json()) as { body: string | null };
    const notes = release.body?.trim();
    if (!notes) return;

    typedPush(mainWindow, 'whats-new', { version: currentVersion, notes });
    updaterLog.info('showing whats new', { version: currentVersion });
  } catch (error) {
    updaterLog.warn('whats new check failed', {
      error: describeError(error),
    });
  }
}

export function cleanupUpdater(): void {
  if (updateIntervalId) {
    clearInterval(updateIntervalId);
    updateIntervalId = null;
  }
}

export function _resetForTesting(): void {
  lastNotifiedVersion = null;
  requestedVersion = null;
  cleanupUpdater();
}

export async function initUpdater(mainWindow: BrowserWindow): Promise<void> {
  if (process.env.OUIJIT_DISABLE_UPDATES === '1') {
    updaterLog.info('updates disabled by env var');
    return;
  }

  if ((await getGlobalSetting('disableUpdates')) === '1') {
    updaterLog.info('updates disabled by setting');
    return;
  }

  if (!app.isPackaged) {
    updaterLog.info('skipping updates in dev mode');
    return;
  }

  if (process.platform === 'darwin') {
    initMacUpdater();
  } else if (process.platform === 'linux') {
    initLinuxUpdater(mainWindow);
  }

  checkWhatsNew(mainWindow);
}
