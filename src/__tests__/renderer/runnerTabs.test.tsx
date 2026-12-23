import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import { PanelBar } from '../../components/terminal/PanelTabs';
import { RUNNER_SUCCESS_MS, runnerPanelHandlers } from '../../components/terminal/terminalActions';
import { uiFor } from '../../components/terminal/cardState';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { DEFAULT_DISPLAY_STATE, useTerminalStore } from '../../stores/terminalStore';
import type { RunnerPanel, TerminalPanel } from '../../components/terminal/panelTypes';
import type { RegisteredTerminal } from '../../components/terminal/terminalTypes';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

vi.mock('../../components/terminal/terminalReact', () => ({ OuijitTerminal: class {} }));

const PTY = 'pty-card';
const done = (exitCode: number) => `\x1b]133;D;${exitCode}\x07`;

function runner(id: string, name: string, extra: Partial<RunnerPanel> = {}): RunnerPanel {
  return {
    id,
    kind: 'runner',
    scriptName: name,
    scriptCommand: name,
    command: name,
    source: 'script',
    restartIfRunning: false,
    status: 'running',
    ...extra,
  };
}

/** A card's panels as OuijitTerminal keeps them, shown through the store as it does. */
function cardWith(panels: TerminalPanel[], activePanelId: string | null = null) {
  const card = {
    projectPath: '/code/alpha',
    panels,
    activePanelId,
    panelFullWidth: false,
    panelSplitRatio: 0.5,
    diffPanelOpen: false,
    tags: [],
    runnerChildren: new Map(),
    fit: vi.fn(),
    sync() {
      useTerminalStore.getState().updateDisplay(PTY, { panels: card.panels, activePanelId: card.activePanelId });
    },
    updatePanel(id: string, patch: Partial<TerminalPanel>) {
      card.panels = card.panels.map((p) => (p.id === id ? ({ ...p, ...patch } as TerminalPanel) : p));
      card.sync();
    },
    activatePanel(id: string) {
      card.activePanelId = id;
      card.sync();
    },
    closePanel: vi.fn((id: string) => {
      card.panels = card.panels.filter((p) => p.id !== id);
      card.sync();
    }),
  };
  useTerminalStore.setState({
    displayStates: { [PTY]: { ...DEFAULT_DISPLAY_STATE, ptyId: PTY, projectPath: '/code/alpha', statusSince: 0 } },
  });
  card.sync();
  terminalInstances.set(PTY, card as unknown as RegisteredTerminal);
  return card;
}

const tabs = () => screen.getAllByRole('tab').map((tab) => tab.textContent);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 0));
});

afterEach(() => {
  terminalInstances.delete(PTY);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('runner tabs', () => {
  test('one whose command went well says so, then closes; one that failed, was stopped, or is a shell stays', () => {
    const card = cardWith([
      runner('build', 'npm run build'),
      runner('lint', 'npm run lint'),
      runner('dev', 'npm run dev'),
      runner('shell', 'Shell', { scriptCommand: '', shell: true }),
    ]);
    render(<PanelBar ptyId={PTY} />);
    const ran = (id: string) => runnerPanelHandlers(card as unknown as RegisteredTerminal, id);

    act(() => ran('build').onData(done(0)));
    act(() => ran('lint').onData(done(1)));
    act(() => ran('dev').onExit(130, false));
    act(() => ran('shell').onExit(0, false));
    expect(tabs()).toEqual(['Exited 0', 'npm run lint', 'npm run dev', 'Shell']);

    act(() => vi.advanceTimersByTime(RUNNER_SUCCESS_MS));
    expect(tabs()).toEqual(['npm run lint', 'npm run dev', 'Shell']);

    // Run again and failing within the pause, it stays.
    card.panels = [...card.panels, runner('test', 'npm test')];
    act(() => card.sync());
    act(() => ran('test').onData(done(0)));
    act(() => card.updatePanel('test', { status: 'running' }));
    act(() => ran('test').onData(done(2)));
    act(() => vi.advanceTimersByTime(RUNNER_SUCCESS_MS * 2));
    expect(tabs()).toEqual(['npm run lint', 'npm run dev', 'Shell', 'npm test']);
    expect(card.closePanel).toHaveBeenCalledTimes(1);
  });

  test('a hook that fails tells Chat; one ended by a kill only stops', () => {
    const card = cardWith([
      runner('failed', 'npm run setup', { source: 'hook', hookType: 'start' }),
      runner('killed', 'npm run setup', { source: 'hook', hookType: 'review' }),
    ]);
    render(<PanelBar ptyId={PTY} />);
    const ran = (id: string) => runnerPanelHandlers(card as unknown as RegisteredTerminal, id);
    const wake = vi.mocked(window.api.homeChat.wake);
    wake.mockClear();

    act(() => ran('killed').onExit(129, true));
    expect(wake).not.toHaveBeenCalled();
    act(() => ran('failed').onExit(1, false));
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake.mock.calls[0][1]).toContain('The start hook');

    act(() => vi.advanceTimersByTime(RUNNER_SUCCESS_MS));
    expect(tabs()).toEqual(['npm run setup', 'npm run setup']);
  });

  test('those that do not fit wait behind +N by how they went, with the open one kept in the row', () => {
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    let width = 2000;
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const card = cardWith(
      [
        runner('dev', 'npm run dev'),
        runner('watch', 'npm run watch'),
        runner('lint', 'npm run lint', { status: 'error', exitCode: 1 }),
        runner('seed', 'npm run seed', { status: 'idle' }),
        runner('typecheck', 'npm run typecheck', { status: 'idle' }),
        { id: 'docs', kind: 'browser', url: 'http://localhost:4321', title: 'Docs' },
        { id: 'plan', kind: 'plan', planPath: '/wt/T-14/plan.md' },
      ],
      'plan',
    );
    render(<PanelBar ptyId={PTY} />);
    expect(tabs()).toHaveLength(7);
    expect(screen.queryByRole('button', { name: /more tabs/ })).toBeNull();

    width = 340;
    act(() => observers.forEach((callback) => callback([], {} as ResizeObserver)));
    expect(tabs()).toEqual(['npm run dev', 'plan.md']);
    fireEvent.click(screen.getByRole('button', { name: '5 more tabs' }));
    const group = (name: string) =>
      within(screen.getByRole('group', { name }))
        .getAllByRole('menuitem')
        .map((item) => item.textContent);
    expect(group('Running')).toEqual(['npm run watch']);
    expect(group('Failed')).toEqual(['npm run lint']);
    expect(group('Finished')).toEqual(['npm run seed', 'npm run typecheck']);
    expect(group('Other')).toEqual(['Docs']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'npm run lint' }));
    expect(tabs()).toEqual(['npm run dev', 'npm run lint']);

    fireEvent.click(screen.getByRole('button', { name: '5 more tabs' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close finished' }));
    expect(card.closePanel.mock.calls.map(([id]) => id)).toEqual(['seed', 'typecheck']);
    expect(screen.getByRole('button', { name: '3 more tabs' })).toBeTruthy();
  });

  test('a relaunch brings back scripts, never an ask that was moved into a tab', () => {
    const card = cardWith(
      [runner('dev', 'npm run dev'), runner('ask', './scripts/sign.sh', { askId: 'ask-sign' })],
      'ask',
    );
    const ui = uiFor(card as unknown as RegisteredTerminal);
    expect(ui.panels.map((p) => p.kind === 'runner' && p.scriptCommand)).toEqual(['npm run dev']);
    expect(ui.activePanelIndex).toBeNull();
  });
});
