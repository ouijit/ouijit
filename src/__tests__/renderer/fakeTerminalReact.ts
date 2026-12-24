import { vi } from 'vitest';
import { useTerminalStore } from '../../stores/terminalStore';
import type { PtySpawnOptions } from '../../types';

// xterm cannot construct under jsdom. The stand-in keeps the state the cards
// read and spawns through the mocked IPC, so everything above it is real.
export function fakeTerminalReact() {
  class FakeTerminal {
    ptyId: string;
    projectPath: string;
    label: string;
    taskId: number | null;
    worktreePath?: string;
    panels: { id: string; kind: string }[] = [];
    activePanelId: string | null = null;
    panelFullWidth = true;
    diffPanelOpen = false;
    runnerChildren = new Map();
    isRunner = false;
    xterm = { focus: () => {}, cols: 80, rows: 24, write: () => {} };
    tags: string[] = [];
    surface = 'terminal';
    focus() {
      this.xterm.focus();
    }
    constructor(opts: Record<string, unknown>) {
      this.ptyId = (opts.ptyId as string) ?? `placeholder-${Math.random()}`;
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
      this.worktreePath = opts.worktreePath as string | undefined;
    }
    async spawnPty(options: PtySpawnOptions) {
      const result = await window.api.pty.spawn(options);
      useTerminalStore.getState().rekeyTerminal(this.ptyId, result.ptyId!);
      this.ptyId = result.ptyId!;
      return this.ptyId;
    }
    getViewportElement = () => document.createElement('div');
    getActivePanel = () => null;
    setTags(tags: string[]) {
      this.tags = tags;
      useTerminalStore.getState().updateDisplay(this.ptyId, { tags });
    }
    toggleDiffPanel() {}
    openTerminal() {}
    reattach() {}
    detach() {}
    fit() {}
    bind() {}
    refreshGitStatus() {}
    bindChat() {}
    setAgentStatus() {}
    setProjectNameGetter() {}
    suppressResizeDuring() {}
    dispose() {}
  }
  return {
    OuijitTerminal: FakeTerminal,
    resolveTerminalLabel: (taskName?: string | null, branch?: string, fallback?: string) =>
      taskName || branch || fallback || 'Shell',
    refreshTerminalsGitStatus: vi.fn(),
    refreshTerminalGitStatus: vi.fn(),
    hydrateTerminalFont: vi.fn(),
  };
}
