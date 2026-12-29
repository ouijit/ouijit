import { app, BrowserWindow, clipboard, dialog, net, shell, type MessageBoxOptions } from 'electron';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { getLogger } from './logger';
import { appPush, type AppSettings } from './ipc/appIpc';
import type { UpdateNotice, UpdateStatus } from './types';
import { IDENTITY } from './appIdentities.mjs';
import type { Outcome, Release, UpdateInstaller, UpdateSource } from './updates/installer';
import { howToUpdate, installKind, type InstallKind } from './updates/installKind';
import { linuxInstaller } from './updates/linux';
import { squirrelInstaller } from './updates/squirrel';
import { REOPENED, thisWindow } from './updates/window';
import { compareVersions, isPrerelease, semverGt } from './utils/semver';

const updaterLog = getLogger().scope('updater');

const REPO = 'ouijit/ouijit';
const CHECK_INTERVAL = 60 * 60 * 1000;

const execFileAsync = promisify(execFile);

let updateIntervalId: ReturnType<typeof setInterval> | null = null;

type GitHubRelease = {
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; browser_download_url: string }[];
};

/**
 * A build stays on its channel: one whose version has a prerelease part
 * (1.14.0-beta.2) takes only betas, and any other only releases. Leaving a
 * beta for a release is a download by hand. A release counts as a beta if
 * GitHub marks it a pre-release or its tag says so, so a beta published
 * without the mark still never reaches a release build.
 */
function takes(release: GitHubRelease): boolean {
  if (release.draft || !release.tag_name.startsWith(IDENTITY.tagPrefix)) return false;
  return isPrerelease(app.getVersion()) === (release.prerelease || isPrerelease(release.tag_name));
}

const PER_PAGE = 30;

async function apiUrl(): Promise<string> {
  const local = process.platform === 'linux' ? await localFeed() : null;
  return `${local ?? 'https://api.github.com'}/repos/${REPO}`;
}

/**
 * The releases this build takes, newest first, from the first page of
 * GitHub's list to have any: another channel can publish many in between.
 * Null if GitHub could not be read.
 */
