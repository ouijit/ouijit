import { test, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { App } from '../../App';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { useAppStore } from '../../stores/appStore';
import { useTerminalStore } from '../../stores/terminalStore';
import type { ActiveSession, Project, TaskWithWorkspace } from '../../types';

// xterm cannot construct under jsdom. The stand-in keeps what the cards and the sidebar read.
vi.mock('../../components/terminal/terminalReact', async (importActual) => {
  const actual = await importActual<typeof import('../../components/terminal/terminalReact')>();
  const { terminalInstances } = await vi.importActual<typeof import('../../components/terminal/terminalRegistry')>(
    '../../components/terminal/terminalRegistry',
  );
  class FakeTerminal {
    ptyId: string;
    projectPath: string;
    label: string;
    taskId: number | null;
    status = 'ready';
    surface = 'terminal';
    xterm = { cols: 80, rows: 24, focus() {} };
    panels = [];
    activePanelId = null;
    panelFullWidth = true;
    panelSplitRatio = 0.5;
    diffPanelOpen = false;
    gitFileStatus = null;
    runnerChildren = new Map();
    askRuns = new Map();
    isRunner = false;
    tags: string[] = [];
    constructor(opts: Record<string, unknown>) {
      this.ptyId = opts.ptyId as string;
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
    }
    openTerminal() {}
    replayBuffer() {}
    suppressResizeDuring() {}
    bind(id: string) {
      this.ptyId = id;
      terminalInstances.set(id, this);
    }
    displayState() {
      const { label, status, taskId, surface, tags, panels, activePanelId, panelFullWidth, diffPanelOpen } = this;
      return { label, status, taskId, surface, tags, panels, activePanelId, panelFullWidth, diffPanelOpen };
    }
    getViewportElement = () => document.createElement('div');
    getActivePanel = () => null;
    focus() {}
    fit() {}
    reattach() {}
    detach() {}
    setProjectNameGetter() {}
    setTags(tags: string[]) {
      this.tags = tags;
    }
    syncPanels() {}
    pushDisplayState(patch: Record<string, unknown>) {
      useTerminalStore.getState().updateDisplay(this.ptyId, patch);
    }
    dispose() {
      terminalInstances.delete(this.ptyId);
    }
  }
  return { ...actual, OuijitTerminal: FakeTerminal, hydrateTerminalFont: () => {} };
});

/** The window's listeners this suite's setup does not stub: subscribed to, never called. */
function listenersStubbed<T extends object>(api: T): T {
  return new Proxy(api, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (value === undefined && typeof key === 'string' && key.startsWith('on')) return () => () => {};
      return value && typeof value === 'object' && !vi.isMockFunction(value) ? listenersStubbed(value) : value;
    },
  });
}
window.api = listenersStubbed(window.api);

const PROJECT = '/work/alpha';
const task = { taskNumber: 1, name: 'Ship it', status: 'in_progress', createdAt: '2026-12-01T00:00:00Z' };
const session: ActiveSession = { ptyId: 'pty-1', projectPath: PROJECT, command: '', label: 'Ship it', taskId: 1 };
const HOME = 'Pick up where you left off';

/**
 * A launch onto an ouid still taking its sessions back, as after an update replaces it: the terminals it
 * holds come once it has them, which the window has to wait out on the view the last session ended on.
 */
async function launchOnto(saved: object, sessions: ActiveSession[]) {
  terminalInstances.clear();
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useAppStore.setState({ selection: { kind: 'none' }, awaitingLastView: false, viewByProject: {} });
  vi.mocked(window.api.getProjects).mockResolvedValue([{ path: PROJECT, name: 'Alpha' }] as Project[]);
  vi.mocked(window.api.task.getAll).mockResolvedValue([task] as TaskWithWorkspace[]);
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) =>
    key === 'lastActiveView' ? JSON.stringify(saved) : undefined,
  );
  vi.mocked(window.api.cards.states).mockResolvedValue({});
  vi.mocked(window.api.pty.reconnect).mockResolvedValue({ success: true });
  let giveBack!: () => void;
  vi.mocked(window.api.pty.getActiveSessions).mockReturnValue(
    new Promise((resolve) => (giveBack = () => resolve(sessions))),
  );
  const view = render(<App />);
  await waitFor(() => expect(window.api.pty.getActiveSessions).toHaveBeenCalled());
  return { view, giveBack };
}

test('a launch lands on the card the last session ended on, showing no home screen while ouid gives it back, and home only if it never comes', async () => {
  const back = await launchOnto({ type: 'terminal', ptyId: 'pty-1', stack: 'pty:pty-1' }, [session]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText(HOME)).toBeNull();
  back.giveBack();
  await waitFor(() =>
    expect(useAppStore.getState().selection).toMatchObject({ kind: 'terminal', projectPath: PROJECT }),
  );
  expect(screen.queryByText(HOME)).toBeNull();
  back.view.unmount();

  const gone = await launchOnto({ type: 'terminal', ptyId: 'pty-gone', stack: 'pty:pty-gone' }, [session]);
  expect(screen.queryByText(HOME)).toBeNull();
  gone.giveBack();
  expect(await screen.findByText(HOME)).toBeTruthy();
  expect(useAppStore.getState().selection).toEqual({ kind: 'none' });
  gone.view.unmount();

  const board = await launchOnto({ type: 'project', path: PROJECT, page: 'board' }, [session]);
  await waitFor(() => expect(useAppStore.getState().selection).toMatchObject({ kind: 'page', page: 'board' }));
  board.giveBack();
  board.view.unmount();
});

test('a launch whose restore fails stops waiting on the last view and shows home', async () => {
  vi.mocked(window.api.chat.listCards).mockRejectedValueOnce(new Error("No handler registered for 'chat:list-cards'"));
  const failed = await launchOnto({ type: 'terminal', ptyId: 'pty-chat', stack: 'shell:pty-chat' }, []);
  failed.giveBack();
  expect(await screen.findByText(HOME)).toBeTruthy();
  failed.view.unmount();
});
