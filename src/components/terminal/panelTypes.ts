/**
 * Terminal panel model. A terminal owns an ordered list of user-managed panels
 * (runner, browser, plan, overview, or a new tab yet to be one) shown as tabs, displaying one at a time as the
 * active panel. Each type can have multiple instances.
 *
 * The diff view is intentionally NOT a panel here — it's an automatic,
 * contextual takeover driven from the header (see `diffPanelOpen`), separate
 * from these user-created tabs.
 *
 * These objects are plain serializable data — the live runner child PTY is
 * tracked separately in `OuijitTerminal.runnerChildren`, keyed by panel id.
 */

import type { SandboxPlacement } from '../../sandbox/types';

export type PanelKind = 'runner' | 'browser' | 'plan' | 'overview' | 'newTab';

export type RunnerStatus = 'running' | 'success' | 'error' | 'idle';

export interface RunnerPanel {
  id: string;
  kind: 'runner';
  /** Tab label — the script or run-hook name. */
  scriptName: string | null;
  /** The command this runner runs — the single source of truth for (re)starting
   *  and persisting it. Set for both run hooks and scripts (resolved up front). */
  scriptCommand: string | null;
  /** Live command/title for the panel header (updated from the runner's OSC title). */
  command: string | null;
  /** Where the command came from — drives the OUIJIT_HOOK_TYPE env var. A run
   *  hook and a named script are otherwise identical from here on. */
  source: 'hook' | 'script';
  /** When re-run while a live instance already runs in this task, kill the old
   *  one first. Opt-in per runnable (script or run hook); defaults off. */
  restartIfRunning: boolean;
  /** OUIJIT_HOOK_TYPE for a chat hook's script run on a chat card; otherwise derived from `source`. */
  hookType?: 'start' | 'continue' | 'review' | 'done';
  /** Chosen when the runner is started, independent of its terminal's; absent runs on the host. */
  sandbox?: SandboxPlacement;
  /** Set on top of the runner's own environment, on every (re)start. */
  env?: Record<string, string>;
  /** Run privately: an agent reading it learns how it ended, never what it printed. */
  private?: boolean;
  /** A shell to type in rather than a command: `scriptCommand` is empty, and each command's exit is not the panel's. */
  shell?: boolean;
  /** The sandboxed agent a shell was opened for, on its ask: it may read it though it runs outside its sandbox. */
  askedBy?: string;
  /** An approved ask's run, moved here from beside the card. Never restored: that would run it again unasked. */
  askId?: string;
  status: RunnerStatus;
  /** The last command's exit code, once one has finished. */
  exitCode?: number | null;
}

export interface BrowserPanel {
  id: string;
  kind: 'browser';
  url: string | null;
  /** As the page last reported them, for its tab. */
  title?: string;
  favicon?: string;
}

export interface PlanPanel {
  id: string;
  kind: 'plan';
  planPath: string;
}

export interface OverviewPanel {
  id: string;
  kind: 'overview';
}

/** A tab not yet anything: it becomes the script, file or page picked in it, and is not saved. */
export interface NewTabPanel {
  id: string;
  kind: 'newTab';
}

export type TerminalPanel = RunnerPanel | BrowserPanel | PlanPanel | OverviewPanel | NewTabPanel;

export function panelIcon(panel: TerminalPanel): string {
  switch (panel.kind) {
    case 'runner':
      return 'terminal';
    case 'browser':
      return 'globe-simple';
    case 'plan':
      return 'file-text';
    case 'overview':
      return 'tree-structure';
    case 'newTab':
      return 'magnifying-glass';
  }
}

/** Short host[:port] for a browser URL, or the raw string if it won't parse. */
function hostLabel(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** A new tab is only the field it is typed into: once it is not the open tab there is nothing left to show for it. */
export function keptPanels(panels: TerminalPanel[], activePanelId: string | null): TerminalPanel[] {
  return panels.filter((panel) => panel.kind !== 'newTab' || panel.id === activePanelId);
}

export function panelLabel(panel: TerminalPanel): string {
  switch (panel.kind) {
    case 'runner':
      return panel.scriptName || panel.command || 'Runner';
    case 'browser':
      return panel.title || (panel.url ? hostLabel(panel.url) : 'Browser');
    case 'plan':
      return panel.planPath.split('/').pop() ?? 'Markdown File';
    case 'overview':
      return 'Overview';
    case 'newTab':
      return 'New tab';
  }
}