async function fetchReleases(): Promise<Release[] | null> {
  try {
    const api = await apiUrl();
    for (let page = 1; ; page++) {
      const response = await net.fetch(`${api}/releases?per_page=${PER_PAGE}&page=${page}`, {
        headers: { Accept: 'application/vnd.github.v3+json' },
      });

      if (!response.ok) {
        updaterLog.warn('GitHub API error', { status: response.status });
        return null;
      }

      const listed = (await response.json()) as GitHubRelease[];
      const ours = listed.filter(takes);
      if (!ours.length && listed.length === PER_PAGE) continue;
      return ours
        .map((release) => ({
          version: release.tag_name.slice(IDENTITY.tagPrefix.length),
          url: release.html_url,
          assets: release.assets.map((asset) => ({ name: asset.name, url: asset.browser_download_url })),
        }))
        .sort((a, b) => compareVersions(b.version, a.version));
    }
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
 * GitHub's releases costs a few KB, so it gates the expensive call: only
 * ask Squirrel for a version not asked for before. The cost is that a failed
 * download waits for the next launch.
 */
let requestedVersion: string | null = null;

async function checkInBackground(): Promise<void> {
  if (!installer || (await testFeed())) return;
  const latest = (await fetchReleases())?.[0];
  if (!latest || !installer.takes(latest) || !semverGt(latest.version, app.getVersion())) return;
  if (requestedVersion && !semverGt(latest.version, requestedVersion)) return;

  await download({ release: latest });
}

/** What this copy of the app updates itself with, where it can. */
let installer: UpdateInstaller | null = null;

/** A test feed the download in progress came from, named in the restart prompt. */
let askedTestFeed: string | null = null;

async function download(source: UpdateSource): Promise<Outcome> {
  if (!installer) return { kind: 'error' };
  if (!installer.downloading) askedTestFeed = 'feed' in source ? source.feed : null;
  const version = 'release' in source ? source.release.version : null;
  if (version) requestedVersion = version;
  const outcome = await installer.download(source);
  if (outcome.kind === 'error' && outcome.again && requestedVersion === version) requestedVersion = null;
  return outcome;
}

/**
 * A feed on this computer to install a test build from, set with
 * `launchctl setenv OUIJIT_UPDATE_FEED <url>` and read at each check, so a
 * running app takes it without a restart. Only a loopback address is taken:
 * whatever serves it already runs as this user, Squirrel installs only an app
 * signed to the running one's designated requirement, and nothing installs
 * before the user picks Update in a prompt that names the feed.
 *
 * While one is set, releases are not looked up at all and the hourly check
 * asks nothing: the feed offers its build whatever is installed, so only
 * Check for Updates… reads it.
 *
 * On Linux it stands in for GitHub's API instead, and is read as that is.
 */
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

/** A feed that offers one build, which only Squirrel reads. */
const testFeed = () => (process.platform === 'darwin' ? localFeed() : Promise.resolve(null));

type Show = (options: MessageBoxOptions) => Promise<{ response: number }>;

/** Stands in for the dialogs under scripts/check-update-install.mjs, which has no one to answer them. */
let answerDialogs: Show | null = null;
const showAlone: Show = (options) => (answerDialogs ?? dialog.showMessageBox)(options);

/** What a restart for an update has to know about chats in the middle of a turn, and to tell the app before it quits. */
export interface RestartHooks {
  busyChats(): Promise<{ id: string; label: string }[]>;
  interrupt(id: string): Promise<void>;
  /** True before a restart quits the app, and false if that did not work out. */
  restarting(now: boolean): void;
}

const NO_HOOKS: RestartHooks = { busyChats: async () => [], interrupt: async () => {}, restarting: () => {} };
let hooks: RestartHooks = NO_HOOKS;

let mainWindowForToasts: BrowserWindow | null = null;

function report(status: UpdateStatus, window: BrowserWindow | null = null): void {
  const target = window ?? mainWindowForToasts;
  if (target && !target.isDestroyed()) appPush(target, 'update-status', status);
}

/** What is downloaded and waits for the next restart. */
let downloaded: { version: string | null } | null = null;
function installFailed(error: Error): void {
  updaterLog.warn('update could not be installed', { error: error.message });
  downloaded = null;
  requestedVersion = null;
  hooks.restarting(false);
  report({ kind: 'install-failed' });
}

/** A restart waiting on chats to finish their turns, which Later or the toast's Cancel stops. */
let restartWait: AbortController | null = null;
const POLL_MS = 1000;

export function cancelUpdate(): void {
  pendingInstall = null;
  restartWait?.abort();
  restartWait = null;
  report({ kind: 'done' });
}

async function restartNow(busy: { id: string }[]): Promise<void> {
  const reason = installer?.prepareRestart();
  if (reason) return report({ kind: 'failed', reason });
  await Promise.all(busy.map((chat) => hooks.interrupt(chat.id).catch(() => undefined)));
  hooks.restarting(true);
  await installer?.restart();
}

async function restartWhenDone(count: number): Promise<void> {
  restartWait?.abort();
  const wait = new AbortController();
  restartWait = wait;
  let shown = count;
  report({ kind: 'restart-waiting', chats: shown });
  try {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (wait.signal.aborted) return;
      const busy = await hooks.busyChats();
      if (wait.signal.aborted) return;
      if (busy.length === 0) break;
      if (busy.length !== shown) report({ kind: 'restart-waiting', chats: (shown = busy.length) });
    }
  } catch (error) {
    updaterLog.warn('waiting for chats before restart failed', {
      error: error instanceof Error ? error.message : String(error),
    });
    if (restartWait === wait) cancelUpdate();
    return;
  }
  restartWait = null;
  report({ kind: 'done' });
  hooks.restarting(true);
  await installer?.restart();
}

/**
 * The one decision an update asks for. With chats mid-turn it says so, and
 * offers to wait for them, which then shows as a toast rather than another dialog.
 */
async function promptRestart(version: string | null, show: Show = showAlone): Promise<void> {
  try {
    const busy = await hooks.busyChats().catch(() => []);
    const from = askedTestFeed ? `From ${askedTestFeed}. ` : '';
    const message = version ? `Ouijit ${version} is ready to install` : 'A new version is ready to install';
    if (busy.length === 0) {
      const { response } = await show({
        type: 'info',
        buttons: ['Restart', 'Later'],
        defaultId: 0,
        cancelId: 1,
        title: 'Update Ready',
        message,
        detail: `${from}Restart to finish updating.`,
      });
      if (response === 0) {
        restartWait?.abort();
        await restartNow([]);
      } else if (restartWait) cancelUpdate();
      return;
    }
    const working =
      busy.length === 1 ? `“${busy[0].label}” is still working.` : `${busy.length} chats are still working.`;
    const { response } = await show({
      type: 'info',
      buttons: ['Restart When Done', 'Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 2,
      title: 'Update Ready',
      message,
      detail: `${from}${working}`,
    });
    if (response === 0) void restartWhenDone(busy.length);
    else if (response === 1) {
      restartWait?.abort();
      await restartNow(busy);
    } else if (restartWait) cancelUpdate();
  } catch (error) {
    updaterLog.warn('restart prompt failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/** How long Check for Updates waits for an answer, then for the download it started. */
const ANSWER_MS = 60_000;
const DOWNLOAD_MS = 15 * 60_000;

/** Check for Updates… waiting on a download: shows its toast, and moves its deadline out. */
let waiting: (() => void) | null = null;

/** What comes of the download from `source`, or of the one it joins, or an error if that goes quiet. */
function answer(source: UpdateSource, window: BrowserWindow | null, version: string | null): Promise<Outcome> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    let toasted = false;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => installer?.giveUp(), ms);
    };
    arm(ANSWER_MS);
    const onDownloading = () => {
      arm(DOWNLOAD_MS);
      if (pendingInstall && !toasted) report({ kind: 'downloading', version }, window);
      toasted = true;
    };
    waiting = onDownloading;
    const outcome = download(source);
    if (installer?.downloading) onDownloading();
    void outcome.then((result) => {
      clearTimeout(timer);
      waiting = null;
      resolve(result);
    });
  });
}

