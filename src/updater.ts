import { app, autoUpdater, BrowserWindow, dialog, net, shell, type MessageBoxOptions } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getLogger } from './logger';
import { appPush, type AppSettings } from './ipc/appIpc';
import { semverGt } from './utils/semver';

const updaterLog = getLogger().scope('updater');

const REPO = 'ouijit/ouijit';
const CHECK_INTERVAL = 60 * 60 * 1000;

const execFileAsync = promisify(execFile);

let updateIntervalId: ReturnType<typeof setInterval> | null = null;

type Release = { version: string; url: string };

async function fetchLatestRelease(): Promise<Release | null> {
  try {
    const response = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
    });

    if (!response.ok) {
      updaterLog.warn('GitHub API error', { status: response.status });
      return null;
    }

    const release = (await response.json()) as { tag_name: string; html_url: string };
    return { version: release.tag_name.replace(/^v/, ''), url: release.html_url };
  } catch (error) {
    updaterLog.warn('release lookup failed', {
      error: error instanceof Error ? error.message : String(error),
    });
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
  askSquirrel(releasesFeed());
}

function releasesFeed(): string {
  return `https://update.electronjs.org/${REPO}/${process.platform}-${process.arch}/${app.getVersion()}`;
}

/** The feed the download in progress came from, named in the restart prompt when it is not the releases'. */
let askedFeed: string | null = null;

function askSquirrel(feed: string): void {
  askedFeed = feed;
  autoUpdater.setFeedURL({
    url: feed,
    headers: { 'User-Agent': `${app.getName()}/${app.getVersion()} (${process.platform}: ${process.arch})` },
  });
  autoUpdater.checkForUpdates();
}

/**
 * A feed on this computer to install a test build from, set with
 * `launchctl setenv OUIJIT_UPDATE_FEED <url>` and read at each check, so a
 * running app takes it without a restart. Only a loopback address is taken:
 * whatever serves it already runs as this user, Squirrel installs only an app
 * signed to the running one's designated requirement, and nothing installs
 * before the user picks Restart in a prompt that names the feed.
 */
let installing = false;

/** Whether this quit is Squirrel's, which replaces the bundle the app runs from. */
export function installingUpdate(): boolean {
  return installing;
}

export async function localFeed(): Promise<string | null> {
  let value = process.env.OUIJIT_UPDATE_FEED;
  if (value === undefined && process.platform === 'darwin') {
    value = await execFileAsync('/bin/launchctl', ['getenv', 'OUIJIT_UPDATE_FEED']).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    );
  }
  if (!value) return null;
  if (isLoopbackFeed(value)) return value;
  updaterLog.warn('ignoring an update feed that is not on this computer', { feed: value });
  return null;
}

