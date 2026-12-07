/**
 * Cross-launch session restore: gather a snapshot of currently open terminals
 * (with their UI state) and persist it to a global setting. Hydrated on next
 * launch by RestoreBanner / sessionRestore.
 */

import log from 'electron-log/renderer';
import { useAppStore, type ProjectView } from '../../stores/appStore';
import { renameInStack, useTerminalStore } from '../../stores/terminalStore';
import type { RegisteredTerminal } from './terminalTypes';
import { terminalInstances } from './terminalRegistry';
import {
  SNAPSHOT_KEY,
  type LastSessionSnapshot,
  type SnapshotPanel,
  type SnapshotTerminal,
  type SnapshotTerminalUi,
} from '../../types';

const sessionLog = log.scope('sessionSnapshot');

export { SNAPSHOT_KEY };

// ── Gather ───────────────────────────────────────────────────────────

/** A card's panels and layout, as saved and restored with it. */
export function uiFor(term: RegisteredTerminal): SnapshotTerminalUi {
  const panels: SnapshotPanel[] = [];
  let activePanelIndex: number | null = null;

  for (const p of term.panels) {
    const before = panels.length;
    switch (p.kind) {
      case 'runner':
        if (p.askId) break;
        // Persist the script (not the live PTY) for one-click re-run.
        panels.push({
          kind: 'runner',
          scriptName: p.scriptName,
          scriptCommand: p.scriptCommand,
          source: p.source,
          restartIfRunning: p.restartIfRunning,
          sandboxProvider: p.sandbox,
          ...(p.env && { env: p.env }),
          ...(p.private && { private: true }),
          ...(p.shell && { shell: true }),
        });
        break;
      case 'browser':
        if (p.url) panels.push({ kind: 'browser', url: p.url });
        break;
      case 'plan':
        panels.push({ kind: 'plan', planPath: p.planPath });
        break;
      case 'newTab':
        break;
    }
    if (panels.length > before && p.id === term.activePanelId) activePanelIndex = panels.length - 1;
  }

  return {
    panels,
    activePanelIndex,
    panelFullWidth: term.panelFullWidth,
    panelSplitRatio: term.panelSplitRatio,
    diffPanelOpen: term.diffPanelOpen,
    tags: term.tags,
  };
}

let carried: SnapshotTerminal[] = [];

/**
 * The last launch's terminals the resume banner still offers. Saves keep them
 * until it is answered, since a save made meanwhile replaces the snapshot it
 * reads them from.
 */
export function carryIntoSnapshot(terminals: SnapshotTerminal[]): void {
  carried = terminals;
}

export function gatherSnapshot(): LastSessionSnapshot {
  const termStore = useTerminalStore.getState();
  const appStore = useAppStore.getState();

  const terminals: SnapshotTerminal[] = [];
  const projectFronts = new Map<string, string>();

  for (const ptyId of termStore.order) {
    const term = terminalInstances.get(ptyId);
    if (!term) continue; // pending/disposed instance — skip
    if (term.isRunner) continue; // runners are restored as state on their parent
    const projectPath = term.projectPath;
    if (!projectFronts.has(projectPath)) projectFronts.set(projectPath, ptyId);

    terminals.push({
      ptyId: term.ptyId,
      projectPath,
      taskNumber: term.taskId,
      worktreePath: term.worktreePath ?? null,
      worktreeBranch: term.worktreeBranch ?? null,
      sandboxProvider: term.sandbox,
      ...(term.surface === 'chat' && { surface: 'chat' as const }),
      ...(term.chatAgent && { chatAgent: term.chatAgent }),
      label: term.label || null,
      ordinalInProject: (termStore.terminalsByProject[projectPath] ?? []).indexOf(ptyId),
      isActiveInProject: projectFronts.get(projectPath) === ptyId,
      recencyRank: terminals.length,
      ui: uiFor(term),
    });
  }
  for (const term of carried) {
    if (!(term.ptyId && terminalInstances.has(term.ptyId))) terminals.push({ ...term, recencyRank: terminals.length });
  }

  return {
    version: 1,
    capturedAt: new Date().toISOString(),
    activeProjectPath: appStore.activeProjectPath,
    terminals,
    views: Object.fromEntries(
      Object.values(appStore.viewByProject).map((view) => [
        view.projectPath,
        view.kind === 'terminal' ? { stack: view.stack } : { page: 'board' as const },
      ]),
    ),
  };
}

/**
 * Puts back each project's last board or terminal stack. After a quit the
 * terminals come back under new ids, so `renamed` maps each captured id to the
 * one it was restored as.
 */
export function rememberSnapshotViews(snapshot: LastSessionSnapshot, renamed?: Map<string, string>): void {
  const views = Object.entries(snapshot.views ?? {}).flatMap(([projectPath, view]): ProjectView[] => {
    if (!('stack' in view)) return [{ kind: 'page', projectPath, page: 'board' }];
    const stack = renamed ? renameInStack(view.stack, renamed) : view.stack;
    return stack ? [{ kind: 'terminal', projectPath, stack }] : [];
  });
  useAppStore.getState().rememberViews(views);
}