let checkRunning: Promise<void> | null = null;

/**
 * Check for Updates…: an update found is offered at once, and everything after
 * the answer is a toast. A second click while one runs joins it.
 */
export function checkForUpdatesNow(window: BrowserWindow | null): Promise<void> {
  checkRunning ??= checkOnce(window).finally(() => (checkRunning = null));
  return checkRunning;
}

type Install = 'when-done' | 'now';
let pendingInstall: Install | null = null;

async function offerUpdate(version: string | null, show: Show, feed: string | null): Promise<Install | null> {
  const busy = await hooks.busyChats().catch(() => []);
  const lines = [`You have ${app.getVersion()}.${feed ? ` From ${feed}.` : ''}`];
  if (busy.length === 1) lines.push(`“${busy[0].label}” is still working. Ouijit can update once it finishes.`);
  else if (busy.length > 1) lines.push(`${busy.length} chats are still working. Ouijit can update once they finish.`);
  const buttons = busy.length ? ['Update When Done', 'Update Now', 'Later'] : ['Update', 'Later'];
  const { response } = await show({
    message: version ? `Ouijit ${version} is available` : 'A new version of Ouijit is available',
    detail: lines.join('\n\n'),
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
  });
  if (response === 0) return 'when-done';
  if (busy.length && response === 1) return 'now';
  return null;
}

async function installAs(choice: Install): Promise<void> {
  const busy = await hooks.busyChats().catch(() => []);
  restartWait?.abort();
  if (busy.length && choice === 'when-done') return void restartWhenDone(busy.length);
  report({ kind: 'done' });
  await restartNow(busy);
}

type FeedOffer = { kind: 'offer'; version: string | null } | { kind: 'none' } | { kind: 'error' };

