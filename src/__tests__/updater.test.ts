import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { autoUpdater } from 'electron';
import { checkForLinuxUpdate, checkForUpdatesNow, initUpdater, cleanupUpdater, _resetForTesting } from '../updater';
import { semverGt } from '../utils/semver';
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

describe('semverGt', () => {
  it('returns true when a > b (patch)', () => {
    expect(semverGt('1.0.1', '1.0.0')).toBe(true);
  });

  it('returns true when a > b (minor)', () => {
    expect(semverGt('1.1.0', '1.0.9')).toBe(true);
  });

  it('returns true when a > b (major)', () => {
    expect(semverGt('2.0.0', '1.9.9')).toBe(true);
  });

  it('returns false when equal', () => {
    expect(semverGt('1.0.0', '1.0.0')).toBe(false);
  });

  it('returns false when a < b', () => {
    expect(semverGt('1.0.0', '1.0.1')).toBe(false);
  });

  it('handles double-digit segments correctly', () => {
    expect(semverGt('1.0.10', '1.0.9')).toBe(true);
    expect(semverGt('1.0.2', '1.0.10')).toBe(false);
  });
});

describe('checkForLinuxUpdate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTesting();
    mockGetVersion.mockReturnValue('1.0.0');
  });

  it('pushes update-available when newer version exists', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tag_name: 'v1.1.0', html_url: 'https://github.com/ouijit/ouijit/releases/v1.1.0' }),
    });

    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).toHaveBeenCalledWith('update-available', {
      version: '1.1.0',
      url: 'https://github.com/ouijit/ouijit/releases/v1.1.0',
    });
  });

  it('strips v prefix from tag_name', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tag_name: 'v2.0.0', html_url: 'https://example.com' }),
    });

    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).toHaveBeenCalledWith('update-available', {
      version: '2.0.0',
      url: 'https://example.com',
    });
  });

  it('does not push when current version matches latest', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tag_name: 'v1.0.0', html_url: 'https://example.com' }),
    });

    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).not.toHaveBeenCalled();
  });

  it('does not push when current version is newer', async () => {
    mockGetVersion.mockReturnValue('2.0.0');
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tag_name: 'v1.0.0', html_url: 'https://example.com' }),
    });

    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).not.toHaveBeenCalled();
  });

  it('suppresses duplicate notifications for same version', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ tag_name: 'v1.1.0', html_url: 'https://example.com' }),
    });

    await checkForLinuxUpdate(mockWindow);
    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).toHaveBeenCalledTimes(1);
  });

  it('handles non-ok response without throwing', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 403 });

    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).not.toHaveBeenCalled();
  });

  it('handles network errors without throwing', async () => {
    mockFetch.mockRejectedValue(new Error('network failure'));

    await checkForLinuxUpdate(mockWindow);

    expect(mockTypedPush).not.toHaveBeenCalled();
  });
});

