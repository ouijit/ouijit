import { app, BrowserWindow, ipcMain, Menu, dialog, nativeTheme, shell } from 'electron';
import path from 'node:path';
import { createHash } from 'node:crypto';
import started from 'electron-squirrel-startup';
import log from './log';
import { setLogger, type Logger } from './logger';
import { setUserDataPath, getDbPath, setCliPath, setDevResourcesRoot, setWorktreesRoot } from './paths';
import { setTrashItem } from './platform';
import { registerIpcHandlers, cleanupIpc } from './ipc/register';
import { purgeTrash } from './trash';
import { cancelAllClones } from './services/cloneRegistry';
import { abortLensRuns } from './lens/runRegistry';
import { getApiPort } from './apiPort';
import { getActiveSessionCount } from './ptyManager';
import { typedPush } from './ipc/helpers';
import * as fs from 'node:fs';
import { initDatabase, getDatabase, closeDatabase } from './db/database';
import { ProjectRepo } from './db/repos/projectRepo';
import { TaskRepo } from './db/repos/taskRepo';
import { HookRepo } from './db/repos/hookRepo';
import { importAll } from './services/dataImportService';
import { initUpdater, cancelRelaunch, cleanupUpdater } from './updater';
import { checkHealth } from './healthCheck';
import { setGlobalSetting } from './db';
import { GlobalSettingsRepo } from './db/repos/globalSettingsRepo';
import { THEME_PREFERENCE_KEY, WINDOW_BACKGROUND_KEY, isWindowBackgroundColor } from './theme/themes';
import {
  CAPTURE_READY_SENTINEL,
  CAPTURE_WINDOW_HEIGHT,
  CAPTURE_WINDOW_WIDTH,
  getCaptureToken,
  isCaptureMode,
} from './capture/captureMode';
import { seedCaptureFixture } from './capture/fixture';
import { issueCommandToken, issueToken, registerStaticToken } from './apiAuth';
import { useRecordedAgents } from './chat/e2eAgent';
import { buildAppMenu } from './appMenu';
import { loadUserEnv } from './userEnv';
import { enableChatOnFirstLaunch } from './onboarding';
import { registerProjectIconScheme, serveProjectIcons } from './projectIcons';

function createElectronLogAdapter(electronLog: typeof log): Logger {
  return {
    info: (msg, meta?) => (meta ? electronLog.info(msg, meta) : electronLog.info(msg)),
    warn: (msg, meta?) => (meta ? electronLog.warn(msg, meta) : electronLog.warn(msg)),
    error: (msg, meta?) => (meta ? electronLog.error(msg, meta) : electronLog.error(msg)),
    scope: (name) => {
      const scoped = electronLog.scope(name);
      const scopedLogger: Logger = {
        info: (msg, meta?) => (meta ? scoped.info(msg, meta) : scoped.info(msg)),
        warn: (msg, meta?) => (meta ? scoped.warn(msg, meta) : scoped.warn(msg)),
        error: (msg, meta?) => (meta ? scoped.error(msg, meta) : scoped.error(msg)),
        scope: (subName) => createElectronLogAdapter(electronLog).scope(`${name}:${subName}`),
      };
      return scopedLogger;
    },
  };
}

const appLog = log.scope('app');

// Suppress Chromium/DevTools errors for features not available in Electron
app.commandLine.appendSwitch('disable-features', 'Autofill,AutofillServerCommunication');

// Prevent EPIPE crashes when stdout/stderr aren't connected (packaged app launched from Finder/Dock)
process.stdout?.on?.('error', () => {});
process.stderr?.on?.('error', () => {});

// Before anything looks for a binary or starts a process.
loadUserEnv();

// Allow E2E tests to isolate userData and task worktrees per instance
if (process.env.OUIJIT_TEST_USER_DATA) {
  app.setPath('userData', process.env.OUIJIT_TEST_USER_DATA);
  setUserDataPath(process.env.OUIJIT_TEST_USER_DATA);
  // git reports worktree paths with symlinks resolved (macOS tmpdirs sit
  // under /var -> /private/var), and listWorktrees matches them by prefix.
  fs.mkdirSync(process.env.OUIJIT_TEST_USER_DATA, { recursive: true });
  setWorktreesRoot(path.join(fs.realpathSync(process.env.OUIJIT_TEST_USER_DATA), 'worktrees'));
} else if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
  // Isolate dev state per worktree so multiple dev instances can run in parallel
  // without stomping on each other (and without touching production).
  const repoHash = createHash('sha256').update(app.getAppPath()).digest('hex').slice(0, 8);
  const devPath = `${app.getPath('userData')}-dev-${repoHash}`;
  app.setPath('userData', devPath);
  setUserDataPath(devPath);
  appLog.info('dev instance', {
    repoPath: app.getAppPath(),
    devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
    userDataPath: devPath,
  });
} else {
  setUserDataPath(app.getPath('userData'));
}

