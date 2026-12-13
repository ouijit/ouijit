import { describe, test, expect, vi } from 'vitest';
import { listenForZoom } from '../../components/zoom';

describe('zoom', () => {
  test('a browser tab or terminal with focus zooms on its own, anything else zooms the window, and clicking out of a tab lets go of it', () => {
    let press: (direction: 'in' | 'out' | 'reset', windowLevel?: number) => void = () => {};
    vi.mocked(window.api.onZoom).mockImplementation((callback) => {
      press = (direction, windowLevel = 0) => callback(direction, windowLevel);
      return () => {};
    });
    const stop = listenForZoom();
    document.body.innerHTML = `
      <div class="xterm"><textarea id="terminal"></textarea></div>
      <webview id="tab" tabindex="0"></webview>
      <textarea id="composer"></textarea>`;
    const set = vi.mocked(window.api.globalSettings.set);

    document.getElementById('terminal')!.focus();
    press('in');
    press('in');
    expect(set).toHaveBeenLastCalledWith('terminal:font-size', '16');
    press('reset');
    expect(set).toHaveBeenLastCalledWith('terminal:font-size', '');
    expect(window.api.zoomWindow).not.toHaveBeenCalled();

    document.getElementById('composer')!.focus();
    press('out');
    expect(window.api.zoomWindow).toHaveBeenCalledWith('out');

    const tab = Object.assign(document.getElementById('tab')!, { level: 0 }) as HTMLElement & { level: number };
    Object.assign(tab, { getZoomLevel: () => tab.level, setZoomLevel: (level: number) => (tab.level = level) });
    tab.focus();
    press('in');
    press('in');
    expect(tab.level).toBe(1);
    press('reset', 0.5);
    expect(tab.level).toBe(0.5);
    expect(window.api.zoomWindow).toHaveBeenCalledTimes(1);
    document.getElementById('composer')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(document.activeElement).not.toBe(tab);
    stop();
  });
});