describe('initUpdater opt-out gates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetForTesting();
    isPackaged = false;
    delete process.env.OUIJIT_DISABLE_UPDATES;
  });

  it('returns early when OUIJIT_DISABLE_UPDATES=1', async () => {
    process.env.OUIJIT_DISABLE_UPDATES = '1';
    await initUpdater(mockWindow, settings, async () => undefined);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns early in dev mode (not packaged)', async () => {
    await initUpdater(mockWindow, settings, async () => undefined);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('macOS update checks', () => {
  const latestRelease = (tag: string) => ({
    ok: true,
    json: () => Promise.resolve({ tag_name: tag, html_url: 'https://example.com' }),
  });

  const hourPasses = () => vi.advanceTimersByTimeAsync(60 * 60 * 1000);

  let chatsDecided: (go: boolean) => void = () => undefined;
  const beforeInstall = () => new Promise<boolean>((resolve) => (chatsDecided = resolve));

  const launch = async () => {
    await initUpdater(mockWindow, settings, beforeInstall);
    await vi.advanceTimersByTimeAsync(0);
  };

  const downloadCompletes = (releaseName?: string) =>
    updaterHandlers.get('update-downloaded')?.(undefined, undefined, releaseName);

  const realPlatform = process.platform;
  const setPlatform = (platform: string) =>
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });

  beforeEach(() => {
    vi.clearAllMocks();
    updaterHandlers.clear();
    _resetForTesting();
    vi.useFakeTimers();
    delete process.env.OUIJIT_DISABLE_UPDATES;
    process.env.OUIJIT_UPDATE_FEED = '';
    isPackaged = true;
    setPlatform('darwin');
    mockGetVersion.mockReturnValue('1.0.0');
    mockShowMessageBox.mockResolvedValue({ response: 1 });
  });

  afterEach(() => {
    cleanupUpdater();
    vi.useRealTimers();
    isPackaged = false;
    setPlatform(realPlatform);
    delete process.env.OUIJIT_UPDATE_FEED;
  });

  it('asks for a given release only once, however long it stays the latest', async () => {
    mockFetch.mockResolvedValue(latestRelease('v1.1.0'));

    await launch();
    await hourPasses();
    await hourPasses();

    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  it('does not ask again while the restart prompt sits deferred', async () => {
    mockFetch.mockResolvedValue(latestRelease('v1.1.0'));
    await launch();

    downloadCompletes('v1.1.0');
    await hourPasses();
    await hourPasses();

    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(mockShowMessageBox).toHaveBeenCalledTimes(1);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();
  });

  it('asks again once a newer release ships', async () => {
    mockFetch.mockResolvedValue(latestRelease('v1.1.0'));
    await launch();

    mockFetch.mockResolvedValue(latestRelease('v1.2.0'));
    await hourPasses();

    expect(mockCheckForUpdates).toHaveBeenCalledTimes(2);
  });

  it('skips the download when the release lookup fails, and recovers next hour', async () => {
    mockFetch.mockRejectedValue(new Error('network failure'));
    await launch();

    expect(mockCheckForUpdates).not.toHaveBeenCalled();

    mockFetch.mockResolvedValue(latestRelease('v1.1.0'));
    await hourPasses();

    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  it('installs the staged update when the user picks Restart, once its chats are done, and not if the wait is cancelled', async () => {
    mockShowMessageBox.mockResolvedValue({ response: 0 });
    mockFetch.mockResolvedValue(latestRelease('v1.1.0'));
    await launch();

    downloadCompletes('v1.1.0');
    await vi.advanceTimersByTimeAsync(0);
    chatsDecided(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();

    downloadCompletes('v1.1.0');
    await vi.advanceTimersByTimeAsync(0);
    expect(mockQuitAndInstall).not.toHaveBeenCalled();
    chatsDecided(true);
    await vi.waitFor(() => expect(mockQuitAndInstall).toHaveBeenCalled());
  });

  it('Check for Updates takes a test build from a feed on this computer, past the release gate, and names it before installing', async () => {
    mockFetch.mockResolvedValue(latestRelease('v1.0.0'));
    await launch();
    mockCheckForUpdates.mockClear();
    vi.mocked(autoUpdater.setFeedURL).mockClear();
    const feedsAsked = () => vi.mocked(autoUpdater.setFeedURL).mock.calls.map(([options]) => options.url);

    process.env.OUIJIT_UPDATE_FEED = 'http://192.168.1.20:47613/feed';
    await checkForUpdatesNow(null);
    expect(mockCheckForUpdates).not.toHaveBeenCalled();
    expect(mockShowMessageBox).toHaveBeenLastCalledWith(expect.objectContaining({ message: "You're up to date" }));

    process.env.OUIJIT_UPDATE_FEED = 'http://127.0.0.1:47613/feed';
    await checkForUpdatesNow(null);
    expect(mockCheckForUpdates).toHaveBeenCalledTimes(1);
    expect(feedsAsked()).toEqual(['http://127.0.0.1:47613/feed']);

    mockShowMessageBox.mockResolvedValue({ response: 0 });
    downloadCompletes('1.0.0 test build 20261214T0500');
    await vi.waitFor(() =>
      expect(mockShowMessageBox).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: 'Ouijit 1.0.0 test build 20261214T0500 is ready to install',
          detail: 'From http://127.0.0.1:47613/feed. Restart to finish updating.',
        }),
      ),
    );
    chatsDecided(true);
    await vi.waitFor(() => expect(mockQuitAndInstall).toHaveBeenCalled());

    // The hourly check goes back to the releases' feed.
    mockFetch.mockResolvedValue(latestRelease('v1.1.0'));
    await hourPasses();
    expect(feedsAsked().at(-1)).toBe('https://update.electronjs.org/ouijit/ouijit/darwin-' + process.arch + '/1.0.0');
  });
});
