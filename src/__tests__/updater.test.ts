import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { autoUpdater } from 'electron';
import {
  checkForLinuxUpdate,
  checkForUpdatesNow,
  initUpdater,
  cleanupUpdater,
  cancelRestartWait,
  _resetForTesting,
  type RestartHooks,
} from '../updater';
import { semverGt } from '../utils/semver';
import { betaVersionProblem } from '../../scripts/check-beta-version.mjs';
import type { AppSettings } from '../ipc/appIpc';

const mockGetVersion = vi.fn(() => '1.0.0');
const mockFetch = vi.fn();
const mockTypedPush = vi.fn();
const mockCheckForUpdates = vi.fn();
const mockQuitAndInstall = vi.fn();
const mockShowMessageBox = vi.fn((..._args: unknown[]) => Promise.resolve({ response: 1 }));
const updaterHandlers = new Map<string, (...args: unknown[]) => void>();
let isPackaged = false;

vi.mock('electron', () => ({
  app: {
    getPath: () => '/tmp/test',
    getName: () => 'ouijit',
    get isPackaged() {
      return isPackaged;
    },
    getVersion: () => mockGetVersion(),
  },
  autoUpdater: {
    setFeedURL: vi.fn(),
    on: (event: string, handler: (...args: unknown[]) => void) => updaterHandlers.set(event, handler),
    checkForUpdates: () => mockCheckForUpdates(),
    quitAndInstall: () => mockQuitAndInstall(),
  },
  dialog: {
    showMessageBox: (...args: unknown[]) => mockShowMessageBox(...args),
  },
  net: {
    fetch: (...args: unknown[]) => mockFetch(...args),
  },
  BrowserWindow: vi.fn(),
  ipcMain: { handle: vi.fn() },
}));

const mockWindow = { isDestroyed: () => false, webContents: { send: mockTypedPush } } as any;
const stored = new Map<string, string>();
const settings: AppSettings = {
  get: async (key) => stored.get(key),
  set: async (key, value) => stored.set(key, value),
};

type GitHubRelease = {
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; browser_download_url: string }[];
};

/** Releases as the release workflow uploads them, newest first as GitHub lists them. */
let releases: GitHubRelease[] = [];

function publish(tag: string, { prerelease = false, draft = false } = {}): void {
  const assets = ['darwin-arm64.zip', 'darwin-arm64.dmg', 'darwin-x64.zip', 'darwin-x64.dmg', 'linux-x64.zip'].map(
    (suffix) => ({
      name: `ouijit-${suffix}`,
      browser_download_url: `https://github.com/ouijit/ouijit/releases/download/${tag}/ouijit-${suffix}`,
    }),
  );
  releases.unshift({
    tag_name: tag,
    html_url: `https://github.com/ouijit/ouijit/releases/tag/${tag}`,
    draft,
    prerelease,
    assets,
  });
}

/** GitHub's REST API as an unauthenticated client sees it: drafts are hidden, the list is paged. */
async function github(url: string) {
  const { pathname, searchParams } = new URL(url);
  const respond = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body });
  const visible = releases.filter((release) => !release.draft);
  if (pathname === '/repos/ouijit/ouijit/releases') {
    return respond(200, visible.slice(0, Number(searchParams.get('per_page') ?? 30)));
  }
  const tag = /^\/repos\/ouijit\/ouijit\/releases\/tags\/(.+)$/.exec(pathname)?.[1];
  const release = tag && visible.find((candidate) => candidate.tag_name === tag);
  return release ? respond(200, release) : respond(404, { message: 'Not Found' });
}

/**
 * Squirrel.Mac's side of the feed: a GET for JSON, where a 200 names a zip to
 * download and a 204 means there is nothing newer, answered with the events
 * Electron's autoUpdater emits. The download finishing is left to each test.
 */
