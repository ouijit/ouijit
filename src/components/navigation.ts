/**
 * Shared navigation actions for the sidebar, the command palette, the board
 * and the recents panel.
 *
 * Nothing here feeds palette frecency. What the user ends up looking at is a
 * visit, and `visitTracker` reads that off the view itself.
 */

import type {
  Project,
  SandboxBackendId,
  SandboxPlacement,
  SandboxProviderId,
  TaskWithWorkspace,
  WorktreeInfo,
} from '../types';
import { joinStack, useAppStore, type ProjectPage } from '../stores/appStore';
import { useProjectStore } from '../stores/projectStore';
import { loadTasks, projectDefaultSandbox } from '../stores/projectDataStore';
import { stackFrom, stackMembers, stackOf, terminalUnit, unitsOf, useTerminalStore } from '../stores/terminalStore';
import { useCanvasStore } from '../stores/canvasStore';
import { addProjectTerminal, reconnectOrphanedSessions } from './terminal/terminalActions';
import { addChatCard, reconnectChatSessions, type AddChatCardOptions } from './chat/chatActions';
import { opensAsChat } from '../services/chatSettings';
import { makePlaceholderId, surfaceStartWarnings } from '../services/taskStartService';
import { terminalInstances } from './terminal/terminalRegistry';
import { ensureWorktree } from '../services/worktreeRecovery';
import { UNTITLED_CHAT, type TaskSurface } from '../chat/preferences';
import { openHomeChat } from './chat/homeChatActions';
import { openGithubIssueInPanel, openPullRequestInPanel } from '../services/githubTaskActions';
import { openLinearIssueInPanel } from '../services/linearTaskActions';
import { usePanelStore, type OpenItem, type PanelList } from '../stores/panelStore';
import { useGithubStore } from '../stores/githubStore';
import { useLinearStore } from '../stores/linearStore';
import { asOneMove, currentPlace, travel, type Place } from '../stores/navigationHistory';
import type { ChatAgentId, CardChatSummary } from '../chat/model';

/** Tasks load first, so a board's first paint has its cards. */
export async function openProjectPage(path: string, page: ProjectPage): Promise<void> {
  if (page === 'board') await loadTasks(path);
  useAppStore.getState().openPage(path, page);
}

/** Back to the board or terminal stack the project last had, else its board. */
export async function openProject(path: string): Promise<void> {
  const view = useAppStore.getState().projectView(path);
  if (view?.kind === 'terminal') useAppStore.getState().select(view);
  else await openProjectPage(path, 'board');
}

function showTaskTerminals(projectPath: string, taskNumber: number): void {
  const [front] = stackMembers(useTerminalStore.getState(), stackOf({ ptyId: '', projectPath, taskId: taskNumber }));
  if (front) useAppStore.getState().showTerminal(front);
}

/** A shell in `projectPath`, shown once it spawns, in the stack on screen when that is the same project's. */
export async function openShell(projectPath: string, sandboxProvider?: SandboxBackendId): Promise<void> {
  const { selection } = useAppStore.getState();
  if (!(await addProjectTerminal(projectPath, undefined, { sandbox: sandboxProvider }))) return;
  const [front] = useTerminalStore.getState().order;
  if (!front) return;
  useAppStore
    .getState()
    .showTerminal(front, joinStack(selection, projectPath, stackOf({ ptyId: front, projectPath, taskId: null })));
}

/**
 * A chat in the project's own checkout, as `openShell` opens a shell there: no
 * task, in the project's default sandbox, with the agent tasks open with.
 */
export async function openProjectChat(projectPath: string, sandboxProvider?: SandboxBackendId): Promise<void> {
  const sandbox = sandboxProvider ?? (await projectDefaultSandbox(projectPath));
  await showProjectChat(projectPath, { sandbox, label: UNTITLED_CHAT });
}

export async function reopenProjectChat(projectPath: string, chat: CardChatSummary): Promise<void> {
  await showProjectChat(projectPath, { id: chat.id, agent: chat.agent, sandbox: chat.sandbox ?? undefined });
}

async function showProjectChat(projectPath: string, options: AddChatCardOptions): Promise<void> {
  const { selection } = useAppStore.getState();
  if (!(await addChatCard(projectPath, options))) return;
  const [front] = useTerminalStore.getState().order;
  if (!front) return;
  useAppStore
    .getState()
    .showTerminal(front, joinStack(selection, projectPath, stackOf({ ptyId: front, projectPath, taskId: null })));
}

