import { webContents, type BrowserWindow, type WebContents } from 'electron';
import { typedPush } from './ipc/helpers';
import type { ZoomDirection } from './types';

const STEP = 0.5;

function stepped(level: number, direction: ZoomDirection, reset: number): number {
  if (direction === 'reset') return reset;
  return level + (direction === 'in' ? STEP : -STEP);
}

function guestsOf(host: WebContents): WebContents[] {
  return webContents.getAllWebContents().filter((guest) => guest.hostWebContents === host);
}

/**
 * Zoom what has focus, which only the window's page can tell: Electron goes on
 * reporting a browser tab's `<webview>` focused after the page is clicked.
 */
export function zoomFocused(window: BrowserWindow, direction: ZoomDirection): void {
  typedPush(window, 'zoom', direction, window.webContents.getZoomLevel());
}

/**
 * Chromium sets every guest to its embedder's new zoom, so a tab zoomed on its
 * own would lose that to the window's; each keeps how far it was from the window.
 */
export function zoomWindow(window: BrowserWindow, direction: ZoomDirection): void {
  const host = window.webContents;
  const before = host.getZoomLevel();
  const offsets = guestsOf(host).map((guest) => [guest, guest.getZoomLevel() - before] as const);
  const after = stepped(before, direction, 0);
  host.setZoomLevel(after);
  for (const [guest, offset] of offsets) if (!guest.isDestroyed()) guest.setZoomLevel(after + offset);
}