function isLoopbackFeed(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

function promptRestart(version: string | null, beforeInstall: () => Promise<boolean>): void {
  dialog
    .showMessageBox({
      type: 'info',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update Ready',
      message: version ? `Ouijit ${version} is ready to install` : 'A new version is ready to install',
      detail:
        askedFeed && askedFeed !== releasesFeed()
          ? `From ${askedFeed}. Restart to finish updating.`
          : 'Restart to finish updating.',
    })
    .then(({ response }) => {
      if (response === 0)
        return beforeInstall().then((go) => {
          if (!go) return;
          installing = true;
          autoUpdater.quitAndInstall();
        });
    })
    .catch((error: unknown) => {
      updaterLog.warn('restart prompt failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

let macUpdaterReady = false;

/** Check for Updates…: say what was found, and download it where Squirrel can. */
export async function checkForUpdatesNow(window: BrowserWindow | null): Promise<void> {
  const show = (options: MessageBoxOptions) =>
    window && !window.isDestroyed() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
  const feed = macUpdaterReady ? await localFeed() : null;
  if (feed) {
    updaterLog.info('asking Squirrel for an update from a local feed', { feed });
    askSquirrel(feed);
    await show({
      type: 'info',
      message: 'Checking for a test build',
      detail: `From ${feed}. You'll be asked to restart if there is one.`,
    });
    return;
  }
  const latest = await fetchLatestRelease();
  const current = app.getVersion();
  if (!latest) {
    await show({
      type: 'warning',
      message: "Couldn't check for updates",
      detail: 'Check your connection and try again.',
    });
    return;
  }
  if (!semverGt(latest.version, current)) {
    await show({ type: 'info', message: "You're up to date", detail: `Ouijit ${current} is the latest version.` });
    return;
  }
  if (macUpdaterReady) {
    if (latest.version !== requestedVersion) {
      requestedVersion = latest.version;
      askSquirrel(releasesFeed());
    }
    await show({
      type: 'info',
      message: `Ouijit ${latest.version} is downloading`,
      detail: "You'll be asked to restart when it's ready.",
    });
    return;
  }
  const { response } = await show({
    type: 'info',
    message: `Ouijit ${latest.version} is available`,
    detail: `You have ${current}.`,
    buttons: ['Download', 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) await shell.openExternal(latest.url);
}

function initMacUpdater(beforeInstall: () => Promise<boolean>): void {
  macUpdaterReady = true;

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
    promptRestart(version, beforeInstall);
  });

  const check = () => checkForMacUpdate();
  check();
  updateIntervalId = setInterval(check, CHECK_INTERVAL);
  updaterLog.info('macOS auto-updater initialized');
}

let lastNotifiedVersion: string | null = null;

export async function checkForLinuxUpdate(mainWindow: BrowserWindow): Promise<void> {
  const release = await fetchLatestRelease();
  if (!release) return;

  const currentVersion = app.getVersion();

  if (semverGt(release.version, currentVersion) && release.version !== lastNotifiedVersion) {
    lastNotifiedVersion = release.version;
    appPush(mainWindow, 'update-available', { version: release.version, url: release.url });
    updaterLog.info('update available', { current: currentVersion, latest: release.version });
  }
}

function initLinuxUpdater(mainWindow: BrowserWindow): void {
  const check = () => checkForLinuxUpdate(mainWindow);
  check();
  updateIntervalId = setInterval(check, CHECK_INTERVAL);
  updaterLog.info('Linux update checker initialized');
}

export async function checkWhatsNew(mainWindow: BrowserWindow, settings: AppSettings): Promise<void> {
  try {
    const currentVersion = app.getVersion();
    const lastSeen = await settings.get('lastSeenVersion');

    if (lastSeen === currentVersion) return;

    // Update immediately so we only show once, even if the fetch fails
    await settings.set('lastSeenVersion', currentVersion);

    // Don't show on first launch (no previous version recorded)
    if (!lastSeen) return;

    // Only show when the version actually increased (not a downgrade)
    if (!semverGt(currentVersion, lastSeen)) return;

    const response = await net.fetch(`https://api.github.com/repos/${REPO}/releases/tags/v${currentVersion}`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
    });

    if (!response.ok) {
      updaterLog.warn('failed to fetch release notes', { status: response.status });
      return;
    }

    const release = (await response.json()) as { body: string | null };
    const notes = release.body?.trim();
    if (!notes) return;

    appPush(mainWindow, 'whats-new', { version: currentVersion, notes });
    updaterLog.info('showing whats new', { version: currentVersion });
  } catch (error) {
    updaterLog.warn('whats new check failed', {
      error: error instanceof Error ? error.message : String(error),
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
  askedFeed = null;
  macUpdaterReady = false;
  cleanupUpdater();
}

/** `beforeInstall` runs once the user agrees to restart, and the update installs if it resolves true. */
export async function initUpdater(
  mainWindow: BrowserWindow,
  settings: AppSettings,
  beforeInstall: () => Promise<boolean>,
): Promise<void> {
  if (process.env.OUIJIT_DISABLE_UPDATES === '1') {
    updaterLog.info('updates disabled by env var');
    return;
  }

  if ((await settings.get('disableUpdates')) === '1') {
    updaterLog.info('updates disabled by setting');
    return;
  }

  if (!app.isPackaged) {
    updaterLog.info('skipping updates in dev mode');
    return;
  }

  if (process.platform === 'darwin') {
    initMacUpdater(beforeInstall);
  } else if (process.platform === 'linux') {
    initLinuxUpdater(mainWindow);
  }

  checkWhatsNew(mainWindow, settings);
}
