import { app, BrowserWindow, ipcMain, Menu, dialog, nativeTheme, safeStorage, shell } from 'electron';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import started from 'electron-squirrel-startup';
import log from './log';
import { setLogger, type Logger } from './logger';
import { getOuidDir, setUserDataPath } from './paths';
import {
  initUpdater,
  cleanupUpdater,
  checkForUpdatesNow,
  installTestUpdate,
  cancelUpdate,
  versionSettled,
} from './updater';
import { ownerResources } from './updates/installKind';
import { openRightVersion } from './updates/window';
import { checkInstall } from './checkInstall';
import { chatsHoldingRestart } from './restartWait';
import { hasFullDiskAccess, privacySettingsUrl } from './fullDiskAccess';
import { QUIT_SHEET_KEY, startSessionMenus, totals } from './sessionMenus';
import { THEME_PREFERENCE_KEY, WINDOW_BACKGROUND_KEY, isWindowBackgroundColor } from './theme/themes';
import {
  CAPTURE_READY_SENTINEL,
  CAPTURE_WINDOW_HEIGHT,
  CAPTURE_WINDOW_WIDTH,
  isCaptureMode,
} from './capture/captureMode';
import { buildAppMenu } from './appMenu';
import { zoomWindow } from './windowZoom';
import { appHandle, appPush, type AppSettings } from './ipc/appIpc';
import { appAttachmentReads } from './attachments';
import type { IpcInvokeContract } from './ipc/contract';
import type { CaptureShotRequest } from './capture/types';
import type { HealthStatus } from './healthCheck';
import type { NonoProfile } from './sandbox/types';
import type { LaunchTimes, OuidFailure } from './types';
import { OuidClient } from './ouid/client';
import {
  bootoutJob,
  localLabel,
  loginAgentPath,
  jobPlist,
  OUID_LABEL,
  ouidOutputPath,
  spawnDetached,
  startJob,
  startUnit,
  unitName,
  type LaunchSpec,
} from './ouid/launch';
import { connectOuid } from './ouid/secret';
import { ensureLocalInstall, uninstallLocal, type LocalInstall } from './ouid/localInstall';
import { compareVersions } from './utils/semver';
import { GENERATION, type Hello } from './ouid/wire';
import { callEndingOlder, ENDING_CHANNELS, standInsFor } from './ouid/olderOuid';
import { answerLinearRelay, handOverLinearKeys } from './linear/keyHandoff';
import type { RelayRequest } from './ouid/linearRelay';
import { registerProjectIconScheme, serveProjectIcons, squareProjectIcon } from './projectIconImage';
import type { SquareRequest } from './ouid/iconRelay';

const execFileAsync = promisify(execFile);

const OUID_ANSWER_MS = 30_000;
const START_AT_LOGIN_KEY = 'ouid:startAtLogin';

if (process.argv.includes('--check-install')) checkInstall();
else if (process.argv.includes('--remove-background-item')) removeBackgroundItem();
else {
  const opened = openRightVersion((execPath, args) => app.relaunch({ execPath, args }));
  if (opened === 'start') startApp();
  else if (opened === 'reopened') app.exit(0);
  else
    refuseToStart(
      opened === 'damaged'
        ? `The install that ${process.execPath} is in is damaged or has been changed. Run the install command from https://ouijit.com again: it says what is wrong and how to fix it.`
        : 'It is being updated, restarted or uninstalled in another window. Try again once that is done.',
    );
}

function refuseToStart(reason: string): void {
  void app.whenReady().then(() => {
    dialog.showErrorBox('Ouijit did not open', reason);
    app.exit(1);
  });
}

/** Stops this app's ouid and deletes what it installed, as uninstalling needs. Fails if it leaves them. */
function removeBackgroundItem(): void {
  const { userData } = resolveUserData();
  void app.whenReady().then(async () => {
    const label = localLabel(userData);
    if (process.platform === 'darwin') {
      await bootoutJob(label);
      fs.rmSync(loginAgentPath(label), { force: true });
    }
    const gone = await uninstallLocal(userData, ownerResources(process.execPath, process.resourcesPath));
    app.exit(gone ? 0 : 1);
  });
}

/** Where this build keeps ouid for plain Node: in the app, or in the checkout once built. */
function ouidBundleDir(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, 'ouid');
  return path.join(repoRoot(app.getAppPath()) ?? app.getAppPath(), 'dist-ouid');
}

/** The version and this build's own stamp, so a dev rebuild counts as a new ouid too. */
function buildVersion(): string {
  try {
    return `${app.getVersion()}+${Math.round(fs.statSync(__filename).mtimeMs)}`;
  } catch {
    return app.getVersion();
  }
}