/** What a test feed offers, by the name it gives its build ("1.14.0-beta.9 test build …"). */
async function feedOffer(feed: string): Promise<FeedOffer> {
  try {
    const response = await net.fetch(feed, { headers: { Accept: 'application/json' } });
    if (response.status === 204) return { kind: 'none' };
    if (response.status !== 200) return { kind: 'error' };
    const { name } = (await response.json().catch(() => ({}))) as { name?: string };
    return { kind: 'offer', version: name?.split(/\s/)[0] || null };
  } catch {
    return { kind: 'error' };
  }
}

/** For a copy the app can't update itself: what to do instead. */
async function offerByHand(release: Release, show: Show, window: BrowserWindow | null): Promise<void> {
  const { how, action } = howToUpdate((await kindOfInstall?.()) ?? null, release);
  const { response } = await show({
    message: `Ouijit ${release.version} is available`,
    detail: [`You have ${app.getVersion()}.`, how].filter(Boolean).join('\n\n'),
    buttons: [action.label, 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  if ('url' in action) await shell.openExternal(action.url);
  else if ('copy' in action) clipboard.writeText(action.copy);
  else if (window) appPush(window, 'update-run', { run: action.run, cwd: action.cwd });
}

async function checkOnce(window: BrowserWindow | null): Promise<void> {
  const show: Show = (options) =>
    answerDialogs
      ? answerDialogs(options)
      : window && !window.isDestroyed()
        ? dialog.showMessageBox(window, options)
        : dialog.showMessageBox(options);
  const current = app.getVersion();
  const upToDate = () => report({ kind: 'up-to-date' }, window);
  const couldNotCheck = () => report({ kind: 'failed' }, window);

  const feed = installer ? await testFeed() : null;
  if (!feed && downloaded) {
    const choice = await offerUpdate(downloaded.version, show, null);
    if (choice) await installAs(choice);
    return;
  }

  report({ kind: 'checking' }, window);
  let version: string | null;
  let source: UpdateSource;
  if (feed) {
    const offer = await feedOffer(feed);
    if (offer.kind === 'none') return upToDate();
    if (offer.kind === 'error') return couldNotCheck();
    version = offer.version;
    source = { feed };
  } else {
    const releases = await fetchReleases();
    const latest = releases?.[0];
    if (!releases) return couldNotCheck();
    if (!latest || !semverGt(latest.version, current)) return upToDate();
    if (!installer?.takes(latest)) {
      report({ kind: 'done' }, window);
      return offerByHand(latest, show, window);
    }
    version = latest.version;
    source = { release: latest };
  }

  report({ kind: 'done' }, window);
  const choice = await offerUpdate(version, show, feed);
  if (!choice) return;
  pendingInstall = choice;
  updaterLog.info('downloading an update the user asked for', { version, feed });
  const outcome = await answer(source, window, version);
  const chosen = pendingInstall;
  pendingInstall = null;
  if (outcome.kind === 'none') return upToDate();
  if (outcome.kind !== 'downloaded') return report({ kind: 'failed', reason: outcome.reason }, window);
  if (chosen) await installAs(chosen);
  else report({ kind: 'done' }, window);
}

const installerEvents = {
  downloading: () => waiting?.(),
  downloaded(version: string | null) {
    downloaded = { version };
    if (!waiting) void promptRestart(version);
  },
  installFailed,
};

/** Null for a copy the app does not update itself. */
function installerHere(): UpdateInstaller | null {
  if (process.platform === 'darwin') return squirrelInstaller(installerEvents);
  const window = thisWindow();
  if (!window) return null;
  return linuxInstaller(
    {
      root: window.root,
      window,
      fetch: (url, init) => net.fetch(url, init),
      relaunch(execPath) {
        app.relaunch({ execPath, args: process.argv.slice(1).filter((arg) => arg !== REOPENED) });
        app.quit();
      },
    },
    installerEvents,
  );
}

function startChecking(mainWindow: BrowserWindow, restart: RestartHooks, check: () => Promise<void>): void {
  hooks = restart;
  mainWindowForToasts = mainWindow;
  installer ??= installerHere();
  void check();
  updateIntervalId = setInterval(() => void check(), CHECK_INTERVAL);
  updaterLog.info('updater initialized', { updatesItself: !!installer });
}

/**
 * For scripts/check-update-install.mjs and smoke-linux.mjs: Check for Updates…
 * from the feed they leave in userData, once, with each dialog logged and answered Restart.
 */
export function installTestUpdate(userData: string): void {
  const file = path.join(userData, 'e2e-update-feed');
  if (!fs.existsSync(file)) return;
  process.env.OUIJIT_UPDATE_FEED = fs.readFileSync(file, 'utf8').trim();
  fs.rmSync(file);
  answerDialogs = async (options) => {
    updaterLog.info('test update dialog', { message: options.message, buttons: options.buttons ?? [] });
    return { response: 0 };
  };
  installer ??= installerHere();
  updaterLog.info('test update through Check for Updates');
  void checkForUpdatesNow(null);
}

let lastNotifiedVersion: string | null = null;

/** Tells a copy the app does not update itself about a newer release, once. */
export async function checkForLinuxUpdate(
  mainWindow: BrowserWindow,
  kindOfInstall: () => Promise<InstallKind>,
): Promise<void> {
  const release = (await fetchReleases())?.[0];
  if (!release) return;

  const currentVersion = app.getVersion();

  if (semverGt(release.version, currentVersion) && release.version !== lastNotifiedVersion) {
    lastNotifiedVersion = release.version;
    const kind = await kindOfInstall();
    const notice: UpdateNotice = { version: release.version, ...howToUpdate(kind, release) };
    appPush(mainWindow, 'update-available', notice);
    updaterLog.info('update available', { current: currentVersion, latest: release.version, kind });
  }
}

let kindOfInstall: (() => Promise<InstallKind>) | null = null;

/** Check for Updates… works with automatic checks off too, so that setting is read at each check instead. */
function initLinuxUpdater(mainWindow: BrowserWindow, settings: AppSettings, restart: RestartHooks): void {
  const kindHere = () => installKind(process.execPath);
  kindOfInstall = kindHere;
  startChecking(mainWindow, restart, async () => {
    if (await checksDisabled(settings)) return;
    await (installer ? checkInBackground() : checkForLinuxUpdate(mainWindow, kindHere));
  });
}

/** Once this version is open and its ouid has answered, the ones before it are no longer needed. */
export function versionSettled(): void {
  void installer
    ?.removeOldVersions()
    .catch((error: unknown) => updaterLog.warn('could not remove old versions', { error: String(error) }));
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

    const response = await net.fetch(
      `https://api.github.com/repos/${REPO}/releases/tags/${IDENTITY.tagPrefix}${currentVersion}`,
      {
        headers: { Accept: 'application/vnd.github.v3+json' },
      },
    );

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
  installer?.close();
}

export function _resetForTesting(): void {
  lastNotifiedVersion = null;
  requestedVersion = null;
  askedTestFeed = null;
  downloaded = null;
  waiting = null;
  checkRunning = null;
  pendingInstall = null;
  answerDialogs = null;
  hooks = NO_HOOKS;
  restartWait?.abort();
  restartWait = null;
  mainWindowForToasts = null;
  cleanupUpdater();
  installer = null;
  kindOfInstall = null;
}

// Settings are ouid's, and an ouid that cannot start may need the update to fix it.
const checksDisabled = (settings: AppSettings) =>
  settings.get('disableUpdates').then(
    (value) => value === '1',
    () => false,
  );

export async function initUpdater(
  mainWindow: BrowserWindow,
  settings: AppSettings,
  restart: RestartHooks,
): Promise<void> {
  if (process.env.OUIJIT_DISABLE_UPDATES === '1') {
    updaterLog.info('updates disabled by env var');
    return;
  }

  if (process.platform === 'linux' && app.isPackaged) initLinuxUpdater(mainWindow, settings, restart);

  if (await checksDisabled(settings)) {
    updaterLog.info('updates disabled by setting');
    return;
  }

  if (!app.isPackaged) {
    updaterLog.info('skipping updates in dev mode');
    return;
  }

  if (process.platform === 'darwin') {
    startChecking(mainWindow, restart, checkInBackground);
  }

  checkWhatsNew(mainWindow, settings);
}
