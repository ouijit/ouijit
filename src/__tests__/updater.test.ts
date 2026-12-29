import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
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
import { InstallWindow, REOPENED, openRightVersion, thisWindow } from '../updates/window';
import { semverGt } from '../utils/semver';
import { writeFakeExecutable } from './fakeExecutable';
import { betaVersionProblem } from '../../scripts/check-beta-version.mjs';
import type { AppSettings } from '../ipc/appIpc';
import type { InstallKind } from '../updates/installKind';

const mockGetVersion = vi.fn(() => '1.0.0');
const mockFetch = vi.fn();
const mockTypedPush = vi.fn();
const mockCheckForUpdates = vi.fn();
const mockQuitAndInstall = vi.fn();
const mockRelaunch = vi.fn();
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
    relaunch: (...args: unknown[]) => mockRelaunch(...args),
    quit: () => {},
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
  const assets = [
    'darwin-arm64.zip',
    'darwin-arm64.dmg',
    'darwin-x64.zip',
    'darwin-x64.dmg',
    'linux-x64.zip',
    'linux-x64.tar.xz',
    'linux-x64.manifest',
  ].map((suffix) => ({
    name: `ouijit-${suffix}`,
    browser_download_url: `https://github.com/ouijit/ouijit/releases/download/${tag}/ouijit-${suffix}`,
  }));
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
    const perPage = Number(searchParams.get('per_page') ?? 30);
    const from = (Number(searchParams.get('page') ?? 1) - 1) * perPage;
    return respond(200, visible.slice(from, from + perPage));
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
  `https://github.com/ouijit/ouijit/releases/download/${tag}/ouijit-darwin-${process.arch}.zip`;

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
  const check = (kind: InstallKind = 'by-hand') => checkForLinuxUpdate(mockWindow, async () => kind);

  beforeEach(() => {
    _resetForTesting();
    mockGetVersion.mockReturnValue('1.12.0');
  });

  it('tells a release build about a newer release once, and never about a beta', async () => {
    publish('v1.12.0');
    publish('v1.13.0-beta.1', { prerelease: true });
    publish('v1.13.0-beta.2');
    await check();
    expect(mockTypedPush).not.toHaveBeenCalled();

    publish('v1.12.1');
    await check();
    await check();
    expect(mockTypedPush).toHaveBeenCalledTimes(1);
    expect(mockTypedPush).toHaveBeenCalledWith('update-available', {
      version: '1.12.1',
      how: expect.stringContaining('curl -fsSL https://ouijit.com/install.sh | sh'),
      action: { label: 'Copy Command', copy: 'curl -fsSL https://ouijit.com/install.sh | sh' },
    });
  });

  it('tells a beta build about newer betas, and never about a release', async () => {
    mockGetVersion.mockReturnValue('1.13.0-beta.1');
    publish('v1.13.0-beta.1', { prerelease: true });
    publish('v1.12.1');
    await check();
    expect(mockTypedPush).not.toHaveBeenCalled();

    publish('v1.13.0-beta.2', { prerelease: true });
    await check();
    // The install script has only stable releases.
    expect(mockTypedPush.mock.lastCall![1].action).toEqual({
      label: 'Download',
      url: 'https://github.com/ouijit/ouijit/releases/tag/v1.13.0-beta.2',
    });
    publish('v1.13.0');
    publish('v2.0.0');
    await check();
    expect(mockTypedPush.mock.calls.map(([, payload]) => payload.version)).toEqual(['1.13.0-beta.2']);
  });

  it('finds the latest release behind any number of other channels’', async () => {
    publish('v1.11.0');
    publish('v1.12.1');
    for (let night = 1; night <= 40; night++) publish(`nightly-1.13.0-${night}`);
    for (let beta = 1; beta <= 30; beta++) publish(`v1.13.0-beta.${beta}`, { prerelease: true });
    await check();
    expect(mockTypedPush.mock.calls.map(([, notice]) => notice.version)).toEqual(['1.12.1']);

    mockTypedPush.mockClear();
    mockGetVersion.mockReturnValue('1.12.1');
    await check();
    expect(mockTypedPush).not.toHaveBeenCalled();
  });

  it('tells an AUR copy that its package has ended, and runs the install command for a release but not a beta', async () => {
    const command = { run: 'curl -fsSL https://ouijit.com/install.sh | sh', cwd: os.homedir() };
    const notice = async () => {
      _resetForTesting();
      await check('pacman');
      return mockTypedPush.mock.lastCall![1];
    };
    publish('v1.12.1');
    expect(await notice()).toEqual({
      version: '1.12.1',
      how: expect.stringMatching(/AUR package is no longer maintained.*projects and data carry over/),
      action: { label: 'Install', ...command },
    });

    mockGetVersion.mockReturnValue('1.13.0-beta.1');
    publish('v1.13.0-beta.2', { prerelease: true });
    expect(await notice()).toEqual({
      version: '1.13.0-beta.2',
      how: 'The AUR package is no longer maintained.',
      action: { label: 'Download', url: 'https://github.com/ouijit/ouijit/releases/tag/v1.13.0-beta.2' },
    });
  });

  it.skipIf(process.platform !== 'linux')('runs the install command from Check for Updates… too', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-pacman-'));
    writeFakeExecutable(path.join(bin, 'pacman'), '#!/bin/sh\n');
    vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    isPackaged = true;
    publish('v1.12.1');
    await initUpdater(mockWindow, settings, NO_CHATS);
    mockShowMessageBox.mockResolvedValueOnce({ response: 0 });
    await checkForUpdatesNow(mockWindow);
    expect(mockShowMessageBox.mock.lastCall!.at(-1)).toMatchObject({
      detail: expect.stringContaining('The AUR package is no longer maintained.'),
      buttons: ['Install', 'Later'],
    });
    expect(mockTypedPush.mock.lastCall!.slice(-2)).toEqual([
      'update-run',
      { run: 'curl -fsSL https://ouijit.com/install.sh | sh', cwd: os.homedir() },
    ]);
    cleanupUpdater();
    isPackaged = false;
    vi.unstubAllEnvs();
    fs.rmSync(bin, { recursive: true });
  });

  it('carries on through an API error or a network failure', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403 });
    await check();
    mockFetch.mockRejectedValueOnce(new Error('network failure'));
    await check();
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

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('a copy the install script made', () => {
  let root: string;
  const realExecutable = process.execPath;

  beforeEach(() => {
    _resetForTesting();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-managed-'));
    fs.mkdirSync(path.join(root, 'versions/1.0.0'), { recursive: true });
    record(['1.0.0']);
    fs.symlinkSync('versions/1.0.0', path.join(root, 'current'));
    process.execPath = path.join(root, 'versions/1.0.0/ouijit');
    isPackaged = true;
    mockGetVersion.mockReturnValue('1.0.0');
  });
  afterEach(() => {
    cleanupUpdater();
    vi.useRealTimers();
    process.execPath = realExecutable;
    isPackaged = false;
    stored.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function record(versions: string[]): void {
    const lists = { staging: [], temporary: [], folders: [], files: [], startupFiles: [] };
    fs.writeFileSync(path.join(root, 'install.json'), JSON.stringify({ schema: 1, app: 'ouijit', versions, ...lists }));
  }

  it('asks again in the background for an update the user picked and the network lost', async () => {
    publish('v1.0.1');
    let manifestsAsked = 0;
    mockFetch.mockImplementation((url: string, init?: RequestInit) => {
      if (!url.endsWith('.manifest')) return github(url, init);
      manifestsAsked++;
      return Promise.reject(new Error('offline'));
    });
    stored.set('disableUpdates', '1');
    await initUpdater(mockWindow, settings, NO_CHATS);
    mockShowMessageBox.mockResolvedValueOnce({ response: 0 });
    await checkForUpdatesNow(mockWindow);
    expect(mockTypedPush.mock.lastCall).toEqual(['update-status', { kind: 'failed', reason: undefined }]);
    expect(manifestsAsked).toBe(1);

    stored.delete('disableUpdates');
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    await vi.waitFor(() => expect(manifestsAsked).toBe(2));
  });

  /** A version as it is once its download has been checked. */
  function ready(version: string): void {
    const versions = ['1.0.0', version];
    for (const name of versions) {
      fs.mkdirSync(path.join(root, 'versions', name), { recursive: true });
      fs.writeFileSync(path.join(root, 'versions', name, '.checked'), '');
      writeFakeExecutable(path.join(root, 'versions', name, 'ouijit'), '#!/bin/sh\n');
    }
    record(versions);
  }

  it('interrupts no chat for a restart that another open window rules out', async () => {
    const other = new InstallWindow(root, '1.0.0');
    for (const window of [other, thisWindow()!]) expect(window.instead()).toBeNull();
    ready('1.0.1');
    publish('v1.0.1');
    const interrupted: string[] = [];
    const restarting: boolean[] = [];
    await initUpdater(mockWindow, settings, {
      busyChats: async () => [{ id: 'a', label: 'A' }],
      interrupt: async (id) => void interrupted.push(id),
      restarting: (now) => void restarting.push(now),
    });
    mockShowMessageBox.mockResolvedValue({ response: 1 });
    await checkForUpdatesNow(mockWindow);
    const status = ['update-status', { kind: 'failed', reason: expect.stringMatching(/more than once/) }];
    await vi.waitFor(() => expect(mockTypedPush.mock.lastCall).toEqual(status));
    expect([interrupted, restarting, mockRelaunch.mock.calls]).toEqual([[], [], []]);

    other.close();
    await checkForUpdatesNow(mockWindow);
    await vi.waitFor(() => expect(mockRelaunch).toHaveBeenCalledTimes(1));
    expect([interrupted, restarting]).toEqual([['a'], [true]]);
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('versions/1.0.1');
    thisWindow()!.close();
  });

  it('does not restart once chats are done while another window is open, and does with it closed', async () => {
    const other = new InstallWindow(root, '1.0.0');
    for (const window of [other, thisWindow()!]) expect(window.instead()).toBeNull();
    ready('1.0.1');
    publish('v1.0.1');
    let busy = [{ id: 'a', label: 'A' }];
    const restarting: boolean[] = [];
    await initUpdater(mockWindow, settings, {
      busyChats: async () => busy,
      interrupt: async () => {},
      restarting: (now) => void restarting.push(now),
    });
    const whenDone = async () => {
      busy = [{ id: 'a', label: 'A' }];
      mockShowMessageBox.mockResolvedValue({ response: 0 });
      await checkForUpdatesNow(mockWindow);
      const waits = ['update-status', { kind: 'restart-waiting', chats: 1 }];
      await vi.waitFor(() => expect(mockTypedPush.mock.lastCall).toEqual(waits));
      busy = [];
    };

    await whenDone();
    const status = ['update-status', { kind: 'failed', reason: expect.stringMatching(/more than once/) }];
    await vi.waitFor(() => expect(mockTypedPush.mock.lastCall).toEqual(status), 5000);
    expect([restarting, mockRelaunch.mock.calls]).toEqual([[], []]);
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('versions/1.0.0');

    other.close();
    await whenDone();
    await vi.waitFor(() => expect(mockRelaunch).toHaveBeenCalledTimes(1), 5000);
    expect(restarting).toEqual([true]);
    expect(fs.readlinkSync(path.join(root, 'current'))).toBe('versions/1.0.1');
    // From here until this window has gone no other can open.
    expect(spawnSync('flock', ['-n', path.join(root, '.starting'), 'true']).status).toBe(1);
    thisWindow()!.close();
  });

  it('refuses to start while another process keeps the lock, with nothing opened in its place', async () => {
    ready('1.0.1');
    const holder = new InstallWindow(root, '1.0.0');
    expect(holder.leave()).toBe(true);
    const relaunch = vi.fn();
    expect(openRightVersion(relaunch, 0.2)).toBe('refused');
    expect(relaunch).not.toHaveBeenCalled();
    holder.close();
    expect(openRightVersion(relaunch)).toBe('reopened');
    thisWindow()!.close();
  });

  it('does not start from a damaged install, and does where there is no record at all', () => {
    const file = path.join(root, 'install.json');
    const lock = path.join(root, '.starting');
    const relaunch = vi.fn();
    const whole = fs.readFileSync(file, 'utf8');
    for (const text of ['', '{"schema": 1, "app": "ouijit"}', whole.replace('1.0.0', '0.9.0')]) {
      fs.writeFileSync(file, text);
      expect(openRightVersion(relaunch), text).toBe('damaged');
    }
    fs.writeFileSync(file, whole);
    for (const name of ['.starting', '.open']) {
      fs.symlinkSync('install.json', path.join(root, name));
      expect(openRightVersion(relaunch), name).toBe('damaged');
      fs.rmSync(path.join(root, name));
    }
    fs.rmSync(file);
    fs.symlinkSync('gone', file);
    expect(openRightVersion(relaunch)).toBe('damaged');
    fs.rmSync(file);
    expect(openRightVersion(relaunch)).toBe('start');
    expect(fs.existsSync(lock)).toBe(false);
    expect(relaunch).not.toHaveBeenCalled();
  });

  it('does not start without its lock when a damaged record is repaired as it looks', () => {
    const file = path.join(root, 'install.json');
    const repaired = path.join(root, 'repaired');
    fs.renameSync(file, repaired);
    spawnSync('mkfifo', [file]);
    // Whoever reads it first gets a damaged one, and the next a whole one.
    const repair = 'exec 3>"$0"; mv "$1" "$0"; echo "{" >&3';
    spawn('sh', ['-c', repair, file, repaired], { stdio: 'ignore' });
    const relaunch = vi.fn();
    expect(openRightVersion(relaunch)).toBe('damaged');
    expect(fs.existsSync(repaired)).toBe(false);

    expect(openRightVersion(relaunch)).toBe('start');
    expect(spawnSync('flock', ['-n', path.join(root, '.open'), 'true']).status).toBe(1);
    thisWindow()!.close();
  });

  it('opens the newest version in place of an older one, and does not go on doing so', () => {
    ready('1.0.1');
    const relaunch = vi.fn();
    const args = process.argv;
    try {
      process.argv = ['ouijit', '--here'];
      expect(openRightVersion(relaunch)).toBe('reopened');
      expect(relaunch).toHaveBeenCalledWith(path.join(root, 'versions/1.0.1/ouijit'), ['--here', REOPENED]);
      thisWindow()!.close();
      process.argv = ['ouijit', REOPENED, REOPENED, REOPENED];
      expect(openRightVersion(relaunch)).toBe('start');
      expect(relaunch).toHaveBeenCalledTimes(1);

      // Nor does it keep others from opening when `current` cannot be switched.
      thisWindow()!.close();
      process.argv = ['ouijit'];
      fs.rmSync(path.join(root, 'current'));
      fs.symlinkSync('versions/1.0.0', path.join(root, 'current'));
      fs.chmodSync(root, 0o555);
      expect(openRightVersion(relaunch)).toBe('start');
      expect(spawnSync('flock', ['-n', path.join(root, '.starting'), 'true']).status).toBe(0);
    } finally {
      process.argv = args;
      fs.chmodSync(root, 0o755);
      thisWindow()!.close();
    }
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
    restarting: (now) => void (restarting += now ? 1 : 0),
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

  it('with a background service that never answers, still finds an update and offers it', async () => {
    const unanswered = () => Promise.reject(new Error('Ouijit’s background service is not answering'));
    publish('v1.0.1');
    await initUpdater(mockWindow, { get: unanswered, set: unanswered }, hooks);
    await vi.waitFor(() => expect(downloads).toEqual([zipOf('v1.0.1')]));
    downloadCompletes('1.0.1');
    await vi.waitFor(() => expect(lastPrompt()?.message).toBe('Ouijit 1.0.1 is ready to install'));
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
    const server = http.createServer((_request, response) => {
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