/** Fit and focus a terminal's xterm once React has had a frame to mount it. */
function focusXterm(ptyId: string): void {
  requestAnimationFrame(() => {
    const instance = terminalInstances.get(ptyId);
    if (!instance) return;
    instance.fit();
    instance.focus();
  });
}

/**
 * Brings a terminal to the front, reconnecting a session this renderer has not
 * hydrated yet. `reconnectOrphanedSessions` is idempotent, so this is safe for
 * registered projects too. `projectPath` is needed only for the unhydrated
 * case.
 */
export async function focusTerminal(
  ptyId: string,
  { projectPath, stack }: { projectPath?: string; stack?: string } = {},
): Promise<void> {
  let display = useTerminalStore.getState().displayStates[ptyId];
  if (!display) {
    if (!projectPath) return;
    await reconnectOrphanedSessions(projectPath);
    await reconnectChatSessions(projectPath);
    display = useTerminalStore.getState().displayStates[ptyId];
    if (!display) return;
  }

  const ownerPath = display.projectPath;
  useAppStore.getState().showTerminal(ptyId, stack);

  if (useProjectStore.getState().terminalLayout === 'canvas') {
    const canvas = useCanvasStore.getState().canvasByProject[ownerPath];
    if (canvas) {
      const nodes = canvas.nodes.map((node) => ({ ...node, selected: node.id === ptyId }));
      useCanvasStore.getState().loadCanvas(ownerPath, { ...canvas, nodes });
    }
  }

  focusXterm(ptyId);
}

export interface OpenTaskShellOptions {
  /**
   * `resume` relaunches the project's continue hook in the worktree — picking
   * the agent session back up. `shell` opens a plain shell. A task that has
   * never been started lands as a plain shell either way: `task.start` leaves
   * nothing to resume.
   */
  mode: 'resume' | 'shell';
  /** Never persisted on the task — passed straight to the spawn. */
  sandbox?: SandboxPlacement;
  /** A new one of these, in place of picking the task back up the way the chat setting says. */
  fresh?: TaskSurface;
  /** The id the terminal's session takes, where one opens; a chat's is in `chat`. */
  ptyId?: string;
  /** A fresh chat: its id, its agent where not the chat setting's, and its first message. */
  chat?: { id?: string; agent?: ChatAgentId; prompt?: string };
  replaceLoadingId?: string;
  background?: boolean;
}

/**
 * The worktree a task's actions run in: recovered when it has gone missing,
 * created when the task has never been started. `beginTask` behind
 * `task.start` creates the branch and worktree and moves a todo task to
 * in_progress; it runs no hook.
 *
 * Null means there is nothing to open — including when the user declined to
 * recover a missing worktree, in which case they have already been told why.
 */
export async function ensureTaskWorktree(projectPath: string, task: TaskWithWorkspace): Promise<WorktreeInfo | null> {
  if (task.branch) {
    const ensured = await ensureWorktree(projectPath, task);
    return ensured && { path: ensured.path, branch: ensured.branch, createdAt: task.createdAt };
  }

  const result = await window.api.task.start(projectPath, task.taskNumber);
  if (!result.success || !result.worktreePath) {
    useProjectStore.getState().addToast(result.error || `Failed to open T-${task.taskNumber}`, 'error');
    return null;
  }
  surfaceStartWarnings(result.warnings);
  void loadTasks(projectPath);
  return { path: result.worktreePath, branch: result.task?.branch || '', createdAt: task.createdAt };
}

/** Navigating to the shell it spawns is the caller's concern. */
export async function openTaskShell(
  projectPath: string,
  task: TaskWithWorkspace,
  options: OpenTaskShellOptions,
): Promise<boolean> {
  const skipAutoHook = options.mode === 'shell' || options.fresh === 'terminal' || !task.branch;

  const worktree = await ensureTaskWorktree(projectPath, task);
  if (!worktree) return false;

  const chat = options.fresh ? options.fresh === 'chat' : await opensAsChat(projectPath, task.surface);
  if (options.mode === 'resume' && chat) {
    return addChatCard(projectPath, {
      id: options.chat?.id,
      agent: options.chat?.agent,
      firstPrompt: options.chat?.prompt,
      worktree,
      taskId: task.taskNumber,
      sandbox: options.sandbox ?? (await projectDefaultSandbox(projectPath)),
      replaceLoadingId: options.replaceLoadingId,
      background: options.background,
      resumeLatest: !options.fresh,
    });
  }

  return addProjectTerminal(projectPath, undefined, {
    ptyId: options.ptyId,
    existingWorktree: worktree,
    taskId: task.taskNumber,
    skipAutoHook,
    // A terminal that runs the continue hook resolves its own default.
    sandbox: options.sandbox ?? (skipAutoHook ? await projectDefaultSandbox(projectPath) : undefined),
    replaceLoadingId: options.replaceLoadingId,
    background: options.background,
  });
}