const downloads: string[] = [];
function squirrelChecks() {
  const { url } = vi.mocked(autoUpdater.setFeedURL).mock.calls.at(-1)![0];
  void fetch(url, { headers: { Accept: 'application/json' } }).then(
    async (response) => {
      if (response.status !== 200) return updaterHandlers.get('update-not-available')?.();
      downloads.push(((await response.json()) as { url: string }).url);
      updaterHandlers.get('update-available')?.();
    },
    (error: Error) => updaterHandlers.get('error')?.(error),
  );
}

const zipOf = (tag: string) =>
  `https://github.com/ouijit/ouijit/releases/download/${tag}/ouijit-darwin-${process.arch}.zip`;

beforeEach(() => {
  vi.clearAllMocks();
  releases = [];
  downloads.length = 0;
  mockFetch.mockImplementation(github);
  mockCheckForUpdates.mockImplementation(squirrelChecks);
});

describe('semverGt', () => {
  it('orders versions by number, a prerelease before its release, and betas by their number', () => {
    expect(semverGt('1.0.1', '1.0.0')).toBe(true);
    expect(semverGt('1.1.0', '1.0.9')).toBe(true);
    expect(semverGt('2.0.0', '1.9.9')).toBe(true);
    expect(semverGt('1.0.10', '1.0.9')).toBe(true);
    expect(semverGt('1.0.0', '1.0.0')).toBe(false);
    expect(semverGt('1.0.2', '1.0.10')).toBe(false);

    expect(semverGt('1.13.0-beta.1', '1.12.0')).toBe(true);
    expect(semverGt('1.13.0', '1.13.0-beta.9')).toBe(true);
    expect(semverGt('1.13.0-beta.10', '1.13.0-beta.9')).toBe(true);
    expect(semverGt('1.12.1', '1.13.0-beta.1')).toBe(false);
    expect(semverGt('1.12.0', '1.12.0-beta.34')).toBe(true);
  });
});

describe('beta numbering', () => {
  it("a beta's base has to be above the latest release, which a release itself does not", () => {
    const tags = ['v1.12.0', 'v1.13.0-beta.4', 'v1.13.0', 'v1.12.1'];
    expect(betaVersionProblem('1.13.0-beta.0', tags)).toMatch(/not above the latest release v1\.13\.0/);
    expect(betaVersionProblem('1.12.5-beta.1', tags)).toMatch(/v1\.13\.0/);
    expect(betaVersionProblem('1.13.1-beta.0', tags)).toBeNull();
    expect(betaVersionProblem('1.14.0-beta.0', tags)).toBeNull();
    expect(betaVersionProblem('1.13.0', tags)).toBeNull();
    expect(betaVersionProblem('1.0.0-beta.0', [])).toBeNull();
  });
});

describe('checkForLinuxUpdate', () => {
  beforeEach(() => {
    _resetForTesting();
    mockGetVersion.mockReturnValue('1.12.0');
  });

  it('tells a release build about a newer release once, and never about a beta', async () => {
    publish('v1.12.0');
    publish('v1.13.0-beta.1', { prerelease: true });
    publish('v1.13.0-beta.2');
    await checkForLinuxUpdate(mockWindow);
    expect(mockTypedPush).not.toHaveBeenCalled();

    publish('v1.12.1');
    await checkForLinuxUpdate(mockWindow);
    await checkForLinuxUpdate(mockWindow);
    expect(mockTypedPush).toHaveBeenCalledTimes(1);
    expect(mockTypedPush).toHaveBeenCalledWith('update-available', {
      version: '1.12.1',
      url: 'https://github.com/ouijit/ouijit/releases/tag/v1.12.1',
    });
  });

  it('tells a beta build about newer betas, and never about a release', async () => {
    mockGetVersion.mockReturnValue('1.13.0-beta.1');
    publish('v1.13.0-beta.1', { prerelease: true });
    publish('v1.12.1');
    await checkForLinuxUpdate(mockWindow);
    expect(mockTypedPush).not.toHaveBeenCalled();

    publish('v1.13.0-beta.2', { prerelease: true });
    await checkForLinuxUpdate(mockWindow);
    publish('v1.13.0');
    publish('v2.0.0');
    await checkForLinuxUpdate(mockWindow);
    expect(mockTypedPush.mock.calls.map(([, payload]) => payload.version)).toEqual(['1.13.0-beta.2']);
  });

  it('carries on through an API error or a network failure', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403 });
    await checkForLinuxUpdate(mockWindow);
    mockFetch.mockRejectedValueOnce(new Error('network failure'));
    await checkForLinuxUpdate(mockWindow);
    expect(mockTypedPush).not.toHaveBeenCalled();
  });
});

