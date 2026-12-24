import { app, autoUpdater, BrowserWindow, dialog, net, shell, type MessageBoxOptions } from 'electron';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { getLogger } from './logger';
import { appPush, type AppSettings } from './ipc/appIpc';
import type { UpdateStatus } from './types';
import { compareVersions, isPrerelease, semverGt } from './utils/semver';
import { APP_SLUG, PRODUCT_NAME, RELEASE_TAG_PREFIX } from './appIdentity';

const updaterLog = getLogger().scope('updater');

const REPO = 'ouijit/ouijit';
const CHECK_INTERVAL = 60 * 60 * 1000;

const execFileAsync = promisify(execFile);

let updateIntervalId: ReturnType<typeof setInterval> | null = null;

type Release = { version: string; url: string; zip: string | null };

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
 * without the mark still never reaches a release build. Ouijit Nightly's are
 * pre-releases too, under their own tag prefix, which keeps them from a beta.
 */
function takes(release: GitHubRelease): boolean {
  if (release.draft || !release.tag_name.startsWith(RELEASE_TAG_PREFIX)) return false;
  return isPrerelease(app.getVersion()) === (release.prerelease || isPrerelease(release.tag_name));
}

/** The releases this build takes, newest first, or null if GitHub could not be read. */
async function fetchReleases(): Promise<Release[] | null> {
  try {
    // GitHub's largest page: the last release can sit behind every beta since and the nightlies kept.
    const response = await net.fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, {
      headers: { Accept: 'application/vnd.github.v3+json' },
    });

    if (!response.ok) {
      updaterLog.warn('GitHub API error', { status: response.status });
      return null;
    }

    return ((await response.json()) as GitHubRelease[])
      .filter(takes)
      .map((release) => ({
        version: release.tag_name.slice(RELEASE_TAG_PREFIX.length),
        url: release.html_url,
        zip:
          release.assets.find((asset) => asset.name === `${APP_SLUG}-${process.platform}-${process.arch}.zip`)
            ?.browser_download_url ?? null,
      }))
      .sort((a, b) => compareVersions(b.version, a.version));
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
 * GitHub's releases is far cheaper, so it gates the expensive call: only
 * ask Squirrel for a version not asked for before. The cost is that a failed
 * download waits for the next launch.
 */
let requestedVersion: string | null = null;

async function checkForMacUpdate(): Promise<void> {
  if (await localFeed()) return;
  const latest = (await fetchReleases())?.[0];
  if (!latest?.zip || !semverGt(latest.version, app.getVersion())) return;
  if (requestedVersion && !semverGt(latest.version, requestedVersion)) return;

  requestedVersion = latest.version;
  updaterLog.info('asking Squirrel for an update', { version: latest.version });
  void askSquirrel(await releaseFeed(latest));
}

/**
 * The feed Squirrel reads a release from, served by this process in
 * update.electronjs.org's shape. That service skips every pre-release, so a
 * beta could not update through it, and serves any release not marked one, so
 * which release a build takes is decided here, in `takes`, instead.
 */
let offered: Release | null = null;
let feedServer: Promise<http.Server> | null = null;

async function releaseFeed(release: Release): Promise<string> {
  offered = release;
  feedServer ??= new Promise((resolve, reject) => {
    const server = http.createServer((request, response) => {
      if (request.url !== '/feed' || !offered?.zip) {
        response.writeHead(204).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ url: offered.zip, name: offered.version, notes: '' }));
    });
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const { port } = (await feedServer).address() as AddressInfo;
  return `http://127.0.0.1:${port}/feed`;
}

/** A test feed the download in progress came from, named in the restart prompt. */
let askedTestFeed: string | null = null;

type Outcome = { kind: 'downloaded'; version: string | null } | { kind: 'none' } | { kind: 'error' };

/** Squirrel's check in progress: one at a time, since its events do not say which check they answer. */
let inFlight: Promise<Outcome> | null = null;
let settle: ((outcome: Outcome) => void) | null = null;
/** Squirrel has found an update for the check in progress and is downloading it. */
let downloading = false;

function askSquirrel(feed: string, test = false): Promise<Outcome> {
  if (inFlight) return inFlight;
  askedTestFeed = test ? feed : null;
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

type Show = (options: MessageBoxOptions) => Promise<{ response: number }>;

/** Stands in for the dialogs under scripts/check-update-install.mjs, which has no one to answer them. */
let answerDialogs: Show | null = null;
const showAlone: Show = (options) => (answerDialogs ?? dialog.showMessageBox)(options);

/** What a restart for an update has to know about chats in the middle of a turn, and to tell the app before it quits. */
export interface RestartHooks {
  busyChats(): Promise<{ id: string; label: string }[]>;
  interrupt(id: string): Promise<void>;
  restarting(): void;
}

const NO_HOOKS: RestartHooks = { busyChats: async () => [], interrupt: async () => {}, restarting: () => {} };
let hooks: RestartHooks = NO_HOOKS;

let mainWindowForToasts: BrowserWindow | null = null;

function report(status: UpdateStatus, window: BrowserWindow | null = null): void {
  const target = window ?? mainWindowForToasts;
  if (target && !target.isDestroyed()) appPush(target, 'update-status', status);
}

/** What Squirrel has downloaded and holds for the next restart. */
let downloaded: { version: string | null } | null = null;
/** Restart was chosen and Squirrel is installing: an error now is the install failing. */
let installing = false;

function install(): void {
  installing = true;
  try {
    autoUpdater.quitAndInstall();
  } catch (error) {
    installFailed(error instanceof Error ? error : new Error(String(error)));
  }
}

function installFailed(error: Error): void {
  updaterLog.warn('update could not be installed', { error: error.message });
  installing = false;
  downloaded = null;
  requestedVersion = null;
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
  await Promise.all(busy.map((chat) => hooks.interrupt(chat.id).catch(() => undefined)));
  hooks.restarting();
  install();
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
  hooks.restarting();
  install();
}

/**
 * The one decision an update asks for. With chats mid-turn it says so, and
 * offers to wait for them, which then shows as a toast rather than another dialog.
 */
async function promptRestart(version: string | null, show: Show = showAlone): Promise<void> {
  try {
    const busy = await hooks.busyChats().catch(() => []);
    const from = askedTestFeed ? `From ${askedTestFeed}. ` : '';
    const message = version ? `${PRODUCT_NAME} ${version} is ready to install` : 'A new version is ready to install';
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

let macUpdaterReady = false;

/** How long Check for Updates waits for Squirrel to answer, then for the download it started. */
const ANSWER_MS = 60_000;
const DOWNLOAD_MS = 15 * 60_000;

/** Check for Updates… waiting on Squirrel: its toast, and the deadline a download moves out. */
let waiting: { toast: () => void; extend: () => void } | null = null;

/** Squirrel's answer to the check `ask` starts or joins, or an error if it goes quiet. */
function answer(ask: () => Promise<Outcome>, window: BrowserWindow | null, version: string | null): Promise<Outcome> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        updaterLog.warn('Squirrel did not answer in time');
        settleSquirrel({ kind: 'error' });
      }, ms);
    };
    arm(ANSWER_MS);
    waiting = {
      toast: () => pendingInstall && report({ kind: 'downloading', version }, window),
      extend: () => arm(DOWNLOAD_MS),
    };
    const outcome = ask();
    if (downloading) {
      arm(DOWNLOAD_MS);
      waiting.toast();
    }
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
  if (busy.length === 1)
    lines.push(`“${busy[0].label}” is still working. ${PRODUCT_NAME} can update once it finishes.`);
  else if (busy.length > 1)
    lines.push(`${busy.length} chats are still working. ${PRODUCT_NAME} can update once they finish.`);
  const buttons = busy.length ? ['Update When Done', 'Update Now', 'Later'] : ['Update', 'Later'];
  const { response } = await show({
    message: version ? `${PRODUCT_NAME} ${version} is available` : `A new version of ${PRODUCT_NAME} is available`,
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

  const feed = macUpdaterReady ? await localFeed() : null;
  if (!feed && downloaded) {
    const choice = await offerUpdate(downloaded.version, show, null);
    if (choice) await installAs(choice);
    return;
  }

  report({ kind: 'checking' }, window);
  let version: string | null;
  let ask: () => Promise<Outcome>;
  if (feed) {
    const offer = await feedOffer(feed);
    if (offer.kind === 'none') return upToDate();
    if (offer.kind === 'error') return couldNotCheck();
    version = offer.version;
    ask = () => askSquirrel(feed, true);
  } else {
    const releases = await fetchReleases();
    const latest = releases?.[0];
    if (!releases) return couldNotCheck();
    if (!latest || !semverGt(latest.version, current)) return upToDate();
    if (!macUpdaterReady || !latest.zip) {
      report({ kind: 'done' }, window);
      const { response } = await show({
        message: `${PRODUCT_NAME} ${latest.version} is available`,
        detail: `You have ${current}.`,
        buttons: ['Download', 'Later'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) await shell.openExternal(latest.url);
      return;
    }
    version = latest.version;
    ask = async () => {
      requestedVersion = latest.version;
      return askSquirrel(await releaseFeed(latest));
    };
  }

  report({ kind: 'done' }, window);
  const choice = await offerUpdate(version, show, feed);
  if (!choice) return;
  pendingInstall = choice;
  updaterLog.info('downloading an update the user asked for', { version, feed });
  const outcome = await answer(ask, window, version);
  const chosen = pendingInstall;
  pendingInstall = null;
  if (outcome.kind === 'none') return upToDate();
  if (outcome.kind !== 'downloaded') return couldNotCheck();
  if (chosen) await installAs(chosen);
  else report({ kind: 'done' }, window);
}

function listenToSquirrel(): void {
  if (macUpdaterReady) return;
  macUpdaterReady = true;
  autoUpdater.on('error', (error) => {
    updaterLog.warn('updater error', { error: error.message });
    if (installing) return installFailed(error);
    settleSquirrel({ kind: 'error' });
  });
  autoUpdater.on('update-available', () => {
    updaterLog.info('update available, downloading');
    downloading = true;
    waiting?.extend();
    waiting?.toast();
  });
  autoUpdater.on('update-not-available', () => {
    updaterLog.info('no update available');
    settleSquirrel({ kind: 'none' });
  });
  autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
    const version = releaseName ? releaseName.replace(/^v/, '') : null;
    updaterLog.info('update downloaded', { version });
    downloaded = { version };
    const checkWaits = waiting !== null;
    settleSquirrel({ kind: 'downloaded', version });
    if (!checkWaits) void promptRestart(version);
  });
}

function initMacUpdater(mainWindow: BrowserWindow, restart: RestartHooks): void {
  hooks = restart;
  mainWindowForToasts = mainWindow;
  listenToSquirrel();

  const check = () => checkForMacUpdate();
  check();
  updateIntervalId = setInterval(check, CHECK_INTERVAL);
  updaterLog.info('macOS auto-updater initialized');
}

/**
 * For scripts/check-update-install.mjs: Check for Updates… from the feed it
 * leaves in userData, once, with each dialog logged and answered Restart.
 */
export function installTestUpdate(userData: string): void {
  const file = path.join(userData, 'e2e-update-feed');
  if (process.platform !== 'darwin' || !fs.existsSync(file)) return;
  process.env.OUIJIT_UPDATE_FEED = fs.readFileSync(file, 'utf8').trim();
  fs.rmSync(file);
  answerDialogs = async (options) => {
    updaterLog.info('test update dialog', { message: options.message, buttons: options.buttons ?? [] });
    return { response: 0 };
  };
  listenToSquirrel();
  updaterLog.info('test update through Check for Updates');
  void checkForUpdatesNow(null);
}

let lastNotifiedVersion: string | null = null;

export async function checkForLinuxUpdate(mainWindow: BrowserWindow): Promise<void> {
  const release = (await fetchReleases())?.[0];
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

    const response = await net.fetch(
      `https://api.github.com/repos/${REPO}/releases/tags/${RELEASE_TAG_PREFIX}${currentVersion}`,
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
  feedServer?.then(
    (server) => server.close(),
    () => undefined,
  );
  feedServer = null;
  offered = null;
}

export function _resetForTesting(): void {
  lastNotifiedVersion = null;
  requestedVersion = null;
  askedTestFeed = null;
  macUpdaterReady = false;
  inFlight = null;
  settle = null;
  downloaded = null;
  downloading = false;
  installing = false;
  waiting = null;
  checkRunning = null;
  pendingInstall = null;
  answerDialogs = null;
  hooks = NO_HOOKS;
  restartWait?.abort();
  restartWait = null;
  mainWindowForToasts = null;
  cleanupUpdater();
}

export async function initUpdater(
  mainWindow: BrowserWindow,
  settings: AppSettings,
  restart: RestartHooks,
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
    initMacUpdater(mainWindow, restart);
  } else if (process.platform === 'linux') {
    initLinuxUpdater(mainWindow);
  }

  checkWhatsNew(mainWindow, settings);
}