/** The task's session in `place`, or anywhere, nearest the front: what Open shows rather than starting another. */
export function openTaskSessionIn(
  projectPath: string,
  taskNumber: number,
  place?: SandboxProviderId,
): string | undefined {
  const state = useTerminalStore.getState();
  return stackMembers(state, stackOf({ ptyId: '', projectPath, taskId: taskNumber })).find((id) => {
    const display = state.displayStates[id];
    return display && !display.exited && (place === undefined || (display.sandboxProvider ?? 'none') === place);
  });
}

/**
 * Open, as the task menu offers it: the task's session in that place, or one
 * started there, in front of `stack` or its own. `another` always starts one.
 */
export async function openTaskTerminal(
  projectPath: string,
  task: TaskWithWorkspace,
  sandboxProvider?: SandboxProviderId,
  { stack, another = false }: { stack?: string; another?: boolean } = {},
): Promise<void> {
  const open = another ? undefined : openTaskSessionIn(projectPath, task.taskNumber, sandboxProvider);
  if (open) {
    useAppStore.getState().showTerminal(open, stack);
    return;
  }
  if (!(await openTaskShell(projectPath, task, { mode: 'resume', sandbox: sandboxProvider }))) return;
  const [front] = useTerminalStore.getState().order;
  if (front) useAppStore.getState().showTerminal(front, stack);
}

/** A new chat, or a plain terminal, on a task, beside whatever it already has. */
export async function openTaskSession(
  projectPath: string,
  task: TaskWithWorkspace,
  surface: TaskSurface,
  sandboxProvider: SandboxProviderId,
  stack?: string,
): Promise<void> {
  if (!(await openTaskShell(projectPath, task, { mode: 'resume', fresh: surface, sandbox: sandboxProvider }))) return;
  const [front] = useTerminalStore.getState().order;
  if (front) useAppStore.getState().showTerminal(front, stack);
}

/** `openTaskSession` in the project's default place, joining the stack on screen. */
export async function openTaskSessionInView(
  projectPath: string,
  task: TaskWithWorkspace,
  surface: TaskSurface,
): Promise<void> {
  const { selection } = useAppStore.getState();
  const before = new Set(useTerminalStore.getState().order);
  if (!(await openTaskShell(projectPath, task, { mode: 'resume', fresh: surface }))) return;
  const terminals = useTerminalStore.getState();
  // Another card may have come to the front while this one started.
  const opened = terminals.order.find((id) => !before.has(id));
  if (!opened) return;
  let stack: string | undefined;
  if (selection.kind === 'terminal') {
    const joined = stackMembers(terminals, selection.stack).includes(opened);
    stack = joined ? selection.stack : stackFrom([...unitsOf(selection.stack), terminalUnit(opened)]);
  }
  useAppStore.getState().showTerminal(opened, stack);
}

/** One of a task's earlier chats, open as a card again with its conversation. */
export async function openTaskChat(projectPath: string, task: TaskWithWorkspace, chat: CardChatSummary): Promise<void> {
  const worktree = await ensureTaskWorktree(projectPath, task);
  if (!worktree) return;
  const opened = await addChatCard(projectPath, {
    id: chat.id,
    agent: chat.agent,
    worktree,
    taskId: task.taskNumber,
    sandbox: chat.sandbox ?? undefined,
  });
  if (opened) useAppStore.getState().showTerminal(chat.id);
}

/** Lands on the first task that actually opened. */
export async function openTasks(
  tasks: { project: Project; task: TaskWithWorkspace }[],
  mode: OpenTaskShellOptions['mode'] = 'resume',
): Promise<void> {
  const opened = await Promise.all(tasks.map(({ project, task }) => openTaskShell(project.path, task, { mode })));
  const landing = tasks[opened.indexOf(true)];
  if (landing) showTaskTerminals(landing.project.path, landing.task.taskNumber);
}

/**
 * Creating a worktree takes long enough to see, so this borrows the kanban
 * drop's staging rather than awaiting it behind a closed palette: a loading slot
 * goes into the stack first and the view moves to it immediately, so the card is
 * on screen — with its chrome, in its final position — while git works. The real
 * terminal then takes that slot's place via `replaceLoadingId` instead of
 * appearing from nowhere once everything is ready.
 */
