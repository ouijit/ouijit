import { BrowserWindow, Menu, shell, type BaseWindow, type MenuItemConstructorOptions } from 'electron';
import { folderName } from './utils/folderName';
import { DOCS_URL, ISSUES_URL } from './constants/links';
import { zoomFocused } from './windowZoom';
import type { ZoomDirection } from './types';
import { PRODUCT_NAME } from './appIdentity';

interface AppMenuOptions {
  /** Vite dev-server URL — truthy only in dev (`npm start`), undefined in packaged builds. */
  devServerUrl: string | undefined;
  /** Repo/worktree root, used to derive the dev-instance label. */
  appPath: string;
  onShowAbout: () => void;
  onShowSettings: () => void;
  onCheckForUpdates: () => void;
  onStopAll: () => void;
  /** Whether any terminal or chat runs, on any machine. */
  sessionsRunning: boolean;
}

function devServerPort(devServerUrl: string): string {
  try {
    return new URL(devServerUrl).port;
  } catch {
    return '';
  }
}

function devInstanceItem({ devServerUrl, appPath }: AppMenuOptions): MenuItemConstructorOptions[] {
  if (!devServerUrl) return [];
  const port = devServerPort(devServerUrl);
  const worktreeName = folderName(appPath);
  const label = port ? `Dev instance: ${worktreeName} · :${port}` : `Dev instance: ${worktreeName}`;
  return [{ type: 'separator' }, { label, enabled: false }];
}

/** Zoom's roles zoom only the window; these zoom what has focus, a browser tab or a terminal included. */
function zoomItems(): MenuItemConstructorOptions[] {
  const zoom = (direction: ZoomDirection) => (_item: unknown, window: BaseWindow | undefined) => {
    if (window instanceof BrowserWindow) zoomFocused(window, direction);
  };
  // Only macOS fires a hidden item's accelerator, so elsewhere the visible one is the unshifted key.
  const zoomIn: MenuItemConstructorOptions[] =
    process.platform === 'darwin'
      ? [
          { label: 'Zoom In', accelerator: 'Cmd+Plus', click: zoom('in') },
          {
            label: 'Zoom In',
            accelerator: 'Cmd+=',
            click: zoom('in'),
            visible: false,
            acceleratorWorksWhenHidden: true,
          },
        ]
      : [{ label: 'Zoom In', accelerator: 'Ctrl+=', click: zoom('in') }];
  return [
    { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: zoom('reset') },
    ...zoomIn,
    { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: zoom('out') },
  ];
}

/**
 * Replaces Electron's default menu outright, so the roles below are what keeps
 * copy/paste, DevTools and the rest of the defaults available.
 */
export function buildAppMenu(options: AppMenuOptions): Menu {
  const isMac = process.platform === 'darwin';
  const aboutItem: MenuItemConstructorOptions = { label: `About ${PRODUCT_NAME}`, click: options.onShowAbout };
  const stopAllItem: MenuItemConstructorOptions = {
    label: 'Stop All Sessions…',
    enabled: options.sessionsRunning,
    click: options.onStopAll,
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: PRODUCT_NAME,
            submenu: [
              aboutItem,
              { type: 'separator' },
              { label: 'Settings…', accelerator: 'Cmd+,', click: options.onShowSettings },
              { label: 'Check for Updates…', click: options.onCheckForUpdates },
              { type: 'separator' },
              stopAllItem,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: `Hide ${PRODUCT_NAME}` },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: `Quit ${PRODUCT_NAME}` },
            ],
          } as MenuItemConstructorOptions,
        ]
      : []),
    isMac
      ? { role: 'fileMenu' }
      : {
          label: 'File',
          submenu: [
            { label: 'Settings…', accelerator: 'Ctrl+,', click: options.onShowSettings },
            { label: 'Check for Updates…', click: options.onCheckForUpdates },
            { type: 'separator' },
            stopAllItem,
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        ...zoomItems(),
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Documentation', click: () => shell.openExternal(DOCS_URL) },
        { label: 'Report an Issue', click: () => shell.openExternal(ISSUES_URL) },
        ...(isMac ? [] : [{ type: 'separator' } as MenuItemConstructorOptions, aboutItem]),
        ...devInstanceItem(options),
      ],
    },
  ];

  return Menu.buildFromTemplate(template);
}