// ── Debounced save ───────────────────────────────────────────────────

const SAVE_DEBOUNCE_MS = 500;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
// Tracks whether this session has ever had terminals open. Without this we'd
// overwrite the previous-launch snapshot during startup (when stores are
// transiently empty), clobbering it before the resume banner reads it.
let hadTerminalsThisSession = false;
// While restoreSession is mutating the stores, every change schedules a save
// that would re-populate the snapshot we're trying to clear. Suspend saves
// for the duration of restore; the post-restore clear has the final word.
let savesSuspended = false;

export function suspendSnapshotSaves(): void {
  savesSuspended = true;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
}

export function resumeSnapshotSaves(): void {
  savesSuspended = false;
}

export function scheduleSnapshotSave(): void {
  if (savesSuspended) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSnapshotNow, SAVE_DEBOUNCE_MS);
}

// Gather the current state and fire the persist IPC. Kept synchronous (the IPC
// is dispatched without awaiting) so it can run inside a `beforeunload` handler,
// where the renderer tears down before any promise would resolve — the message
// is still posted to the main process, which writes it.
function persistSnapshotNow(): void {
  const snapshot = gatherSnapshot();
  if (snapshot.terminals.length === 0) {
    // Don't touch the persisted snapshot until we've seen at least one terminal
    // this session — otherwise we'd clobber the previous-launch snapshot before
    // the resume banner has had a chance to read it.
    if (!hadTerminalsThisSession) return;
    // Had terminals, now don't — user closed the last one. Clear snapshot so
    // the next launch doesn't show a stale resume banner.
    void window.api.globalSettings.set(SNAPSHOT_KEY, '');
    return;
  }
  hadTerminalsThisSession = true;
  void window.api.globalSettings.set(SNAPSHOT_KEY, JSON.stringify(snapshot));
}

async function saveSnapshotNow(): Promise<void> {
  saveTimer = null;
  if (savesSuspended) return;
  try {
    persistSnapshotNow();
  } catch (err) {
    sessionLog.warn('snapshot save failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Persist immediately, cancelling any pending debounced save. Must run on
 * renderer unload: the pending timer is discarded when the renderer tears
 * down, so anything changed inside the debounce window would never reach the
 * snapshot and reconnect would restore a stale layout.
 */
export function flushSnapshotSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (savesSuspended) return;
  try {
    persistSnapshotNow();
  } catch {
    /* best-effort on unload */
  }
}

// ── Subscribe & wire ─────────────────────────────────────────────────

let installed = false;

/**
 * Subscribe to terminal/app-store changes that should trigger a re-snapshot.
 * Idempotent — calling more than once is a no-op.
 */
export function installSessionAutoSave(): void {
  if (installed) return;
  installed = true;

  // Snapshot whenever terminal layout / display state changes.
  useTerminalStore.subscribe(() => scheduleSnapshotSave());

  // Snapshot whenever active project changes (so resume nav lands correctly).
  useAppStore.subscribe(() => scheduleSnapshotSave());

  // Flush any pending save before the renderer unloads (refresh / reload / quit)
  // so changes made within the debounce window survive. The PTYs outlive a
  // reload, and reconnectOrphanedSessions reads this snapshot to restore each
  // terminal's panels — a dropped pending save means they come back bare.
  window.addEventListener('beforeunload', flushSnapshotSave);
  window.addEventListener('pagehide', flushSnapshotSave);
}

/**
 * The snapshot's terminals in recency order, front first. A snapshot written
 * before recency was recorded keeps each project's creation order with its
 * active terminal in front, and the project that was open ahead of the rest.
 */
export function snapshotRecency(snapshot: LastSessionSnapshot): SnapshotTerminal[] {
  const terminals = snapshot.terminals;
  if (terminals.every((t) => t.recencyRank != null)) {
    return [...terminals].sort((a, b) => a.recencyRank! - b.recencyRank!);
  }
  const byProject = new Map<string, SnapshotTerminal[]>();
  if (snapshot.activeProjectPath) byProject.set(snapshot.activeProjectPath, []);
  for (const t of terminals) byProject.set(t.projectPath, [...(byProject.get(t.projectPath) ?? []), t]);
  return [...byProject.values()].flatMap((list) =>
    [...list].sort(
      (a, b) => Number(b.isActiveInProject) - Number(a.isActiveInProject) || a.ordinalInProject - b.ordinalInProject,
    ),
  );
}

// ── Read on launch ───────────────────────────────────────────────────

export async function readSnapshot(): Promise<LastSessionSnapshot | null> {
  try {
    const raw = await window.api.globalSettings.get(SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LastSessionSnapshot;
    if (parsed.version !== 1 || !Array.isArray(parsed.terminals)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Once the resume banner is answered, what is open now is all the next launch brings back. */
export async function settleSnapshot(): Promise<void> {
  carried = [];
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    const snapshot = gatherSnapshot();
    await window.api.globalSettings.set(SNAPSHOT_KEY, snapshot.terminals.length > 0 ? JSON.stringify(snapshot) : '');
  } catch {
    /* best-effort */
  }
}