// Set CLI path so PTY sessions can find the bundled ouijit CLI
if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
  setCliPath(path.join(app.getAppPath(), 'dist-cli', 'ouijit.js'));
  // Resolve vendored binaries/resources (nono, agent packs) from the repo
  // checkout so dev matches packaged builds instead of falling back to
  // whatever happens to be on PATH.
  setDevResourcesRoot(path.join(app.getAppPath(), 'resources'));
} else {
  setCliPath(path.join(app.getAppPath(), 'cli', 'ouijit.js'));
}

let mainWindow: BrowserWindow | null = null;
let quitConfirmed = false;

// Playwright drives the page over CDP, which needs neither a visible window
// nor OS focus, so the suite runs without taking the screen from the user.
// macOS only: on Linux the suite runs under xvfb, and there a never-mapped
// window renders so slowly that tests time out.
const backgroundE2E =
  process.platform === 'darwin' && process.env.OUIJIT_E2E === '1' && process.env.OUIJIT_E2E_HEADFUL !== '1';
if (backgroundE2E) app.setActivationPolicy('accessory');

// Reachable from the menu bar with no window open: macOS keeps the app alive
// after the last window closes, so this has to be able to make one.
function showAbout(): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  const window = mainWindow;

  if (window.isMinimized()) window.restore();
  if (!backgroundE2E) window.show();

  const push = () => typedPush(window, 'show-about', { version: app.getVersion() });
  if (window.webContents.isLoading()) window.webContents.once('did-finish-load', push);
  else push();
}

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

// First-launch fallbacks only: after the first theme apply the renderer
// mirrors the exact tokens.css --color-background into `ui:themeBackground`,
// which resolveWindowBackgroundColor prefers. The native window background
// has to match the renderer theme: the WebContents surface lags behind the
// native frame during live resize and a mismatched window background flashes
// through as bars on the bottom and right edges.
const DARK_WINDOW_BACKGROUND = '#1c1c1e';
const LIGHT_WINDOW_BACKGROUND = '#f5f5f7';

/**
 * Resolve the native window background from the persisted theme settings.
 * Any explicit preference uses the `ui:themeBackground` mirror (written by
 * src/theme/themeManager.ts on every theme apply), so retuning tokens.css
 * propagates here without touching the fallback constants. 'system' can't
 * trust the mirror: the OS appearance may have changed since the last run.
 */
const resolveWindowBackgroundColor = (): string => {
  const settings = new GlobalSettingsRepo(getDatabase());
  const preference = settings.get(THEME_PREFERENCE_KEY) ?? 'system';
  if (preference !== 'system') {
    const stored = settings.get(WINDOW_BACKGROUND_KEY);
    if (stored && isWindowBackgroundColor(stored)) return stored;
  }
  if (preference === 'dark') return DARK_WINDOW_BACKGROUND;
  if (preference === 'light') return LIGHT_WINDOW_BACKGROUND;
  return nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND;
};

