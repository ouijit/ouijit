import { zoomTerminalFont } from './terminal/terminalReact';
import type { ZoomDirection } from '../types';
import { zoomOverviewAt } from '../stores/orchestrationStore';

/**
 * A `<webview>` keeps keyboard focus when the window's own page is clicked, so
 * a browser tab would go on taking keys, zoom among them, until it went away.
 */
function releaseBrowserTabFocus(event: MouseEvent): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.tagName === 'WEBVIEW' && !active.contains(event.target as Node)) {
    active.blur();
  }
}

interface BrowserTab extends HTMLElement {
  getZoomLevel(): number;
  setZoomLevel(level: number): void;
}

/** A browser tab's zoom is its own; Actual Size puts it back with the window's. */
function zoomBrowserTab(tab: BrowserTab, direction: ZoomDirection, windowLevel: number): void {
  if (direction === 'reset') tab.setZoomLevel(windowLevel);
  else tab.setZoomLevel(tab.getZoomLevel() + (direction === 'in' ? 0.5 : -0.5));
}

/** Zoom goes to what has focus: a browser tab, a terminal, an Overview, or else the whole window. */
export function listenForZoom(): () => void {
  document.addEventListener('mousedown', releaseBrowserTabFocus, true);
  const off = window.api.onZoom((direction, windowLevel) => {
    const active = document.activeElement;
    if (active?.tagName === 'WEBVIEW') zoomBrowserTab(active as BrowserTab, direction, windowLevel);
    else if (active?.closest('.xterm')) zoomTerminalFont(direction);
    else if (zoomOverviewAt(active, direction)) return;
    else void window.api.zoomWindow(direction);
  });
  return () => {
    document.removeEventListener('mousedown', releaseBrowserTabFocus, true);
    off();
  };
}