/**
 * A capture run's app, or the end-to-end runner, which relaunches the app
 * within one test and needs its terminals to survive that. Such an ouid runs
 * from the checkout as a child, lives and dies with that process, and is never
 * installed.
 */
function ouidOwner(): number | undefined {
  if (isCaptureMode()) return process.pid;
  if (process.env.OUIJIT_E2E === '1' && process.env.OUIJIT_E2E_OWNER) return Number(process.env.OUIJIT_E2E_OWNER);
  return undefined;
}

const E2E_JOB_ENV = [
  'PATH',
  'HOME',
  'USER',
  'TMPDIR',
  'ZDOTDIR',
  'OUIJIT_E2E',
  'OUIJIT_E2E_CHAT',
  'OUIJIT_E2E_STUB_AGENTS',
  'OUIJIT_RETIRE_IDLE_MS',
];

/**
 * launchd starts a job with none of the app's environment, so a test run's
 * stand-in agents have to be handed on. Only for a run on its own user data,
 * whose ouid has its own job and socket.
 */
function e2eJobEnv(): Record<string, string> | undefined {
  if (process.env.OUIJIT_E2E !== '1' || !process.env.OUIJIT_TEST_USER_DATA) return undefined;
  return Object.fromEntries(
    E2E_JOB_ENV.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]])),
  );
}

function ouidArgs(userData: string, extra: { worktreesRoot?: string; resourcesRoot?: string }) {
  return [
    '--local',
    `--user-data=${userData}`,
    ...(extra.worktreesRoot ? [`--worktrees=${extra.worktreesRoot}`] : []),
    ...(extra.resourcesRoot ? [`--resources=${extra.resourcesRoot}`] : []),
    ...(ouidOwner() ? [`--exit-with=${ouidOwner()}`] : []),
    ...(app.isPackaged && !ouidOwner()
      ? [`--app-resources=${ownerResources(process.execPath, process.resourcesPath)}`]
      : []),
  ];
}

/**
 * Earlier builds ran ouid from the app bundle under these labels, which
 * launchd would otherwise keep trying to start from a bundle that no longer
 * has it.
 */
async function retireBundledOuid(userData: string): Promise<void> {
  if (app.isPackaged) {
    try {
      app.setLoginItemSettings({ type: 'agentService', serviceName: `${OUID_LABEL}.plist`, openAtLogin: false });
    } catch {
      // never registered
    }
  }
  await bootoutJob(OUID_LABEL);
  await bootoutJob(`${OUID_LABEL}.dev.${createHash('sha256').update(userData).digest('hex').slice(0, 8)}`);
}

// ── The app ───────────────────────────────────────────────────────────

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

/** The repo checkout an unpackaged app runs from, for the binaries `npm install` put in its resources. */
function repoRoot(from: string): string | undefined {
  for (let dir = from; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'resources', 'bin'))) return dir;
  }
  return undefined;
}

/**
 * Channels the app answers itself. Every other one in the contract is ouid's,
 * forwarded as it is.
 */
const APP_CHANNELS = new Set<keyof IpcInvokeContract>([
  'window:zoom',
  'window:is-fullscreen',
  'update:check',
  'update:cancel',
  'app:ouid-ready',
  'open-project',
  'open-in-finder',
  'open-external',
  'show-folder-picker',
  'plan:pick-file',
  'sandbox:choose-nono-profile',
  'sandbox:open-nono-profile',
  'chat:mcp',
  'chat:attachment-preview',
  'chat:attachment-size',
  'settings:set-global',
]);

function resolveUserData(): { userData: string; worktreesRoot?: string } {
  if (process.env.OUIJIT_TEST_USER_DATA) {
    app.setPath('userData', process.env.OUIJIT_TEST_USER_DATA);
    // git reports worktree paths with symlinks resolved (macOS tmpdirs sit
    // under /var -> /private/var), and listWorktrees matches them by prefix.
    fs.mkdirSync(process.env.OUIJIT_TEST_USER_DATA, { recursive: true });
    return {
      userData: app.getPath('userData'),
      worktreesRoot: path.join(fs.realpathSync(process.env.OUIJIT_TEST_USER_DATA), 'worktrees'),
    };
  }
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    // Isolate dev state per worktree so multiple dev instances can run in parallel
    // without stomping on each other (and without touching production).
    const repoHash = createHash('sha256').update(app.getAppPath()).digest('hex').slice(0, 8);
    app.setPath('userData', `${app.getPath('userData')}-dev-${repoHash}`);
  }
  return { userData: app.getPath('userData') };
}