const createWindow = (): BrowserWindow => {
  const backgroundColor = resolveWindowBackgroundColor();

  const isMac = process.platform === 'darwin';
  const isLinux = process.platform === 'linux';
  const captureMode = isCaptureMode();
  const width = captureMode ? CAPTURE_WINDOW_WIDTH : 1200;
  const height = captureMode ? CAPTURE_WINDOW_HEIGHT : 800;
  const window = new BrowserWindow({
    width,
    height,
    minWidth: captureMode ? width : 600,
    minHeight: captureMode ? height : 400,
    useContentSize: captureMode,
    // macOS: hidden title bar with inset traffic lights
    // Linux/Windows: use default frame (has native window controls)
    ...(isMac && { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 27 } }),
    // Linux needs explicit icon (macOS uses .icns from app bundle)
    ...(isLinux && { icon: path.join(__dirname, '..', '..', 'icon.png') }),
    backgroundColor,
    ...(backgroundE2E && { show: false }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      webviewTag: true,
      ...(backgroundE2E && { backgroundThrottling: false }),
    },
  });

  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
  }

  // Open the DevTools in development mode only — capture mode keeps them closed
  // so screenshots aren't polluted by the detached debugger window.
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL && !captureMode) {
    window.webContents.openDevTools();
  }

  // Capture mode: pin the window to a known position so the driver can use
  // screencapture -R with fixed coordinates (pid → window-id resolution via
  // System Events is fragile). Also emit a sentinel so logs still show the
  // load marker.
  if (captureMode) {
    window.setPosition(100, 50);
    window.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        process.stdout.write(`${CAPTURE_READY_SENTINEL}\n`);
      }, 250);
    });
  }

  // Prevent links from opening inside the Electron window.
  // Intercept window.open() calls (e.g. target="_blank" links) and open in
  // the system default browser instead of spawning an Electron popup.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Lock down <webview> elements used for browser panels. We strip node
  // integration, disable the preload script, and prevent new window spawns so
  // an embedded dev server page can't escape the sandbox.
  window.webContents.on('will-attach-webview', (_event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;

    // Only allow http(s) URLs. A bad src attribute can't ship us to a file:// page.
    if (!/^https?:\/\//i.test(params.src || '')) {
      params.src = 'about:blank';
    }
  });

  // Prevent the main window from navigating away to an external URL.
  window.webContents.on('will-navigate', (event, url) => {
    // Allow dev-server reloads but block everything else.
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL && url.startsWith(MAIN_WINDOW_VITE_DEV_SERVER_URL)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  window.on('enter-full-screen', () => {
    typedPush(window, 'fullscreen-change', true);
  });
  window.on('leave-full-screen', () => {
    typedPush(window, 'fullscreen-change', false);
  });
  // macOS sends a swipe only for three fingers, or two when its trackpad settings say so.
  window.on('swipe', (_event, direction) => {
    if (direction === 'right') typedPush(window, 'navigate', 'back');
    else if (direction === 'left') typedPush(window, 'navigate', 'forward');
  });
  window.on('app-command', (_event, command) => {
    if (command === 'browser-backward') typedPush(window, 'navigate', 'back');
    else if (command === 'browser-forward') typedPush(window, 'navigate', 'forward');
  });

  window.on('close', (e) => {
    if (quitConfirmed) return;

    const count = getActiveSessionCount();
    if (count === 0 || process.env.OUIJIT_E2E === '1') return;

    e.preventDefault();
    const s = count === 1 ? 'session' : 'sessions';
    dialog
      .showMessageBox(window, {
        type: 'question',
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: 'Quit Ouijit?',
        detail: `You have ${count} active terminal ${s} that will be terminated.`,
      })
      .then(({ response }) => {
        if (response === 0) {
          quitConfirmed = true;
          app.quit();
        }
      });
  });

  return window;
};

registerProjectIconScheme();

app.on('ready', async () => {
  log.initialize(); // Inject preload for renderer IPC bridge
  setLogger(createElectronLogAdapter(log));
  setTrashItem((p) => shell.trashItem(p));
  serveProjectIcons();
  appLog.info('app ready', { version: app.getVersion(), userData: app.getPath('userData') });

  // Initialize SQLite. In capture mode we skip the legacy-JSON import so
  // the user's real projects (read from ~/Ouijit/added-projects.json) don't
  // end up in the temp DB and displace the fixture.
  const db = initDatabase(getDbPath());
  if (!isCaptureMode()) {
    await importAll(db, new ProjectRepo(db), new TaskRepo(db), new HookRepo(db));
  }

  // Capture mode: register the driver's pre-shared token so it can hit the
  // REST API without needing to spawn a PTY first, and seed fixture data
  // into the temp DB.
  if (isCaptureMode()) {
    const token = getCaptureToken();
    if (token) registerStaticToken(token, 'capture-driver', 'host');

    const projectPath = process.env.OUIJIT_CAPTURE_PROJECT_PATH;
    const projectName = process.env.OUIJIT_CAPTURE_PROJECT_NAME;
    if (!projectPath || !projectName) {
      appLog.error('capture fixture missing OUIJIT_CAPTURE_PROJECT_PATH/NAME');
    } else {
      try {
        seedCaptureFixture(db, { projectPath, projectName });
      } catch (err) {
        appLog.error('capture fixture seed failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // The end-to-end suite drives terminals in a fresh profile each test, which would otherwise read as a first launch.
  if (!isCaptureMode() && process.env.OUIJIT_E2E !== '1') await enableChatOnFirstLaunch();

  if (process.env.OUIJIT_E2E === '1' && process.env.OUIJIT_E2E_CHAT) {
    await useRecordedAgents(process.env.OUIJIT_E2E_CHAT, process.env.OUIJIT_E2E_CHAT_RECORD === '1');
  }

  // A CLI task start reaches the renderer as a push, dropped if nothing is
  // listening yet, so e2e drivers get the API only once the renderer is.
  const rendererListening = new Promise<void>((resolve) => ipcMain.once('renderer:listening', () => resolve()));

  mainWindow = createWindow();
  await registerIpcHandlers(mainWindow);
  void purgeTrash({ all: false }).catch((error: unknown) =>
    appLog.warn('trash purge failed', { error: String(error) }),
  );

  // Read by the e2e `chat` tests through electronApp.evaluate. `tokenFor`
  // lets a test call the API as a session, Chat say, without taking the
  // session's own token away from it.
  if (process.env.OUIJIT_E2E === '1') {
    (globalThis as Record<string, unknown>).__ouijitE2EApi = {
      url: `http://127.0.0.1:${getApiPort()}`,
      tokenFor: (ptyId: string) => issueCommandToken(ptyId),
    };
    void rendererListening.then(() => {
      const e2eApi = { url: `http://127.0.0.1:${getApiPort()}`, token: issueToken('e2e-driver', 'host') };
      // Drivers poll for this file, so it has to appear whole.
      const e2eApiPath = path.join(app.getPath('userData'), 'e2e-api.json');
      fs.writeFileSync(`${e2eApiPath}.tmp`, JSON.stringify(e2eApi), { mode: 0o600 });
      fs.renameSync(`${e2eApiPath}.tmp`, e2eApiPath);
    });
  }

  Menu.setApplicationMenu(
    buildAppMenu({
      devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
      appPath: app.getAppPath(),
      onShowAbout: showAbout,
    }),
  );

  if (isCaptureMode()) {
    // Write the hook server port + actual window bounds to a well-known
    // file after the renderer finishes first paint, so the driver has
    // ground-truth coordinates for `screencapture -R`.
    const writeInfo = () => {
      try {
        if (!mainWindow) return;
        mainWindow.show();
        mainWindow.focus();
        const bounds = mainWindow.getContentBounds();
        // getMediaSourceId returns "window:<cgwindowid>:0" on macOS — this is
        // the id `screencapture -l` expects (AXWindow ids from System Events
        // do NOT work).
        const mediaSourceId = mainWindow.getMediaSourceId();
        const match = /^window:(\d+):/.exec(mediaSourceId);
        const cgWindowId = match ? match[1] : null;
        const infoPath = path.join(app.getPath('userData'), 'capture-info.json');
        fs.writeFileSync(
          infoPath,
          JSON.stringify({
            port: getApiPort(),
            pid: process.pid,
            bounds,
            cgWindowId,
            mediaSourceId,
          }),
        );
        appLog.info('capture info written', { bounds, cgWindowId });
      } catch (err) {
        appLog.error('capture info write failed', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', () => setTimeout(writeInfo, 400));
    } else {
      setTimeout(writeInfo, 400);
    }
  } else {
    initUpdater(mainWindow);
  }

  // Health probe (git / agent CLI / sandbox detection) — push to renderer once it's ready
  if (!isCaptureMode() && mainWindow) {
    const pushHealth = async () => {
      const status = await checkHealth();
      if (mainWindow) typedPush(mainWindow, 'health', status);
    };
    if (mainWindow.webContents.isLoading()) {
      mainWindow.webContents.once('did-finish-load', pushHealth);
    } else {
      pushHealth();
    }
  }

  // E2E suite expects no welcome dialog interfering with existing flows.
  // Pre-set the seen flag so the renderer's first-run pull treats it as already shown.
  if (process.env.OUIJIT_E2E === '1') {
    await setGlobalSetting('hasSeenWelcome', '1');
  }
});

app.on('before-quit', (e) => {
  if (quitConfirmed) return;

  const count = getActiveSessionCount();
  if (count === 0 || process.env.OUIJIT_E2E === '1') return;

  e.preventDefault();
  const s = count === 1 ? 'session' : 'sessions';
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const opts = {
    type: 'question' as const,
    buttons: ['Quit', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Quit Ouijit?',
    detail: `You have ${count} active terminal ${s} that will be terminated.`,
  };
  (parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)).then(({ response }) => {
    if (response === 0) {
      quitConfirmed = true;
      app.quit();
    } else {
      cancelRelaunch();
    }
  });
});

app.on('will-quit', () => {
  appLog.info('app quitting');
  // The clone subprocess is detached, so quitting does not take it with us.
  // A half-cloned repo is worth nothing on the next launch anyway.
  cancelAllClones();
  abortLensRuns();
  cleanupUpdater();
  cleanupIpc();
  closeDatabase();
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createWindow();
  }
});

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and import them here.
