import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { autoUpdater } from 'electron';
import {
  checkForLinuxUpdate,
  checkForUpdatesNow,
  initUpdater,
  cleanupUpdater,
  cancelUpdate,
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

const slugOf = (tag: string) => (tag.startsWith('nightly-') ? 'ouijit-nightly' : 'ouijit');

function publish(tag: string, { prerelease = false, draft = false } = {}): void {
  const assets = ['darwin-arm64.zip', 'darwin-arm64.dmg', 'darwin-x64.zip', 'darwin-x64.dmg', 'linux-x64.zip'].map(
    (suffix) => ({
      name: `${slugOf(tag)}-${suffix}`,
      browser_download_url: `https://github.com/ouijit/ouijit/releases/download/${tag}/${slugOf(tag)}-${suffix}`,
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
async function github(url: string, init?: RequestInit) {
  const { hostname, pathname, searchParams } = new URL(url);
  if (hostname !== 'api.github.com') return fetch(url, init);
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
/** A check a test leaves unanswered must not land in the next one. */
let currentTest = 0;
function squirrelChecks() {
  const { url } = vi.mocked(autoUpdater.setFeedURL).mock.calls.at(-1)![0];
  const test = currentTest;
  void fetch(url, { headers: { Accept: 'application/json' } }).then(
    async (response) => {
      if (test !== currentTest) return;
      if (response.status !== 200) return updaterHandlers.get('update-not-available')?.();
      const { url: zip } = (await response.json()) as { url: string };
      if (test !== currentTest) return;
      downloads.push(zip);
      updaterHandlers.get('update-available')?.();
    },
    (error: Error) => test === currentTest && updaterHandlers.get('error')?.(error),
  );
}

const zipOf = (tag: string) =>
  `https://github.com/ouijit/ouijit/releases/download/${tag}/${slugOf(tag)}-darwin-${process.arch}.zip`;

beforeEach(() => {
  currentTest++;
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

  it('Ouijit Nightly takes only nightlies, by their own zip, and Ouijit never takes one, nor loses its release behind them', async () => {
    mockGetVersion.mockReturnValue('1.12.0');
    publish('v1.12.1');
    for (let n = 1; n <= 20; n++) publish(`v1.13.0-beta.${n}`, { prerelease: true });
    for (let day = 10; day <= 23; day++) publish(`nightly-1.13.0-nightly.202612${day}`, { prerelease: true });
    await launch();
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.12.1')]));
    cleanupUpdater();
    _resetForTesting();

    mockGetVersion.mockReturnValue('1.13.0-beta.20');
    await launch();
    await checkForUpdatesNow(null);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });
    cleanupUpdater();
    downloads.length = 0;

    vi.resetModules();
    vi.stubGlobal('__OUIJIT_NIGHTLY__', true);
    try {
      const nightly = await import('../updater');
      mockGetVersion.mockReturnValue('1.13.0-nightly.20261220');
      publish('v1.14.0');
      publish('v1.14.0-beta.1', { prerelease: true });
      await nightly.initUpdater(mockWindow, settings, hooks);
      await vi.waitFor(() => expect(downloads).toEqual([zipOf('nightly-1.13.0-nightly.20261223')]));
      downloadCompletes('1.13.0-nightly.20261223');
      await vi.waitFor(() =>
        expect(lastPrompt()).toMatchObject({ message: 'Ouijit Nightly 1.13.0-nightly.20261223 is ready to install' }),
      );

      await nightly.checkForLinuxUpdate(mockWindow);
      expect(mockTypedPush).toHaveBeenCalledWith('update-available', {
        version: '1.13.0-nightly.20261223',
        url: 'https://github.com/ouijit/ouijit/releases/tag/nightly-1.13.0-nightly.20261223',
      });
      nightly.cleanupUpdater();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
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
    cancelUpdate();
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
      response.end(JSON.stringify({ url: 'http://127.0.0.1/ouijit-darwin-arm64.zip', name: '1.1.0 test build 1' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return Object.assign(feed, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/feed` });
  }
  const servers: http.Server[] = [];
  afterEach(() => servers.splice(0).forEach((server) => server.close()));

  const offered = () =>
    mockShowMessageBox.mock.calls.map(([options]) => options as { message: string; detail: string; buttons: string[] });

  it('Check for Updates from a feed on this computer offers its build at once, and after Update only toasts follow until it installs; it looks up no release', async () => {
    await launch();
    const feed = await testFeed();
    process.env.OUIJIT_UPDATE_FEED = 'http://192.168.1.20:9/feed';
    await checkForUpdatesNow(null);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });

    const releaseLookups = () =>
      mockFetch.mock.calls.filter(([url]) => String(url).startsWith('https://api.github.com')).length;
    const lookups = releaseLookups();
    process.env.OUIJIT_UPDATE_FEED = feed.url;
    feed.offers = false;
    await checkForUpdatesNow(null);
    expect(lastStatus()).toEqual({ kind: 'up-to-date' });

    process.env.OUIJIT_UPDATE_FEED = 'http://127.0.0.1:9/feed';
    await checkForUpdatesNow(null);
    expect(lastStatus()).toEqual({ kind: 'failed' });
    expect(mockShowMessageBox).not.toHaveBeenCalled();
    expect(mockCheckForUpdates).not.toHaveBeenCalled();

    process.env.OUIJIT_UPDATE_FEED = feed.url;
    feed.offers = true;
    await checkForUpdatesNow(null);
    expect(offered()).toEqual([
      expect.objectContaining({
        message: 'Ouijit 1.1.0 is available',
        detail: `You have 1.0.0. From ${feed.url}.`,
        buttons: ['Update', 'Later'],
      }),
    ]);
    expect(mockCheckForUpdates).not.toHaveBeenCalled();

    mockShowMessageBox.mockResolvedValue({ response: 0 });
    const first = checkForUpdatesNow(null);
    const second = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(downloads).toHaveLength(1));
    expect(lastStatus()).toEqual({ kind: 'downloading', version: '1.1.0' });
    downloadCompletes('1.1.0 test build 1');
    await Promise.all([first, second]);
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(restarting).toBe(1);
    expect(offered()).toHaveLength(2);

    const again = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(downloads).toHaveLength(2));
    downloadCompletes('1.1.0 test build 2');
    await again;

    publish('v1.2.0');
    await hourPasses();
    expect(releaseLookups()).toBe(lookups);
  });

  it('Check for Updates offers a release at once, naming a chat mid-turn: Update When Done waits for it as a toast, Update Now stops several, and neither asks twice', async () => {
    await launch();
    publish('v1.1.0');
    busy = [{ id: 'a', label: 'Stream audio' }];
    mockShowMessageBox.mockResolvedValue({ response: 0 });

    const check = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.1.0')]));
    expect(offered()).toEqual([
      expect.objectContaining({
        message: 'Ouijit 1.1.0 is available',
        detail: 'You have 1.0.0.\n\n“Stream audio” is still working. Ouijit can update once it finishes.',
        buttons: ['Update When Done', 'Update Now', 'Later'],
        cancelId: 2,
      }),
    ]);
    expect(statuses()).toEqual([{ kind: 'checking' }, { kind: 'done' }, { kind: 'downloading', version: '1.1.0' }]);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    downloadCompletes('1.1.0');
    await check;
    expect(lastStatus()).toEqual({ kind: 'restart-waiting', chats: 1 });
    busy = [...busy, { id: 'b', label: 'Docs' }];
    await vi.advanceTimersByTimeAsync(1000);
    expect(lastStatus()).toEqual({ kind: 'restart-waiting', chats: 2 });
    busy = [];
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(1);
    expect(interrupted).toEqual([]);
    expect(offered()).toHaveLength(1);

    busy = [
      { id: 'a', label: 'Stream audio' },
      { id: 'b', label: 'Docs' },
    ];
    mockShowMessageBox.mockResolvedValue({ response: 1 });
    await checkForUpdatesNow(null);
    expect(offered()[1].detail).toBe(
      'You have 1.0.0.\n\n2 chats are still working. Ouijit can update once they finish.',
    );
    expect(interrupted).toEqual(['a', 'b']);
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(2);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  it('Later downloads nothing, and Cancel on the download toast keeps the update from installing, which the next check offers without downloading again', async () => {
    await launch();
    publish('v1.1.0');
    await checkForUpdatesNow(null);
    expect(mockCheckForUpdates).not.toHaveBeenCalled();
    expect(lastStatus()).toEqual({ kind: 'done' });

    mockShowMessageBox.mockResolvedValue({ response: 0 });
    const check = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(lastStatus()).toEqual({ kind: 'downloading', version: '1.1.0' }));
    cancelUpdate();
    expect(lastStatus()).toEqual({ kind: 'done' });
    downloadCompletes('1.1.0');
    await check;
    expect(lastStatus()).toEqual({ kind: 'done' });
    expect(mockQuitAndInstall).not.toHaveBeenCalled();
    expect(offered()).toHaveLength(2);

    await checkForUpdatesNow(null);
    expect(offered()).toHaveLength(3);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('Check for Updates says it could not check when Squirrel goes quiet, before or during the download, after the one offer', async () => {
    await launch();
    const feed = await testFeed();
    process.env.OUIJIT_UPDATE_FEED = feed.url;
    mockShowMessageBox.mockResolvedValue({ response: 0 });
    mockCheckForUpdates.mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });

    const silent = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(mockCheckForUpdates).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(60_000);
    await silent;
    expect(lastStatus()).toEqual({ kind: 'failed' });

    mockCheckForUpdates.mockImplementation(() => updaterHandlers.get('update-available')?.());
    const stalled = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(mockCheckForUpdates).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lastStatus()).toMatchObject({ kind: 'downloading' });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await stalled;
    expect(lastStatus()).toEqual({ kind: 'failed' });
    expect(offered()).toHaveLength(2);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();
  });

  it('Check for Updates during a download already under way offers it, then joins the download with the toast instead of starting another', async () => {
    publish('v1.1.0');
    await launch();
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.1.0')]));
    mockShowMessageBox.mockResolvedValue({ response: 0 });

    const check = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(lastStatus()).toEqual({ kind: 'downloading', version: '1.1.0' }));
    downloadCompletes('1.1.0');
    await check;
    expect(offered().map((options) => options.message)).toEqual(['Ouijit 1.1.0 is available']);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(1);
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

    const check = checkForUpdatesNow(null);
    await vi.waitFor(() => expect(downloads).toHaveLength(2));
    downloadCompletes('1.1.0');
    await check;
    expect(mockQuitAndInstall).toHaveBeenCalledTimes(2);
    expect(mockShowMessageBox).toHaveBeenCalledTimes(2);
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
});