function startApp(): void {
  const appLog = log.scope('app');

  // Suppress Chromium/DevTools errors for features not available in Electron
  app.commandLine.appendSwitch('disable-features', 'Autofill,AutofillServerCommunication');

  // Prevent EPIPE crashes when stdout/stderr aren't connected (packaged app launched from Finder/Dock)
  process.stdout?.on?.('error', () => {});
  process.stderr?.on?.('error', () => {});

  const { userData, worktreesRoot } = resolveUserData();
  setUserDataPath(userData);
  registerProjectIconScheme();

  const root = app.isPackaged ? undefined : repoRoot(app.getAppPath());
  const resourcesRoot = root && path.join(root, 'resources');
  const args = ouidArgs(userData, { worktreesRoot, resourcesRoot });
  const throwaway = ouidOwner() !== undefined;
  const label = localLabel(userData);
  const logPath = ouidOutputPath(getOuidDir());

  let installing: Promise<LocalInstall> | null = null;
  function install(): Promise<LocalInstall> {
    installing ??= ensureLocalInstall({ userData, payloadDir: ouidBundleDir(), version: buildVersion() }).catch(
      (error: unknown) => {
        installing = null;
        throw error;
      },
    );
    return installing;
  }

  async function jobSpec(): Promise<LaunchSpec> {
    const [program, ...rest] = (await install()).program;
    return { program, args: [...rest, ...args], logPath, env: e2eJobEnv() };
  }

  function throwawaySpec(): LaunchSpec {
    const node = process.env.OUIJIT_OUID_NODE ?? process.env.npm_node_execpath ?? 'node';
    return { program: node, args: [path.join(ouidBundleDir(), 'ouid.cjs'), ...args], logPath };
  }

  /**
   * Starts ouid: on a Mac as a launchd job, from the plist in ouid's directory
   * or, with start at login on, the one in `~/Library/LaunchAgents`; on Linux
   * as a systemd user unit; without a user manager, and for a throwaway one,
   * as a detached child.
   */
  let retired = false;
  async function startOuidService(): Promise<void> {
    if (throwaway) return void spawnDetached(throwawaySpec());
    const spec = await jobSpec();
    if (process.platform !== 'darwin') {
      if (process.platform !== 'linux' || !(await startUnit(unitName(userData, spec), spec))) spawnDetached(spec);
      return;
    }
    if (!retired) {
      await retireBundledOuid(userData);
      retired = true;
    }
    const atLogin = fs.existsSync(loginAgentPath(label));
    const plist = atLogin ? loginAgentPath(label) : path.join(getOuidDir(), 'launchd', `${label}.plist`);
    await startJob(label, spec, plist, atLogin);
  }

  async function applyStartAtLogin(on: boolean): Promise<void> {
    // An e2e app's home is under its user data. A capture run's is the user's own.
    const ownHome = os.homedir().startsWith(`${userData}${path.sep}`);
    if ((throwaway && !ownHome) || process.platform !== 'darwin') return;
    const plist = loginAgentPath(label);
    if (!on) return fs.rmSync(plist, { force: true });
    const contents = jobPlist(label, throwaway ? throwawaySpec() : await jobSpec(), true);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    if (!fs.existsSync(plist) || fs.readFileSync(plist, 'utf8') !== contents) fs.writeFileSync(plist, contents);
  }

  /**
   * An ouid older than this app is replaced once its chats' turns end: it
   * exits for good, and starting it again bootstraps this build's install,
   * which launchd would not run if it restarted the job it has. A newer one is
   * left alone and the window says so: this build may not read what it wrote.
   */
  const askedToStop = new Set<number>();
  function accepts(hello: Hello): boolean {
    if (throwaway) return true;
    const order = compareVersions(hello.version, buildVersion());
    if (order > 0 || hello.generation > GENERATION) {
      appLog.warn('ouid is newer than the app; leaving it be', { ouid: hello.version, app: buildVersion() });
      return false;
    }
    if ((order < 0 || hello.generation < GENERATION) && !hello.draining && !askedToStop.has(hello.pid)) {
      askedToStop.add(hello.pid);
      appLog.info('ouid is older than the app; replacing it once its chats finish', {
        ouid: hello.version,
        app: buildVersion(),
      });
      void install()
        .then(() => client.invoke('ouid:stop-for-update', []))
        .catch((error: unknown) => appLog.warn('could not replace ouid', { error: String(error) }));
    }
    return true;
  }

  const client = new OuidClient(() => connectOuid(userData, { timeoutMs: 5000 }), startOuidService, accepts);
  const invoke = <C extends keyof IpcInvokeContract>(channel: C, ...args: IpcInvokeContract[C]['args']) =>
    client.invoke(channel, args) as Promise<IpcInvokeContract[C]['return']>;
  const settings: AppSettings = {
    get: (key) => invoke('settings:get-global', key),
    set: (key, value) => invoke('settings:set-global', key, value),
  };

  let mainWindow: BrowserWindow | null = null;

  // Playwright drives the page over CDP, which needs neither a visible window
  // nor OS focus, so the suite runs without taking the screen from the user.
  // macOS only: on Linux the suite runs under xvfb, and there a never-mapped
  // window renders so slowly that tests time out.
  const backgroundE2E =
    process.platform === 'darwin' &&
    (process.env.OUIJIT_E2E === '1' || process.env.OUIJIT_TEST_HIDDEN === '1') &&
    process.env.OUIJIT_E2E_HEADFUL !== '1';
  if (backgroundE2E) app.setActivationPolicy('accessory');

  // Reachable from the menu bar with no window open: macOS keeps the app alive
  // after the last window closes, so this has to be able to make one.
  async function showAbout(): Promise<void> {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = await createWindow();
    const window = mainWindow;

    if (window.isMinimized()) window.restore();
    if (!backgroundE2E) window.show();

    const push = () => appPush(window, 'show-about', { version: app.getVersion() });
    if (window.webContents.isLoading()) window.webContents.once('did-finish-load', push);
    else push();
  }

  /** Bring the window up, making one if none is open, and run `then` once its page has loaded. */
  async function showWindow(then?: (window: BrowserWindow) => void): Promise<void> {
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = await createWindow();
    const window = mainWindow;
    if (window.isMinimized()) window.restore();
    if (!backgroundE2E) {
      window.show();
      window.focus();
    }
    if (!then) return;
    if (window.webContents.isLoading()) window.webContents.once('did-finish-load', () => then(window));
    else then(window);
  }

  const confirmStopAll = () => void showWindow((window) => appPush(window, 'sessions:confirm-stop-all'));

  function setAppMenu(sessionsRunning: boolean): void {
    Menu.setApplicationMenu(
      buildAppMenu({
        devServerUrl: MAIN_WINDOW_VITE_DEV_SERVER_URL,
        appPath: app.getAppPath(),
        onShowAbout: () => void showAbout(),
        onShowSettings: () => void showWindow((window) => appPush(window, 'open-settings')),
        onCheckForUpdates: () => void checkForUpdatesNow(mainWindow),
        onStopAll: confirmStopAll,
        sessionsRunning,
      }),
    );
  }

  /**
   * Quitting leaves agents running, which is the point of ouid; the first
   * time, while some are mid-turn, say so and offer to stop them instead.
   */
  let quitDecided = !!started || isCaptureMode() || process.env.OUIJIT_E2E === '1';
  let deciding = false;
  async function decideQuit(): Promise<void> {
    if (deciding) return;
    deciding = true;
    try {
      // ouid may be gone or restarting; quitting must not wait on it.
      const soon = <T>(work: Promise<T>, fallback: T) =>
        Promise.race([work, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), 3000))]).catch(
          () => fallback,
        );
      const hidden = (await soon(settings.get(QUIT_SHEET_KEY), undefined)) === '1';
      const machines = hidden ? [] : await soon(invoke('sessions:summary'), []);
      const { working } = totals(machines);
      if (working > 0) {
        const where = process.platform === 'darwin' ? 'the Ouijit menu' : 'the File menu';
        const options = {
          type: 'none' as const,
          message: `${working} ${working === 1 ? 'agent is' : 'agents are'} still working`,
          detail: `They'll keep running after Ouijit quits. You can stop them any time from ${where}.`,
          buttons: ['Quit', 'Stop All and Quit', 'Cancel'],
          defaultId: 0,
          cancelId: 2,
          checkboxLabel: "Don't show this again",
        };
        const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
        const { response, checkboxChecked } = window
          ? await dialog.showMessageBox(window, options)
          : await dialog.showMessageBox(options);
        if (checkboxChecked) await settings.set(QUIT_SHEET_KEY, '1').catch(() => undefined);
        if (response === 2) return;
        if (response === 1) {
          const { left } = await invoke('sessions:stop-all', null).catch(() => ({ left: -1 }));
          appLog.info('stopped every session before quitting', { left });
        }
      }
      quitDecided = true;
      app.quit();
    } finally {
      deciding = false;
    }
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
  const systemBackground = () => (nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BACKGROUND : LIGHT_WINDOW_BACKGROUND);
  // Kept beside ouid's settings so a window opened before ouid answers already has the theme's color.
  const backgroundCache = path.join(userData, 'window-background');
  const resolveWindowBackgroundColor = async (): Promise<string> => {
    if (!client.hello) {
      const cached = fs.existsSync(backgroundCache) ? fs.readFileSync(backgroundCache, 'utf8') : '';
      return isWindowBackgroundColor(cached) ? cached : systemBackground();
    }
    const preference = (await settings.get(THEME_PREFERENCE_KEY)) ?? 'system';
    const stored = preference === 'system' ? undefined : await settings.get(WINDOW_BACKGROUND_KEY);
    const color =
      stored && isWindowBackgroundColor(stored)
        ? stored
        : preference === 'dark'
          ? DARK_WINDOW_BACKGROUND
          : preference === 'light'
            ? LIGHT_WINDOW_BACKGROUND
            : systemBackground();
    fs.writeFileSync(backgroundCache, preference === 'system' ? '' : color);
    return color;
  };

  const createWindow = async (): Promise<BrowserWindow> => {
    const backgroundColor = await resolveWindowBackgroundColor();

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

    const load = () => {
      if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
        window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
      } else {
        window.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
      }
    };
    // Chromium restarts its network service but may leave a load it was serving, which then never ends or fails.
    let stuck: NodeJS.Timeout | undefined;
    const loadAgain = (_event: Electron.Event, details: Electron.Details) => {
      if (details.serviceName !== 'network.mojom.NetworkService') return;
      clearTimeout(stuck);
      stuck = setTimeout(() => {
        appLog.warn('loading the window again', { networkService: details.reason });
        load();
      }, 2000);
    };
    const stopWatching = () => {
      clearTimeout(stuck);
      app.off('child-process-gone', loadAgain);
    };
    app.on('child-process-gone', loadAgain);
    window.webContents.once('did-finish-load', stopWatching);
    window.once('closed', stopWatching);
    load();

    // Open the DevTools in development mode only — capture mode keeps them closed
    // so screenshots aren't polluted by the detached debugger window.
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL && !captureMode) {
      window.webContents.openDevTools();
    }

    // Capture mode: pin the window to a known position so the driver can use
    // screencapture -R with fixed coordinates.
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

    window.on('enter-full-screen', () => appPush(window, 'fullscreen-change', true));
    window.on('leave-full-screen', () => appPush(window, 'fullscreen-change', false));
    // macOS sends a swipe only for three fingers, or two when its trackpad settings say so.
    window.on('swipe', (_event, direction) => {
      if (direction === 'right') appPush(window, 'navigate', 'back');
      else if (direction === 'left') appPush(window, 'navigate', 'forward');
    });
    window.on('app-command', (_event, command) => {
      if (command === 'browser-backward') appPush(window, 'navigate', 'back');
      else if (command === 'browser-forward') appPush(window, 'navigate', 'forward');
    });

    return window;
  };

  async function handOverLinearKey(): Promise<void> {
    try {
      const adopted = await handOverLinearKeys((channel, args) => invoke(channel, ...args), safeStorage);
      if (adopted) appLog.info('handed Linear keys to ouid', { adopted });
    } catch (error) {
      appLog.warn('could not hand Linear keys to ouid', { error: String(error) });
    }
  }

  function toWindow(channel: string, args: unknown[]): void {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
  }

  /** ouid's channels, bound again whenever it comes back, since an updated one may have more. */
  const bound = { invoke: new Set<string>(), send: new Set<string>() };
  function bindOuidChannels(hello: Hello): void {
    for (const channel of bound.invoke) ipcMain.removeHandler(channel);
    for (const channel of bound.send) ipcMain.removeAllListeners(channel);
    bound.invoke.clear();
    bound.send.clear();
    const older = {
      hello,
      call: (channel: string, args: unknown[]) => client.invoke(channel, args),
      send: (channel: string, args: unknown[]) => client.send(channel, args),
      push: toWindow,
    };
    for (const channel of new Set([...hello.invoke, ...ENDING_CHANNELS])) {
      if (APP_CHANNELS.has(channel as keyof IpcInvokeContract)) continue;
      ipcMain.handle(
        channel,
        (_event, ...args: unknown[]) => callEndingOlder(older, channel, args) ?? client.invoke(channel, args),
      );
      bound.invoke.add(channel);
    }
    for (const [channel, answer] of Object.entries(standInsFor(hello, (call, args) => client.invoke(call, args)))) {
      ipcMain.handle(channel, answer);
      bound.invoke.add(channel);
    }
    for (const channel of hello.send) {
      ipcMain.on(channel, (_event, ...args: unknown[]) => client.send(channel, args));
      bound.send.add(channel);
    }
  }

  async function captureShot(request: CaptureShotRequest): Promise<void> {
    const window = mainWindow;
    const answer = (shot: IpcInvokeContract['capture:shot']['args'][1]) =>
      void invoke('capture:shot', request.requestId, shot);
    if (!window || window.isDestroyed()) return answer({ ok: false, error: 'No window' });
    try {
      if (request.mode === 'native' && process.platform === 'darwin') {
        // An inactive window draws grey traffic lights and a smaller shadow, so a
        // shot taken after something else took focus would differ in look and size.
        app.focus({ steal: true });
        window.moveTop();
        window.focus();
        await new Promise((resolve) => setTimeout(resolve, 600));
        const active = window.isFocused();
        const match = /^window:(\d+):/.exec(window.getMediaSourceId());
        if (!match) throw new Error(`Unexpected mediaSourceId shape: ${window.getMediaSourceId()}`);
        await execFileAsync('/usr/sbin/screencapture', ['-x', '-t', 'png', '-l', match[1], request.outPath]);
        return answer({ ok: true, bytes: fs.statSync(request.outPath).size, mode: 'native', active });
      }
      const png = (await window.webContents.capturePage(undefined, { stayHidden: backgroundE2E })).toPNG();
      fs.mkdirSync(path.dirname(request.outPath), { recursive: true });
      fs.writeFileSync(request.outPath, png);
      answer({ ok: true, bytes: png.length, mode: 'content' });
    } catch (error) {
      answer({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  function registerAppHandlers(): void {
    const focused = () => BrowserWindow.getFocusedWindow() ?? mainWindow;
    appHandle('window:zoom', (direction) => {
      if (mainWindow) zoomWindow(mainWindow, direction);
    });
    appHandle('window:is-fullscreen', () => mainWindow?.isFullScreen() ?? false);
    appHandle('update:check', () => checkForUpdatesNow(mainWindow));
    appHandle('update:cancel', () => cancelUpdate());
    appHandle('app:ouid-ready', () => ouidReady);
    appHandle('file-access:status', async () => ({
      app: hasFullDiskAccess(),
      server: await invoke('ouid:full-disk-access').catch(() => false),
    }));
    appHandle('file-access:open-settings', () => shell.openExternal(privacySettingsUrl(process.getSystemVersion())));
    // Finder (or the desktop's file manager) is the handler for a directory.
    // openPath answers with an error string, a deleted worktree being the usual one.
    const reveal = async (target: string) => {
      const error = await shell.openPath(target);
      if (error) appLog.warn('open path failed', { target, error });
      return error ? { success: false, error } : { success: true };
    };
    appHandle('open-project', reveal);
    appHandle('open-in-finder', reveal);
    appHandle('open-external', (url) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('Only HTTP(S) URLs are allowed');
      return shell.openExternal(url);
    });
    appHandle('show-folder-picker', async (options) => {
      const window = focused();
      const dialogOptions: Electron.OpenDialogOptions = {
        properties: ['openDirectory', 'createDirectory'],
        title: options?.title ?? 'Add Project Folder',
        buttonLabel: options?.buttonLabel ?? 'Add Project',
        ...(options?.defaultPath ? { defaultPath: options.defaultPath } : {}),
      };
      const result = window
        ? await dialog.showOpenDialog(window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      return { canceled: result.canceled, filePaths: result.filePaths };
    });
    appHandle('plan:pick-file', async (defaultPath) => {
      const window = focused();
      const dialogOptions: Electron.OpenDialogOptions = {
        properties: ['openFile', 'showHiddenFiles'],
        filters: [{ name: 'Markdown', extensions: ['md'] }],
        defaultPath: defaultPath ?? undefined,
        title: 'Select Markdown File',
        buttonLabel: 'Open',
      };
      const result = window
        ? await dialog.showOpenDialog(window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      return { canceled: result.canceled, filePath: result.filePaths[0] ?? null };
    });
    appHandle('sandbox:choose-nono-profile', async (projectPath): Promise<NonoProfile | null> => {
      const current = await invoke('sandbox:nono-profile', projectPath);
      const window = focused();
      const dialogOptions: Electron.OpenDialogOptions = {
        properties: ['openFile', 'showHiddenFiles'],
        filters: [{ name: 'nono profile', extensions: ['json'] }],
        defaultPath: path.dirname(current.path),
        title: 'Choose a sandbox profile',
        buttonLabel: 'Use',
      };
      const result = window
        ? await dialog.showOpenDialog(window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      const [file] = result.filePaths;
      if (result.canceled || !file) return null;
      return invoke('sandbox:set-nono-profile', projectPath, file);
    });
    appHandle('sandbox:open-nono-profile', async (projectPath) =>
      reveal((await invoke('sandbox:nono-profile', projectPath)).path),
    );
    appHandle('chat:mcp', async (id, action) => {
      const page = await invoke('chat:mcp', id, action);
      if (page && /^https?:\/\//i.test(page)) await shell.openExternal(page);
      return page;
    });
    const attachments = appAttachmentReads({
      preview: (file) => invoke('chat:attachment-preview', file),
      size: (file) => invoke('chat:attachment-size', file),
    });
    appHandle('chat:attachment-preview', attachments.preview);
    appHandle('chat:attachment-size', attachments.size);
    appHandle('settings:set-global', async (key, value) => {
      const result = await invoke('settings:set-global', key, value);
      // The renderer mirrors the resolved theme background here (see
      // src/theme/themeManager.ts); repaint the native window chrome to match
      // so live resize doesn't flash the previous theme's color.
      if (result.success && key === WINDOW_BACKGROUND_KEY && isWindowBackgroundColor(value)) {
        for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(value);
      }
      if (result.success && key === START_AT_LOGIN_KEY) {
        try {
          await applyStartAtLogin(value === '1');
        } catch (error) {
          appLog.error('could not set start at login', { error: String(error) });
          await invoke('settings:set-global', key, value === '1' ? '0' : '1');
          return { success: false };
        }
      }
      return result;
    });
  }

  let ouidFailure: OuidFailure | null = null;

  /**
   * Tells the window when ouid is newer than the app, or has not answered for
   * a while, rather than leave it on the loader. Pushed again each tick while
   * it lasts, since a window still loading misses a push.
   */
  function watchOuid(): void {
    let unansweredSince: number | null = Date.now();
    setInterval(() => {
      const now = Date.now();
      unansweredSince = client.hello ? null : (unansweredSince ?? now);
      const next: OuidFailure | null = client.refused
        ? { reason: 'newer', version: client.refused.version }
        : unansweredSince !== null && now - unansweredSince >= OUID_ANSWER_MS
          ? { reason: 'unanswered', logPath: failureLog().replace(os.homedir(), '~') }
          : null;
      if (next?.reason !== ouidFailure?.reason)
        appLog[next ? 'error' : 'info']('ouid failure', { was: ouidFailure, now: next });
      if ((next || ouidFailure) && mainWindow && !mainWindow.isDestroyed()) appPush(mainWindow, 'ouid:failed', next);
      ouidFailure = next;
    }, 2000).unref();
  }

  /** One that never got as far as running left no output, and why is in the app's own log. */
  function failureLog(): string {
    return fs.existsSync(logPath) ? logPath : log.transports.file.getFile().path;
  }

  let ouidReady: Promise<LaunchTimes> = new Promise(() => undefined);
  async function waitForOuid(appReadyAt: number): Promise<LaunchTimes> {
    for (;;) {
      try {
        await client.ready();
        break;
      } catch (error) {
        if (client.refused) await new Promise(() => undefined);
        appLog.warn('still waiting for ouid', { error: String(error) });
      }
    }
    return {
      processStartAt: Math.round(performance.timeOrigin),
      appReadyAt,
      ouidStartAt: client.firstStartAt,
      connectedAt: Date.now(),
    };
  }

  app.on('ready', async () => {
    const appReadyAt = Date.now();
    log.initialize(); // Inject preload for renderer IPC bridge
    setLogger(createElectronLogAdapter(log));
    serveProjectIcons();
    appLog.info('app ready', { version: app.getVersion(), userData });

    client.onPush((channel, args) => {
      if (channel === 'capture:shoot') {
        void captureShot(args[0] as CaptureShotRequest);
        return;
      }
      if (channel === 'project-icon:square') {
        const request = args[0] as SquareRequest;
        void invoke('project-icon:squared', request.id, squareProjectIcon(request.image, request.orientation));
        return;
      }
      if (channel === 'linear:relay') {
        void answerLinearRelay(
          (relayChannel, relayArgs) => invoke(relayChannel, ...relayArgs),
          safeStorage,
          args[0] as RelayRequest,
        ).catch((error: unknown) => appLog.warn('could not answer a Linear request', { error: String(error) }));
        return;
      }
      toWindow(channel, args);
    });
    client.onConnect((hello, first) => {
      bindOuidChannels(hello);
      if (app.isPackaged && hello.invoke.includes('ouid:owner'))
        void invoke('ouid:owner', ownerResources(process.execPath, process.resourcesPath)).catch(() => undefined);
      if (first)
        void settings
          .get(START_AT_LOGIN_KEY)
          .then((value) => applyStartAtLogin(value === '1'))
          .catch((error: unknown) => appLog.warn('could not set start at login', { error: String(error) }));
      if (!first && mainWindow) appPush(mainWindow, 'ouid:reconnected');
      if (hello.invoke.includes('linear:legacy-keys')) void handOverLinearKey();
    });
    registerAppHandlers();
    watchOuid();
    // A CLI task start reaches the renderer as a push, dropped if nothing is
    // listening yet, so e2e drivers get the API only once the renderer is.
    const rendererListening = new Promise<void>((resolve) => ipcMain.once('renderer:listening', () => resolve()));

    // The window opens at once; the renderer waits on ouid itself, through app:ouid-ready.
    ouidReady = waitForOuid(appReadyAt);
    setAppMenu(false);
    mainWindow = await createWindow();
    // Not after ouid is ready: one that never is may need the update.
    if (!isCaptureMode()) {
      void initUpdater(mainWindow, settings, {
        busyChats: async () => (ouidFailure ? [] : chatsHoldingRestart(await invoke('chat:list-live'))),
        interrupt: (id) => invoke('chat:interrupt', id),
        restarting: (now) => (quitDecided = now),
      });
    }
    const launch = await ouidReady;
    versionSettled();
    appLog.info('ouid ready', {
      ms: launch.connectedAt - launch.processStartAt,
      started: launch.ouidStartAt !== null,
    });
    const background = await resolveWindowBackgroundColor();
    if (!mainWindow.isDestroyed()) mainWindow.setBackgroundColor(background);

    // Read by the e2e `chat` tests through electronApp.evaluate. `tokenFor`
    // lets a test call the API as a session, Chat say, without taking the
    // session's own token away from it.
    if (process.env.OUIJIT_E2E === '1') {
      const e2eApi = await invoke('e2e:api');
      (globalThis as Record<string, unknown>).__ouijitE2EApi = {
        url: e2eApi.url,
        tokenFor: (ptyId: string) => invoke('e2e:token-for', ptyId),
      };
      void rendererListening.then(() => {
        // Drivers poll for this file, so it has to appear whole.
        const e2eApiPath = path.join(userData, 'e2e-api.json');
        fs.writeFileSync(`${e2eApiPath}.tmp`, JSON.stringify(e2eApi), { mode: 0o600 });
        fs.renameSync(`${e2eApiPath}.tmp`, e2eApiPath);
      });
    }

    if (!isCaptureMode()) {
      startSessionMenus({
        summary: () => invoke('sessions:summary'),
        getSetting: (key) => settings.get(key),
        setSetting: (key, value) => settings.set(key, value),
        confirmStopAll,
        openWindow: () => void showWindow(),
        focusSession: (sessionId, projectPath) =>
          void showWindow((window) => appPush(window, 'sessions:focus', sessionId, projectPath)),
        onRunningChanged: setAppMenu,
      });
    }

    if (isCaptureMode()) {
      // Write the API port + actual window bounds to a well-known file after
      // the renderer finishes first paint, so the driver has ground-truth
      // coordinates for `screencapture -R`.
      const writeInfo = async () => {
        try {
          if (!mainWindow) return;
          if (!backgroundE2E) {
            mainWindow.show();
            mainWindow.focus();
          }
          const bounds = mainWindow.getContentBounds();
          // getMediaSourceId returns "window:<cgwindowid>:0" on macOS — the id
          // `screencapture -l` expects.
          const mediaSourceId = mainWindow.getMediaSourceId();
          const match = /^window:(\d+):/.exec(mediaSourceId);
          const cgWindowId = match ? match[1] : null;
          const { apiPort } = await invoke('ouid:status');
          fs.writeFileSync(
            path.join(userData, 'capture-info.json'),
            JSON.stringify({ port: apiPort, pid: process.pid, bounds, cgWindowId, mediaSourceId }),
          );
          appLog.info('capture info written', { bounds, cgWindowId });
        } catch (err) {
          appLog.error('capture info write failed', { error: err instanceof Error ? err.message : String(err) });
        }
      };
      if (mainWindow.webContents.isLoading()) {
        mainWindow.webContents.once('did-finish-load', () => setTimeout(() => void writeInfo(), 400));
      } else {
        setTimeout(() => void writeInfo(), 400);
      }
    }
    if (process.env.OUIJIT_E2E === '1') installTestUpdate(userData);

    // Health probe (git / agent CLI / sandbox detection) — push to renderer once it's ready
    if (!isCaptureMode() && mainWindow) {
      const window = mainWindow;
      const pushHealth = async () => {
        const status = (await invoke('health:check')) as HealthStatus;
        appPush(window, 'health', status);
      };
      if (window.webContents.isLoading()) window.webContents.once('did-finish-load', () => void pushHealth());
      else void pushHealth();
    }
  });

  app.on('before-quit', (event) => {
    if (quitDecided) return;
    event.preventDefault();
    void decideQuit();
  });

  app.on('will-quit', () => {
    appLog.info('app quitting');
    cleanupUpdater();
    client.close();
  });

  // Quit when all windows are closed, except on macOS. There, it's common
  // for applications and their menu bar to stay active until the user quits
  // explicitly with Cmd + Q.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', async () => {
    // On OS X it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = await createWindow();
    }
  });
}
