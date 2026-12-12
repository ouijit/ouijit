/**
 * The app's own side of the typed contract: what only the window's process
 * can do (dialogs, the OS's file manager and browser, zoom) and the pushes it
 * makes itself. Everything else is ouid's, forwarded by `src/main.ts`.
 */

import { ipcMain, type BrowserWindow } from 'electron';
import type { IpcInvokeContract, IpcPushContract } from './contract';

export function appHandle<C extends keyof IpcInvokeContract>(
  channel: C,
  handler: (
    ...args: IpcInvokeContract[C]['args']
  ) => Promise<IpcInvokeContract[C]['return']> | IpcInvokeContract[C]['return'],
): void {
  ipcMain.handle(channel, (_event, ...args: unknown[]) => (handler as (...a: unknown[]) => unknown)(...args));
}

export function appPush<C extends keyof IpcPushContract>(
  window: BrowserWindow,
  channel: C,
  ...args: IpcPushContract[C]['args']
): void {
  if (!window.isDestroyed()) window.webContents.send(channel, ...args);
}

/** Settings as the app's process reads and writes them, through ouid. */
export interface AppSettings {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<unknown>;
}