const NO_CHATS: RestartHooks = { busyChats: async () => [], interrupt: async () => {}, restarting: () => {} };

describe('initUpdater opt-out gates', () => {
  beforeEach(() => {
    _resetForTesting();
    isPackaged = false;
    delete process.env.OUIJIT_DISABLE_UPDATES;
  });

  it('returns early when OUIJIT_DISABLE_UPDATES=1', async () => {
    process.env.OUIJIT_DISABLE_UPDATES = '1';
    await initUpdater(mockWindow, settings, NO_CHATS);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns early in dev mode (not packaged)', async () => {
    await initUpdater(mockWindow, settings, NO_CHATS);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('macOS update checks', () => {
  const hourPasses = () => vi.advanceTimersByTimeAsync(60 * 60 * 1000);

  let busy: { id: string; label: string }[] = [];
  let busyFails = false;
  const interrupted: string[] = [];
  let restarting = 0;
  const hooks: RestartHooks = {
    busyChats: async () => {
      if (busyFails) throw new Error('ouid went away');
      return busy;
    },
    interrupt: async (id) => void interrupted.push(id),
    restarting: () => void restarting++,
  };

  const launch = async () => {
    await initUpdater(mockWindow, settings, hooks);
    await vi.advanceTimersByTimeAsync(0);
  };

  const downloadCompletes = (releaseName?: string) =>
    updaterHandlers.get('update-downloaded')?.(undefined, undefined, releaseName);

  const lastPrompt = () =>
    mockShowMessageBox.mock.lastCall?.[0] as { message: string; detail: string; buttons: string[] };
  /** What the window was told, as the toast it shows: everything short of a decision. */
  const statuses = () => mockTypedPush.mock.calls.filter(([channel]) => channel === 'update-status').map(([, s]) => s);
  const lastStatus = () => statuses().at(-1);

  const realPlatform = process.platform;
  const setPlatform = (platform: string) =>
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });

  beforeEach(() => {
    updaterHandlers.clear();
    _resetForTesting();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    delete process.env.OUIJIT_DISABLE_UPDATES;
    process.env.OUIJIT_UPDATE_FEED = '';
    isPackaged = true;
    setPlatform('darwin');
    mockGetVersion.mockReturnValue('1.0.0');
    mockShowMessageBox.mockResolvedValue({ response: 1 });
    busy = [];
    busyFails = false;
    interrupted.length = 0;
    restarting = 0;
  });

  afterEach(() => {
    cleanupUpdater();
    vi.useRealTimers();
    isPackaged = false;
    setPlatform(realPlatform);
    delete process.env.OUIJIT_UPDATE_FEED;
  });

  it('a release build never takes a beta, marked a pre-release or not', async () => {
    mockGetVersion.mockReturnValue('1.12.0');
    publish('v1.12.0');
    publish('v1.12.0-beta.34', { prerelease: true });
    publish('v1.13.0-beta.1', { prerelease: true });
    await launch();
    await checkForUpdatesNow(null);
    expect(mockCheckForUpdates).not.toHaveBeenCalled();
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });

    publish('v1.13.0-beta.2');
    await hourPasses();
    await checkForUpdatesNow(null);
    expect(mockCheckForUpdates).not.toHaveBeenCalled();
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });

    publish('v1.12.1');
    await hourPasses();
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.12.1')]));
  });

  it('a beta build takes only newer betas, and never a release, even the one of its own number', async () => {
    mockGetVersion.mockReturnValue('1.13.0-beta.0');
    publish('v1.12.0');
    publish('v1.13.0-beta.0', { prerelease: true });
    publish('v1.13.0');
    await launch();
    await checkForUpdatesNow(null);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });
    publish('v1.14.0');
    await hourPasses();
    await checkForUpdatesNow(null);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });
    expect(mockCheckForUpdates).not.toHaveBeenCalled();

    publish('v1.13.0-beta.2', { prerelease: true });
    await hourPasses();
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.13.0-beta.2')]));

    downloadCompletes('1.13.0-beta.2');
    await vi.waitFor(() =>
      expect(lastPrompt()).toMatchObject({
        message: 'Ouijit 1.13.0-beta.2 is ready to install',
        detail: 'Restart to finish updating.',
      }),
    );

    publish('v1.13.0-beta.10', { prerelease: true });
    publish('v1.15.0-beta.1', { prerelease: true, draft: true });
    publish('v1.15.0');
    await hourPasses();
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.13.0-beta.2'), zipOf('v1.13.0-beta.10')]));
  });

  it('asks for a given release only once, however long it stays the latest, and not while its restart prompt waits', async () => {
    publish('v1.1.0');

    await launch();
    downloadCompletes('1.1.0');
    await hourPasses();
    await hourPasses();

    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(mockShowMessageBox).toHaveBeenCalledTimes(1);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();

    publish('v1.2.0');
    await hourPasses();
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(2);
  });

  it('skips the download when the release lookup fails, and recovers next hour', async () => {
    publish('v1.1.0');
    mockFetch.mockRejectedValueOnce(new Error('network failure'));
    await launch();

    expect(mockCheckForUpdates).not.toHaveBeenCalled();

    await hourPasses();

    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  it('with chats mid-turn the one restart prompt says so: waiting shows as a toast that can be cancelled, Restart Now stops them, and nothing asks twice', async () => {
    publish('v1.1.0');
    await launch();
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    busy = [{ id: 'a', label: 'Stream audio' }];
    mockShowMessageBox.mockResolvedValue({ response: 0 });

    downloadCompletes('1.1.0');
    await vi.waitFor(() => expect(lastStatus()).toEqual({ kind: 'restart-waiting', chats: 1 }));
    expect(lastPrompt()).toMatchObject({
      message: 'Ouijit 1.1.0 is ready to install',
      detail: '“Stream audio” is still working.',
      buttons: ['Restart When Done', 'Restart Now', 'Later'],
    });
    busy = [...busy, { id: 'b', label: 'Docs' }];
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastStatus()).toEqual({ kind: 'restart-waiting', chats: 2 });
    cancelRestartWait();
    expect(lastStatus()).toEqual({ kind: 'done' });
    busy = [];
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();

    busy = [{ id: 'a', label: 'Stream audio' }];
    downloadCompletes('1.1.0');
    await vi.waitFor(() => expect(lastStatus()).toEqual({ kind: 'restart-waiting', chats: 1 }));
    busy = [];
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(restarting).toBe(1);
    expect(interrupted).toEqual([]);
    expect(mockShowMessageBox).toHaveBeenCalledTimes(2);

    busy = [{ id: 'a', label: 'Stream audio' }];
    mockShowMessageBox.mockResolvedValue({ response: 1 });
    downloadCompletes('1.1.0');
    await vi.waitFor(() => expect(mockQuitAndInstall).toHaveBeenCalledTimes(2));
    expect(interrupted).toEqual(['a']);
    expect(mockShowMessageBox).toHaveBeenCalledTimes(3);
  });

  it('with no chat working, Restart installs at once', async () => {
    mockShowMessageBox.mockResolvedValue({ response: 0 });
    publish('v1.1.0');
    await launch();
    downloadCompletes('1.1.0');
    await vi.waitFor(() => expect(mockQuitAndInstall).toHaveBeenCalled());
    expect(lastPrompt().buttons).toEqual(['Restart', 'Later']);
    expect(restarting).toBe(1);
  });

  /** A test feed as scripts/update-serve.mjs serves one, or with nothing to offer. */
  async function testFeed() {
    const feed = { offers: true };
    const server = http.createServer((request, response) => {
      if (!feed.offers) return void response.writeHead(204).end();
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ url: 'http://127.0.0.1/ouijit-darwin-arm64.zip', name: '1.0.0 test build 1' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return Object.assign(feed, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/feed` });
  }
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((server) => server.close()));

  const dialogsDuring = async (check: () => Promise<unknown>) => {
    const before = mockShowMessageBox.mock.calls.length;
    await check();
    return mockShowMessageBox.mock.calls.slice(before).map(([options]) => (options as { message: string }).message);
  };

  it('Check for Updates from a feed on this computer says at once what it is doing, asks only to restart, and looks up no release', async () => {
    await launch();
    const feed = await testFeed();
    process.env.OUIJIT_UPDATE_FEED = 'http://192.168.1.20:9/feed';
    expect(await dialogsDuring(() => checkForUpdatesNow(null))).toEqual([]);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });
    expect(mockCheckForUpdates).not.toHaveBeenCalled();

    const releaseLookups = () =>
      mockFetch.mock.calls.filter(([url]) => String(url).startsWith('https://api.github.com')).length;
    const lookups = releaseLookups();
    process.env.OUIJIT_UPDATE_FEED = feed.url;

    feed.offers = false;
    expect(await dialogsDuring(() => checkForUpdatesNow(null))).toEqual([]);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });

    process.env.OUIJIT_UPDATE_FEED = 'http://127.0.0.1:9/feed';
    expect(await dialogsDuring(() => checkForUpdatesNow(null))).toEqual([]);
    expect(lastStatus()).toEqual({ kind: 'failed' });

    process.env.OUIJIT_UPDATE_FEED = feed.url;
    feed.offers = true;
    mockShowMessageBox.mockResolvedValue({ response: 0 });
    const asked = mockCheckForUpdates.mock.calls.length;
    const dialogs = dialogsDuring(async () => {
      const first = checkForUpdatesNow(null);
      const second = checkForUpdatesNow(null);
      await vi.waitFor(() => expect(downloads).toHaveLength(1));
      downloadCompletes('1.0.0 test build 1');
      await Promise.all([first, second]);
    });
    expect(await dialogs).toEqual(['Ouijit 1.0.0 test build 1 is ready to install']);
    expect(lastPrompt().detail).toBe(`From ${feed.url}. Restart to finish updating.`);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(asked + 1);
    await vi.waitFor(() => expect(mockQuitAndInstall).toHaveBeenCalled());

    publish('v1.1.0');
    await hourPasses();
    expect(releaseLookups()).toBe(lookups);
  });

  it('Check for Updates on a release says it is checking, then downloading which version, and only the restart is a dialog, which a second check shows again', async () => {
    await launch();
    publish('v1.1.0');

    const dialogs = await dialogsDuring(async () => {
      const check = checkForUpdatesNow(null);
      await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.1.0')]));
      expect(statuses()).toEqual([{ kind: 'checking' }, { kind: 'downloading', version: '1.1.0' }]);
      expect(mockShowMessageBox).not.toHaveBeenCalled();
      downloadCompletes('1.1.0');
      await check;
    });
    expect(dialogs).toEqual(['Ouijit 1.1.0 is ready to install']);
    expect(lastStatus()).toEqual({ kind: 'done' });

    expect(await dialogsDuring(() => checkForUpdatesNow(null))).toEqual(['Ouijit 1.1.0 is ready to install']);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();
  });

  it('Check for Updates says it could not check when Squirrel goes quiet, before or during the download, with no dialog', async () => {
    await launch();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    process.env.OUIJIT_UPDATE_FEED = 'http://127.0.0.1:9/feed';
    mockCheckForUpdates.mockImplementation(() => undefined);

    const silent = dialogsDuring(async () => {
      const check = checkForUpdatesNow(null);
      await vi.advanceTimersByTimeAsync(60_000);
      await check;
    });
    expect(await silent).toEqual([]);
    expect(lastStatus()).toEqual({ kind: 'failed' });

    mockCheckForUpdates.mockImplementation(() => updaterHandlers.get('update-available')?.());
    const stalled = dialogsDuring(async () => {
      const check = checkForUpdatesNow(null);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(lastStatus()).toMatchObject({ kind: 'downloading' });
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      await check;
    });
    expect(await stalled).toEqual([]);
    expect(lastStatus()).toEqual({ kind: 'failed' });
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(2);
  });

  it('Check for Updates joining a download already under way waits for it, with the toast, and shows one prompt', async () => {
    publish('v1.1.0');
    await launch();
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.1.0')]));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

    const dialogs = dialogsDuring(async () => {
      const check = checkForUpdatesNow(null);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(mockShowMessageBox).not.toHaveBeenCalled();
      expect(lastStatus()).toEqual({ kind: 'downloading', version: '1.1.0' });
      downloadCompletes('1.1.0');
      await check;
    });
    expect(await dialogs).toEqual(['Ouijit 1.1.0 is ready to install']);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  it('an install that fails after Restart says so once, quietly, and the next check downloads afresh', async () => {
    publish('v1.1.0');
    await launch();
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    mockShowMessageBox.mockResolvedValue({ response: 0 });
    downloadCompletes('1.1.0');
    await vi.waitFor(() => expect(mockQuitAndInstall).toHaveBeenCalled());

    updaterHandlers.get('error')?.(new Error('Could not read update request'));
    expect(lastStatus()).toEqual({ kind: 'install-failed' });
    expect(mockShowMessageBox).toHaveBeenCalledTimes(1);

    mockShowMessageBox.mockResolvedValue({ response: 1 });
    const dialogs = await dialogsDuring(async () => {
      const check = checkForUpdatesNow(null);
      await vi.waitFor(() => expect(downloads).toHaveLength(2));
      downloadCompletes('1.1.0');
      await check;
    });
    expect(dialogs).toEqual(['Ouijit 1.1.0 is ready to install']);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(2);
  });

  it('a failure while waiting on chats before a restart is logged, and nothing installs', async () => {
    publish('v1.1.0');
    await launch();
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    busy = [{ id: 'a', label: 'Stream audio' }];
    mockShowMessageBox.mockResolvedValue({ response: 0 });
    downloadCompletes('1.1.0');
    await vi.waitFor(() => expect(lastStatus()).toEqual({ kind: 'restart-waiting', chats: 1 }));
    const warn = vi.spyOn(console, 'warn');
    busyFails = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('waiting for chats before restart failed'));
    expect(lastStatus()).toEqual({ kind: 'done' });
    expect(mockQuitAndInstall).not.toHaveBeenCalled();
  });

  it('with a feed set, Check for Updates asks it again after Later, and the prompt names the build it has now', async () => {
    await launch();
    const feed = await testFeed();
    process.env.OUIJIT_UPDATE_FEED = feed.url;

    const first = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    downloadCompletes('1.0.0 test build 1');
    await first;
    expect(lastPrompt().message).toBe('Ouijit 1.0.0 test build 1 is ready to install');

    const dialogs = await dialogsDuring(async () => {
      const second = checkForUpdatesNow(null);
      await vi.waitFor(() => expect(downloads).toHaveLength(2));
      downloadCompletes('1.0.0 test build 2');
      await second;
    });
    expect(dialogs).toEqual(['Ouijit 1.0.0 test build 2 is ready to install']);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(2);
  });
});