async function startTaskWorktree(project: Project, task: TaskWithWorkspace): Promise<void> {
  // A second Enter on a row whose start is still in flight would stage a
  // duplicate slot and race the first spawn.
  if (useProjectStore.getState().startingTaskNumbers.has(task.taskNumber)) return;

  const slotId = makePlaceholderId(task.taskNumber);
  useProjectStore.getState().markTaskStarting(task.taskNumber);
  useTerminalStore
    .getState()
    .addTerminal(project.path, slotId, { label: task.name || 'Untitled', taskId: task.taskNumber, isLoading: true });

  try {
    useAppStore.getState().showTerminal(slotId);
    await openTaskShell(project.path, task, { mode: 'shell', replaceLoadingId: slotId });
  } finally {
    useProjectStore.getState().markTaskStartingDone(task.taskNumber);
    // A successful spawn swapped the slot for the real ptyId; anything else
    // leaves it behind as a card that would never resolve.
    if (useTerminalStore.getState().terminalsByProject[project.path]?.includes(slotId)) {
      useTerminalStore.getState().removeTerminal(slotId);
    }
  }
}

/**
 * What opening a task does, given the state it happens to be in.
 *
 * Two surfaces offer "take me to the work on this": the mod+K switcher's task
 * rows and the GitHub panel's issue rows.
 */
export type TaskOpenAction = 'focus' | 'open' | 'start';

export const TASK_OPEN_LABEL: Record<TaskOpenAction, string> = {
  focus: 'Focus terminal',
  open: 'Open worktree',
  start: 'Start task',
};

/** The live shell for a task, if one is registered for its project. */
function liveTerminalForTask(projectPath: string, taskNumber: number): string | null {
  const store = useTerminalStore.getState();
  for (const ptyId of store.terminalsByProject[projectPath] ?? []) {
    const display = store.displayStates[ptyId];
    if (display && !display.isLoading && display.taskId === taskNumber) return ptyId;
  }
  return null;
}

export function taskOpenAction(projectPath: string, task: TaskWithWorkspace): TaskOpenAction {
  if (liveTerminalForTask(projectPath, task.taskNumber)) return 'focus';
  return task.worktreePath && task.branch ? 'open' : 'start';
}

/**
 * Go to a task's work: focus its shell, open one in its worktree, or create the
 * worktree first.
 *
 * `knownPtyId` lets a caller that already resolved a live shell pass it in. The
 * switcher does: it merges the store with `getActiveSessions`, so it can see
 * shells in projects this renderer never hydrated, which a store lookup here
 * would miss.
 */
export async function activateTask(project: Project, task: TaskWithWorkspace, knownPtyId?: string): Promise<void> {
  const ptyId = knownPtyId ?? liveTerminalForTask(project.path, task.taskNumber);
  if (ptyId) {
    await focusTerminal(ptyId, { projectPath: project.path });
    return;
  }
  if (task.worktreePath && task.branch) {
    await openTasks([{ project, task }], 'shell');
    return;
  }
  await startTaskWorktree(project, task);
}

/**
 * A move that takes more than one step, or waits on something between them,
 * as one place in the history rather than each step it passes through.
 */
export function navigate<T>(work: () => Promise<T>): Promise<T> {
  return asOneMove(work);
}

/** Back to the last place the user was that is still there, or Forward again to where Back left. */
export function goTo(direction: 'back' | 'forward'): Promise<void> {
  return asOneMove(async () => {
    const place = travel(direction, currentPlace());
    if (place) await restorePlace(place);
  }, false);
}

async function restorePlace(place: Place): Promise<void> {
  switch (place.kind) {
    case 'terminal':
      await focusTerminal(place.ptyId, { stack: place.stack });
      return;
    case 'chat':
      await openHomeChat(place.conversation);
      return;
    case 'app-settings':
      useAppStore.getState().select({ kind: 'app-settings' });
      return;
    case 'page':
      if (place.page === 'pull-requests') showPanel(place.projectPath, place.list, place.open);
      else await openProjectPage(place.projectPath, place.page);
  }
}

function showPanel(projectPath: string, list: PanelList, open: OpenItem): void {
  if (open?.source === 'github-pr') openPullRequestInPanel(projectPath, open.number);
  else if (open?.source === 'github-issue') openGithubIssueInPanel(projectPath, open.number);
  else if (open?.source === 'linear') openLinearIssueInPanel(projectPath, open.id);
  else {
    useAppStore.getState().openPage(projectPath, 'pull-requests');
    usePanelStore.getState().setProject(projectPath);
    useGithubStore.getState().closeDetail();
    useLinearStore.getState().closeDetail();
  }
  usePanelStore.getState().setListView(list);
}
