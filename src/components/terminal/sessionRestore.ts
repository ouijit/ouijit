/**
 * Walk a LastSessionSnapshot and respawn each terminal in its original
 * project/worktree, applying its persisted UI state. Skips silently when a
 * terminal is no longer restorable (project removed, task deleted/done,
 * worktree dir missing).
 */

import log from 'electron-log/renderer';
import { restoredSelection, useAppStore, type Selection } from '../../stores/appStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { openRestoredTerminals, startRestoredTerminal, type RestoredTerminal } from './terminalActions';
import type { OuijitTerminal } from './terminalReact';
import { addChatCard } from '../chat/chatActions';
import { terminalInstances } from './terminalRegistry';
import { suspendSnapshotSaves, resumeSnapshotSaves, snapshotRecency, rememberSnapshotViews } from './sessionSnapshot';
import { detectPullRequestsForProject } from '../../services/githubTaskActions';
import { generateId } from '../../utils/ids';
import type { LastSessionSnapshot, Project, SnapshotTerminal, TaskWithWorkspace } from '../../types';

const restoreLog = log.scope('sessionRestore');

/** Each start does sandbox and git setup in main; unbounded, a large session's would queue ahead of the user's own requests. */
const SPAWN_CONCURRENCY = 6;

export interface RestorableEntry {
  project: Project;
  taskNumber: number | null;
  task: TaskWithWorkspace | null;
  label: string | null;
  ordinalInProject: number;
  source: SnapshotTerminal;
}

interface RestoreCounts {
  total: number;
  tasks: number;
  projects: number;
}

/**
 * Walk the snapshot, dropping entries whose project/task is gone, and return
 * a list enriched with the current project + task metadata. Counts are
 * derived from this list so banner copy and the expanded preview never
 * disagree.
 */
export async function listRestorable(snapshot: LastSessionSnapshot): Promise<RestorableEntry[]> {
  const projects = useAppStore.getState().projects;
  const projectByPath = new Map(projects.map((p) => [p.path, p]));
  const kept = snapshot.terminals.filter((t) => projectByPath.has(t.projectPath) && !isProjectChat(t));

  const withTasks = [...new Set(kept.filter((t) => t.taskNumber != null).map((t) => t.projectPath))];
  const tasksByProject = new Map(
    await Promise.all(
      withTasks.map(
        async (path) =>
          [path, new Map((await window.api.task.getAll(path)).map((task) => [task.taskNumber, task]))] as const,
      ),
    ),
  );

  return kept.flatMap((t): RestorableEntry[] => {
    const task = t.taskNumber == null ? null : (tasksByProject.get(t.projectPath)?.get(t.taskNumber) ?? null);
    if (t.taskNumber != null && (!task || task.status === 'done')) return [];
    return [
      {
        project: projectByPath.get(t.projectPath)!,
        taskNumber: t.taskNumber,
        task,
        label: t.label,
        ordinalInProject: t.ordinalInProject,
        source: t,
      },
    ];
  });
}

/** A chat on a project with no task, which comes back at launch on its own rather than from the resume banner. */
export function isProjectChat(terminal: SnapshotTerminal): terminal is SnapshotTerminal & { ptyId: string } {
  return terminal.surface === 'chat' && terminal.taskNumber == null && !!terminal.ptyId;
}

/** The project chats open at quit, back as cards with their transcripts; each one's agent starts once it is shown. */
export async function restoreProjectChats(snapshot: LastSessionSnapshot): Promise<void> {
  const projects = new Set(useAppStore.getState().projects.map((p) => p.path));
  const chats = snapshotRecency(snapshot).filter(
    (t) => isProjectChat(t) && projects.has(t.projectPath) && !terminalInstances.has(t.ptyId),
  );
  suspendSnapshotSaves();
  try {
    for (const chat of chats.reverse()) {
      await addChatCard(chat.projectPath, {
        id: chat.ptyId,
        agent: chat.chatAgent,
        sandbox: chat.sandboxProvider,
        label: chat.label ?? undefined,
        initialUiState: chat.ui,
        dormant: true,
      });
    }
  } finally {
    resumeSnapshotSaves();
  }
}

export function summarizeRestorable(entries: RestorableEntry[]): RestoreCounts {
  const projectSet = new Set(entries.map((e) => e.project.path));
  const taskSet = new Set(entries.filter((e) => e.taskNumber != null).map((e) => `${e.project.path}#${e.taskNumber}`));
  return { total: entries.length, tasks: taskSet.size, projects: projectSet.size };
}

/**
 * Chat, or the app's settings, when one was on screen at quit. Launch leaves
 * the last view to the resume banner whenever there is a session to resume,
 * and the session only knows projects, so these come back from here.
 */
async function lastAppView(): Promise<Selection | null> {
  const saved = restoredSelection(await window.api.globalSettings.get('lastActiveView'), []);
  if (saved?.kind === 'chat' && useHomeChatStore.getState().enabled) return saved;
  return saved?.kind === 'app-settings' ? saved : null;
}

