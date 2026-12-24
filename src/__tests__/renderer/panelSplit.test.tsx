import { test, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

import { TerminalBody } from '../../components/terminal/TerminalBody';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import type { RegisteredTerminal } from '../../components/terminal/terminalTypes';
import type { TerminalPanel } from '../../components/terminal/panelTypes';
import { DEFAULT_DISPLAY_STATE, useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import { hydrateUIPreferences, useUIStore } from '../../stores/uiStore';

// xterm cannot construct under jsdom, and electron-log hangs on import there.
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  refreshTerminalGitStatus: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

const PLAN: TerminalPanel = { id: 'plan', kind: 'plan', planPath: '/w/plan.md' };
const BROWSER: TerminalPanel = { id: 'browser', kind: 'browser', url: 'http://localhost:4321' };

const settings = new Map<string, string>();
let rowWidth: number;
let zoom: number;
/** What the canvas around a card does with a double-click on it. */
const zoomToCard = vi.fn();

function openCard(ptyId: string, display: Partial<TerminalDisplayState>, page = false) {
  terminalInstances.set(ptyId, {
    ptyId,
    worktreePath: '/w',
    fit: vi.fn(),
    reattach: vi.fn(),
    detach: vi.fn(),
    getViewportElement: () => document.createElement('div'),
    getActivePanel: () => undefined,
    xterm: { focus: vi.fn() },
    runnerChildren: new Map(),
  } as unknown as RegisteredTerminal);
  useTerminalStore.getState().addTerminal('/w', ptyId, { ...DEFAULT_DISPLAY_STATE, ptyId, ...display });
  const { container } = render(
    <div onDoubleClick={zoomToCard}>
      <TerminalBody ptyId={ptyId} projectPath="/w" page={page} />
    </div>,
  );
  const main = container.querySelector<HTMLElement>('[data-card-main]')!;
  const divider = main.nextElementSibling as HTMLElement;
  return { main, divider, panel: divider.nextElementSibling as HTMLElement };
}

/** The pixels a side's CSS width comes to in the row, which jsdom does not lay out. */
function drawn(side: HTMLElement): number {
  const px = side.style.flexBasis.replace(/([\d.]+)(px|%)/g, (_, n, unit) =>
    String(unit === '%' ? (Number(n) / 100) * rowWidth : n),
  );
  const clamp = (low: number, value: number, high: number) => Math.max(low, Math.min(value, high));
  return Math.round(new Function('min', 'clamp', `return ${px}`)(Math.min, clamp));
}

function drag(divider: HTMLElement, from: number, to: number) {
  fireEvent.mouseDown(divider, { clientX: from });
  fireEvent.mouseMove(document, { clientX: to, buttons: 1 });
  fireEvent.mouseUp(document);
}

/** Everything the store held is gone; only what reached settings can come back. */
async function relaunch() {
  cleanup();
  useUIStore.setState(useUIStore.getInitialState());
  await hydrateUIPreferences();
}

beforeEach(() => {
  rowWidth = 1000;
  zoom = 1;
  settings.clear();
  useUIStore.setState(useUIStore.getInitialState());
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => settings.get(key));
  vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
    settings.set(key, value);
    return { success: true };
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 0, width: rowWidth * zoom }) as DOMRect,
  );
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.querySelector(':scope > [data-card-main]')) return rowWidth;
    // Half and half around a one-pixel divider, rounded as a browser reports it.
    return this.previousElementSibling?.matches('[data-card-main]') ? 1 : Math.round((rowWidth - 1) / 2);
  });
});

afterEach(() => {
  cleanup();
  terminalInstances.clear();
  vi.restoreAllMocks();
});

test('one split serves every card, panel kind and the main Chat page, saved on release and back after a restart, until a double-click resets it', async () => {
  const diff = openCard('diff', { diffPanelOpen: true });
  const plan = openCard('plan', { panels: [PLAN], activePanelId: 'plan' });
  const chat = openCard('chat', { surface: 'chat', panels: [BROWSER], activePanelId: 'browser' }, true);
  const open = [diff, plan, chat];
  expect(open.map((card) => drawn(card.panel))).toEqual([500, 500, 500]);

  fireEvent.mouseDown(diff.divider, { clientX: 500 });
  fireEvent.mouseMove(document, { clientX: 300, buttons: 1 });
  expect([drawn(diff.main), drawn(diff.panel)]).toEqual([300, 700]);
  expect(settings.size).toBe(0);
  fireEvent.mouseUp(document);
  expect(open.map((card) => drawn(card.panel))).toEqual([700, 700, 700]);
  expect(open.map((card) => drawn(card.main))).toEqual([300, 300, 300]);

  // The divider on Chat's page moves the cards too.
  drag(chat.divider, 300, 250);
  expect(open.map((card) => drawn(card.panel))).toEqual([750, 750, 750]);

  expect(drawn(openCard('new task', { diffPanelOpen: true }).panel)).toBe(750);

  await relaunch();
  const restored = openCard('after restart', { diffPanelOpen: true });
  expect(drawn(restored.panel)).toBe(750);

  fireEvent.doubleClick(restored.divider);
  expect(drawn(restored.panel)).toBe(500);
  await relaunch();
  expect(drawn(openCard('after reset', { diffPanelOpen: true }).panel)).toBe(500);
});

test('a window too narrow for the split draws both sides at a usable width and leaves the saved split alone', async () => {
  const card = openCard('task', { diffPanelOpen: true });
  drag(card.divider, 500, 250);

  rowWidth = 500;
  expect([drawn(card.main), drawn(card.panel)]).toEqual([200, 300]);
  // Too narrow for even that, the two share it.
  rowWidth = 300;
  expect([drawn(card.main), drawn(card.panel)]).toEqual([150, 150]);

  // Nor does the divider change it without moving: pushed against its limit, or clicked with an unsteady hand.
  drag(card.divider, 150, 40);
  rowWidth = 400;
  drag(card.divider, 200, 260);
  rowWidth = 500;
  drag(card.divider, 200, 40);
  drag(card.divider, 208, 204);
  drag(card.divider, 200, 202);

  rowWidth = 1000;
  expect(drawn(card.panel)).toBe(750);
  await relaunch();
  const restored = openCard('after restart', { diffPanelOpen: true });
  expect(drawn(restored.panel)).toBe(750);

  // Moved off the limit, it is a choice like any other.
  rowWidth = 500;
  drag(restored.divider, 200, 250);
  rowWidth = 1000;
  expect(Math.abs(drawn(restored.panel) - 500)).toBeLessThan(2);
});

test('on a zoomed canvas the divider follows the pointer, and resetting it leaves the canvas where it is', () => {
  const card = openCard('node', { diffPanelOpen: true });
  zoom = 0.4;
  drag(card.divider, 200, 120);
  expect(drawn(card.main)).toBe(300);
  zoom = 2;
  drag(card.divider, 600, 100);
  expect(drawn(card.main)).toBe(200);

  fireEvent.doubleClick(card.divider);
  expect(drawn(card.main)).toBe(500);
  expect(zoomToCard).not.toHaveBeenCalled();
});