/** On dismissing the resume banner: back to Chat or the app's settings, if one was on screen. */
export async function returnToLastAppView(): Promise<void> {
  const view = await lastAppView();
  if (view) useAppStore.getState().select(view);
}

/**
 * Put the session's cards and views back. Resolves once they are up, with
 * `shellsStarted` for the shells behind them, which start after.
 */
export async function restoreSession(
  snapshot: LastSessionSnapshot,
  entries: RestorableEntry[],
): Promise<{ shellsStarted: Promise<void> }> {
  const projects = useAppStore.getState().projects;
  const appView = await lastAppView();
  const projectByPath = new Map(projects.map((p) => [p.path, p]));

  // Suspend snapshot auto-save during restore: every spawn/navigate fires a
  // store update that would otherwise schedule a save and re-populate the
  // snapshot key the caller is about to clear.
  suspendSnapshotSaves();
  let shells: { spec: RestoredTerminal; term: OuijitTerminal | null }[];
  try {
    const rank = new Map(snapshotRecency(snapshot).map((t, i) => [t, i]));
    const frontToBack = [...entries].sort((a, b) => (rank.get(a.source) ?? 0) - (rank.get(b.source) ?? 0));
    const renamed = new Map<string, string>();

    const isChat = (e: RestorableEntry) => e.source.surface === 'chat' && !!e.source.ptyId;
    const chats = frontToBack.filter(isChat);
    const specs = frontToBack.filter((e) => !isChat(e)).map(restoredTerminal);
    const terms = openRestoredTerminals(specs.map((s) => s.spec));
    shells = specs.map(({ spec }, i) => ({ spec, term: terms[i] }));
    specs.forEach(({ from, spec }, i) => {
      if (from && terms[i]) renamed.set(from, spec.ptyId);
    });
    await Promise.all(chats.map((entry) => restoreTaskChat(entry, renamed)));
    for (const t of snapshot.terminals) {
      if (isProjectChat(t) && terminalInstances.has(t.ptyId)) renamed.set(t.ptyId, t.ptyId);
    }

    const restoredId = (t: SnapshotTerminal) => (t.ptyId ? (renamed.get(t.ptyId) ?? []) : []);
    useTerminalStore.getState().restoreOrder(
      frontToBack.flatMap((e) => restoredId(e.source)),
      [...snapshot.terminals].sort((a, b) => a.ordinalInProject - b.ordinalInProject).flatMap(restoredId),
    );
    rememberSnapshotViews(snapshot, renamed);
    const active = snapshot.activeProjectPath;
    if (appView) {
      useAppStore.getState().select(appView);
    } else if (active && projectByPath.has(active)) {
      const app = useAppStore.getState();
      const view = app.projectView(active);
      if (view) app.select(view);
      else app.showProjectTerminals(active);
    }
  } finally {
    resumeSnapshotSaves();
  }

  for (const path of new Set(entries.filter((e) => e.taskNumber != null).map((e) => e.project.path))) {
    void detectPullRequestsForProject(path);
  }
  const shellsStarted = inParallel(
    shells.flatMap(({ spec, term }) => (term ? [() => startRestoredTerminal(term, spec)] : [])),
    SPAWN_CONCURRENCY,
  ).then(() => {});
  return { shellsStarted };
}

function restoredTerminal({ project, task, source }: RestorableEntry): { from: string | null; spec: RestoredTerminal } {
  return {
    from: source.ptyId ?? null,
    spec: {
      ptyId: generateId('pty'),
      projectPath: project.path,
      task,
      taskId: source.taskNumber,
      worktree: source.worktreePath
        ? { path: source.worktreePath, branch: source.worktreeBranch ?? '', createdAt: '' }
        : undefined,
      sandbox: source.sandboxProvider,
      label: source.label ?? undefined,
      ui: source.ui,
    },
  };
}

/** A task's chat comes back as its conversation under the same id, its agent started once it is looked at. */
async function restoreTaskChat({ project, task, source }: RestorableEntry, renamed: Map<string, string>) {
  const id = source.ptyId!;
  const card = {
    id,
    agent: source.chatAgent,
    worktree: source.worktreePath ? { path: source.worktreePath, branch: source.worktreeBranch ?? '' } : undefined,
    taskId: source.taskNumber ?? undefined,
    task,
    sandbox: source.sandboxProvider,
    label: source.label ?? undefined,
    initialUiState: source.ui,
  };
  try {
    // A conversation never stored has nothing to show dormant, so it starts.
    const resumed =
      (await addChatCard(project.path, { ...card, dormant: true })) || (await addChatCard(project.path, card));
    if (resumed) renamed.set(id, id);
  } catch (err) {
    restoreLog.warn('failed to restore chat', {
      projectPath: project.path,
      taskNumber: source.taskNumber,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function inParallel<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  return results;
}
