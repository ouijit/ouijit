/**
 * Task-start lifecycle. Owns the choreography of:
 *   - kicking off worktree creation
 *   - showing the proactive hook prompt
 *   - waiting for both to be ready, then spawning a terminal that runs the hook
 *
 * Lives outside any component so toggling between kanban and terminal views
 * does not abort or break in-flight starts. State is held in `projectStore`.
 */

import log from 'electron-log/renderer';
import { withinAccess } from '../sandbox/agentAccess';
import { addProjectTerminal } from '../components/terminal/terminalActions';
import { runOnTaskChat, type SetupCommand } from '../components/chat/chatActions';
import { terminalInstances } from '../components/terminal/terminalRegistry';
import { resolveMove, type TaskChat } from './moveHook';
import { CHAT_HOOK_LABELS, type ChatHookType, type TaskSurface } from '../chat/preferences';
import type { ChatAgentId } from '../chat/model';
import { fillHookVars, taskHookVars } from '../utils/hookEnvVars';
import { STATUS_LABELS } from '../components/kanban/statusLabels';
import { completeTask } from './taskCompletion';
import { headlessHookRun, hookSandbox, hookTypeForTransition, type HookControl } from './hookRun';
import { useProjectStore } from '../stores/projectStore';
import { joinStack, useAppStore } from '../stores/appStore';
import { getProjectTasks, loadTasks, projectDefaultSandbox } from '../stores/projectDataStore';
import { stackOf, useTerminalStore } from '../stores/terminalStore';
import {
  placementProvider,
  type RunHookResult,
  type SandboxPlacement,
  type TaskStatus,
  type TaskWithWorkspace,
} from '../types';

let placeholderCounter = 0;
/** Id for a loading slot standing in for a task's terminal while it spawns. */
export function makePlaceholderId(taskNumber: number): string {
  return `pending-${taskNumber}-${++placeholderCounter}`;
}

const taskStartLog = log.scope('taskStart');

const surfacedWarnings = new Set<string>();

export function surfaceStartWarnings(warnings?: string[]): void {
  if (!warnings) return;
  for (const w of warnings) {
    if (surfacedWarnings.has(w)) continue;
    surfacedWarnings.add(w);
    useProjectStore.getState().addToast(w, 'info');
  }
}

export interface BeginTransitionOptions {
  /** Original status before the drag — used to disambiguate start vs continue. */
  origStatus: TaskStatus;
  /** New column the task landed in. */
  newStatus: TaskStatus;
  /** Snapshot of the task at drop time. */
  task: TaskWithWorkspace;
  /** Hide the kanban (for foreground hook runs) when invoked. */
  onForegroundOpen?: () => void;
  /** CLI-driven hook control — when set, the start-hook dialog is skipped. */
  hookControl?: HookControl;
  /** Overrides the hook's own sandbox setting; with no hook to run, sandboxes the plain shell. */
  sandbox?: SandboxPlacement;
  /** Open the terminal behind the one in front, and leave keyboard focus where it is. */
  background?: boolean;
  /** What the task opens in, instead of the chat setting. */
  surface?: TaskSurface;
  /** Its chat's agent, instead of the one the project's tasks open with. */
  agent?: ChatAgentId;
  /** Its chat's model, chosen before its first message. */
  model?: string;
  /**
   * False where nothing waits to type into it: a chat task with no hook message, agent or model to start
   * with then opens no chat, so the chat a caller opens next on the task is its only one.
   */
  emptyChat?: boolean;
}

/**
 * Begin a task-status transition. Returns immediately — the operation runs to
 * completion in the background, surviving any view changes.
 */
export function beginTransition(projectPath: string, opts: BeginTransitionOptions): void {
  const { origStatus, newStatus, task, hookControl } = opts;
  const taskNumber = task.taskNumber;
  const t0 = performance.now();
  taskStartLog.info('beginTransition', { taskNumber, origStatus, newStatus, hookMode: hookControl?.mode });

  void runTransition(projectPath, opts, t0).catch((err) => {
    taskStartLog.error('transition failed', {
      taskNumber,
      error: err instanceof Error ? err.message : String(err),
    });
    useProjectStore.getState().addToast('Task transition failed', 'error');
    useProjectStore.getState().markTaskStartingDone(taskNumber);
  });
}

/**
 * Bulk-move several tasks to the same target status, then fan each one out
 * through `beginTransition` so worktrees get created and hook dialogs fire.
 * Used by the kanban's bulk action bar and multi-select drag — both produce
 * an N-task move that previously stopped at `setStatus` and silently skipped
 * every downstream hook. The hook dialogs queue up via `runHookQueue`,
 * presenting as a stepper instead of dropping all but the last.
 *
 * Returns the list of transitions that actually fired (filtered to tasks
 * whose status differed from the target). Selection is cleared and a toast
 * is emitted as a side effect.
 */
export async function bulkTransitionTasks(
  projectPath: string,
  taskNumbers: number[],
  newStatus: TaskStatus,
): Promise<Array<{ task: TaskWithWorkspace; origStatus: TaskStatus }>> {
  const store = useProjectStore.getState();
  const tasksByNumber = new Map(getProjectTasks(projectPath).map((t) => [t.taskNumber, t]));
  // Snapshot each task's status BEFORE mutating so we can drive beginTransition
  // with the right origStatus per task (start vs continue, etc.).
  const transitions = taskNumbers
    .map((n) => tasksByNumber.get(n))
    .filter((t): t is TaskWithWorkspace => !!t && t.status !== newStatus)
    .map((task) => ({ task, origStatus: task.status }));

  // Done has its own lifecycle (completeTask) that writes status itself, so
  // bulk-to-done fans straight into completeTask. Other statuses pre-write via
  // setStatus, then beginTransition handles the (start/continue/review) hook.
  if (newStatus === 'done') {
    const results = await Promise.allSettled(transitions.map(({ task }) => completeTask({ projectPath, task })));
    const succeeded: typeof transitions = [];
    const failed: Array<{ taskNumber: number; error: string }> = [];
    results.forEach((r, i) => {
      const tr = transitions[i];
      if (r.status === 'rejected') {
        failed.push({
          taskNumber: tr.task.taskNumber,
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
        });
      } else {
        succeeded.push(tr);
      }
    });
    store.clearSelection();
    if (succeeded.length > 0) {
      useProjectStore.getState().addToast(`Moved ${succeeded.length} tasks to ${STATUS_LABELS[newStatus]}`, 'success');
    }
    if (failed.length > 0) {
      const sample = failed[0].error;
      const suffix = failed.length > 1 ? ` (and ${failed.length - 1} more)` : '';
      useProjectStore.getState().addToast(`Failed to move ${failed.length} tasks: ${sample}${suffix}`, 'error');
    }
    return succeeded;
  }

  const results = await Promise.allSettled(
    transitions.map(({ task }) => window.api.task.setStatus(projectPath, task.taskNumber, newStatus)),
  );
  // Drop any task whose status change didn't actually land — both IPC
  // rejections and { success: false } responses. Otherwise beginTransition
  // would create a worktree for a task whose server-side status is still
  // the old one.
  const succeeded: typeof transitions = [];
  const failed: Array<{ taskNumber: number; error: string }> = [];
  results.forEach((r, i) => {
    const tr = transitions[i];
    if (r.status === 'rejected') {
      failed.push({
        taskNumber: tr.task.taskNumber,
        error: r.reason instanceof Error ? r.reason.message : String(r.reason),
      });
    } else if (!r.value.success) {
      failed.push({ taskNumber: tr.task.taskNumber, error: r.value.error ?? 'Failed to update status' });
    } else {
      succeeded.push(tr);
    }
  });

  await loadTasks(projectPath);
  store.clearSelection();

  for (const { task, origStatus } of succeeded) {
    beginTransition(projectPath, { origStatus, newStatus, task });
  }

  if (succeeded.length > 0) {
    useProjectStore.getState().addToast(`Moved ${succeeded.length} tasks to ${STATUS_LABELS[newStatus]}`, 'success');
  }
  if (failed.length > 0) {
    const sample = failed[0].error;
    const suffix = failed.length > 1 ? ` (and ${failed.length - 1} more)` : '';
    useProjectStore.getState().addToast(`Failed to move ${failed.length} tasks: ${sample}${suffix}`, 'error');
  }
  return succeeded;
}

async function runTransition(projectPath: string, opts: BeginTransitionOptions, t0: number): Promise<void> {
  const {
    task,
    origStatus,
    newStatus,
    onForegroundOpen,
    hookControl,
    sandbox: sandboxOverride,
    background,
    surface,
    agent,
    model,
  } = opts;
  const taskNumber = task.taskNumber;
  const transitioningToInProgress = newStatus === 'in_progress';

  // De-dupe: if the same task is already mid-start, drop this drop.
  if (transitioningToInProgress && useProjectStore.getState().startingTaskNumbers.has(taskNumber)) {
    taskStartLog.info('skipping duplicate start', { taskNumber });
    return;
  }

  const slotId = transitioningToInProgress ? makePlaceholderId(taskNumber) : null;

  // Insert a placeholder slot into the terminal stack right away so the user
  // immediately sees a card (with full chrome, hover, click cycling) flagged
  // as `isLoading`. The real terminal will replace it in place via
  // `rekeyTerminal` when it spawns, and the flag clears.
  if (slotId) {
    useProjectStore.getState().markTaskStarting(taskNumber);
    useTerminalStore
      .getState()
      .addTerminal(projectPath, slotId, { label: task.name, taskId: taskNumber, isLoading: true }, { background });
  }

  try {
    // 1. Look up any configured hook for this transition, of the surface the task opened as.
    const moveType = hookTypeForTransition(origStatus, newStatus);
    const {
      surface: taskSurface,
      hookType,
      hook,
      resumed,
    } = await resolveMove(projectPath, task, moveType, {
      surface,
      sandbox: sandboxOverride,
      agent,
    });
    if (moveType === 'start' || (surface && transitioningToInProgress)) {
      await window.api.task.setSurface(projectPath, taskNumber, taskSurface);
    }

    // 2. Kick off worktree creation in parallel with the hook prompt.
    const needsWorktree = transitioningToInProgress && !task.worktreePath;
    let worktreePromise: Promise<{
      success: boolean;
      worktreePath?: string;
      branch?: string;
      error?: string;
      warnings?: string[];
    }> | null = null;
    if (needsWorktree) {
      const tStart = performance.now();
      worktreePromise = window.api.task.start(projectPath, taskNumber).then((res) => {
        taskStartLog.info('worktree ready', {
          taskNumber,
          ms: Math.round(performance.now() - tStart),
          success: res.success,
        });
        return {
          success: res.success,
          worktreePath: res.worktreePath,
          branch: res.task?.branch,
          error: res.error,
          warnings: res.warnings,
        };
      });
    }

    // 3. Resolve the hook to run. A CLI caller (hookControl) has already
    // decided — skip the dialog entirely. Otherwise show the dialog
    // proactively if a hook is configured for this transition.
    let hookPromise: Promise<RunHookResult | null> = Promise.resolve(null);
    const sandbox = hookSandbox(sandboxOverride, hook, await projectDefaultSandbox(projectPath));
    // True when an interactive start-hook dialog is shown to the user. Clicking
    // its Cancel button (hookResult === null) is an explicit "don't run a hook
    // and don't open a terminal" — distinct from the no-hook drop, where a plain
    // shell is the whole point. We only honor that on this interactive path, not
    // for CLI-driven (hookControl) starts.
    const interactiveHookOffered = !hookControl && transitioningToInProgress && !!hookType && !!hook;
    if (hookControl) {
      // 'skip', or 'run' with no configured hook → plain shell (null).
      const resolved = headlessHookRun(hookControl, hook, sandbox);
      taskStartLog.info('hook resolved from CLI flags', {
        taskNumber,
        mode: hookControl.mode,
        ranHook: !!resolved,
      });
      hookPromise = Promise.resolve(resolved);
    } else if (hookType && hook?.message && !hook.command.trim()) {
      // Nothing runs on this machine: the message only goes to the task's own agent, so there is nothing to approve.
      hookPromise = Promise.resolve({ command: '', foreground: false, sandbox, message: hook.message });
    } else if (hookType && hook) {
      const tDialog = performance.now();
      hookPromise = useProjectStore
        .getState()
        .requestRunHook({ projectPath, hookType, hook, task, sandbox: placementProvider(sandbox) ?? 'none' })
        .then((res) => {
          taskStartLog.info('hook dialog closed', {
            taskNumber,
            ms: Math.round(performance.now() - tDialog),
            accepted: !!res,
          });
          // For an in_progress drop with "Run & Open", reveal the terminal
          // stack right away. The loading placeholder is already on-screen
          // and the worktree is still creating in parallel — there's no
          // reason to make the user wait staring at the kanban.
          if (res?.foreground && transitioningToInProgress && onForegroundOpen) {
            onForegroundOpen();
          }
          return res;
        });
    }

    // 4. Wait for both. Hook command runs only once the worktree is ready.
    const [worktreeResult, hookResult] = await Promise.all([worktreePromise, hookPromise]);

    // 5. Apply worktree outcome.
    let resolvedTask = task;
    if (worktreeResult) {
      if (!worktreeResult.success) {
        useProjectStore.getState().addToast(worktreeResult.error || 'Failed to create worktree', 'error');
        await loadTasks(projectPath);
        return;
      }
      surfaceStartWarnings(worktreeResult.warnings);
      if (worktreeResult.worktreePath) {
        resolvedTask = {
          ...task,
          worktreePath: worktreeResult.worktreePath,
          branch: worktreeResult.branch || task.branch,
        };
      }
    }

    await loadTasks(projectPath);

    // 6. Spawn the terminal. For in_progress drops we open a terminal (with the
    // hook command if accepted, otherwise a plain shell) so the loading slot
    // morphs into a real card. The exception: explicitly cancelling an offered
    // start-hook dialog means "move the task but open no terminal" — skip the
    // spawn and let the finally block remove the loading slot. For review/done
    // the terminal only spawns if the user accepted the hook.
    if (transitioningToInProgress) {
      if (interactiveHookOffered && !hookResult) {
        taskStartLog.info('start hook cancelled — moving to in_progress without a terminal', { taskNumber });
      } else if (opts.emptyChat === false && taskSurface === 'chat' && !hookResult && !agent && !model) {
        taskStartLog.info('nothing to send its chat — moving to in_progress without opening one', { taskNumber });
      } else {
        await spawnTerminalForInProgress(
          projectPath,
          resolvedTask,
          hookResult,
          hookType === 'continue' ? 'continue' : 'start',
          hookResult?.sandbox ?? sandbox,
          slotId,
          background,
          taskSurface === 'chat' ? { chat: resumed, agent, model } : null,
        );
      }
    } else if (hookResult && newStatus === 'in_review') {
      await runReviewHook(projectPath, resolvedTask, taskSurface, hookResult, onForegroundOpen);
    }

    taskStartLog.info('transition complete', {
      taskNumber,
      totalMs: Math.round(performance.now() - t0),
      ranHook: !!hookResult,
    });
  } finally {
    if (transitioningToInProgress) {
      useProjectStore.getState().markTaskStartingDone(taskNumber);
      // Clean up the loading slot if it's still around (failure or no spawn).
      // Successful spawns swap it for the real ptyId via rekeyTerminal.
      if (slotId) {
        const stillThere = useTerminalStore.getState().terminalsByProject[projectPath]?.includes(slotId);
        if (stillThere) {
          useTerminalStore.getState().removeTerminal(slotId);
        }
      }
    }
  }
}

/**
 * Spawn a terminal for a task that just landed in in_progress. Always opens a
 * terminal so the loading slot always resolves into a real card. The hook
 * command runs if the user accepted it; otherwise it's a plain shell.
 *
 * Note: the kanban-hide for foreground hooks happens earlier (right after the
 * dialog returns) so the user sees the loading placeholder immediately.
 */
async function spawnTerminalForInProgress(
  projectPath: string,
  task: TaskWithWorkspace,
  hookResult: RunHookResult | null,
  hookType: 'start' | 'continue',
  sandbox: SandboxPlacement | undefined,
  loadingSlot: string | null,
  background: boolean | undefined,
  asChat: { chat: TaskChat | null; agent: ChatAgentId | undefined; model?: string } | null,
): Promise<void> {
  if (!task.worktreePath) {
    // Worktree creation must have failed earlier; nothing to do.
    return;
  }

  if (asChat) {
    const worktree = { path: task.worktreePath, branch: task.branch || '' };
    await runOnTaskChat(
      projectPath,
      asChat.chat,
      {
        agent: asChat.agent,
        ...(asChat.model && { model: asChat.model }),
        worktree,
        taskId: task.taskNumber,
        sandbox,
        replaceLoadingId: loadingSlot ?? undefined,
      },
      await chatHookRun(projectPath, task, hookType, hookResult),
    );
    return;
  }

  const runConfig = hookResult
    ? { name: 'Start', command: hookResult.command, source: 'custom' as const, priority: 0 }
    : undefined;

  await addProjectTerminal(projectPath, runConfig, {
    existingWorktree: { path: task.worktreePath, branch: task.branch || '', createdAt: task.createdAt },
    taskId: task.taskNumber,
    skipAutoHook: true,
    sandbox,
    replaceLoadingId: loadingSlot ?? undefined,
    background,
  });
}

/** A chat hook as accepted: its script for a runner on the card, and its message with the task's variables filled in. */
async function chatHookRun(
  projectPath: string,
  task: TaskWithWorkspace,
  hookType: ChatHookType,
  hookResult: RunHookResult | null,
): Promise<{ setup?: SetupCommand; message?: string }> {
  if (!hookResult) return {};
  const worktree = { path: task.worktreePath ?? projectPath, branch: task.branch || '' };
  const live = (await window.api.task.getByNumber(projectPath, task.taskNumber)) ?? task;
  const vars = taskHookVars({ projectPath, worktree, name: live.name, task: live });
  return {
    ...(hookResult.command.trim() && {
      setup: {
        name: CHAT_HOOK_LABELS[hookType],
        command: hookResult.command,
        hookType,
        sandbox: hookResult.sandbox,
      },
    }),
    ...(hookResult.message && { message: fillHookVars(hookResult.message, vars) }),
  };
}

/** On a terminal task, in a new terminal beside it; on a chat task, on its latest chat, sent the hook's message. */
async function runReviewHook(
  projectPath: string,
  task: TaskWithWorkspace,
  surface: TaskSurface,
  hookResult: RunHookResult,
  onForegroundOpen?: () => void,
): Promise<void> {
  if (!task.worktreePath) return;
  if (surface === 'chat') {
    const latest = await window.api.chat.latestForTask(projectPath, task.taskNumber);
    const caller = typeof hookResult.sandbox === 'object' ? hookResult.sandbox : null;
    const chat =
      latest && withinAccess(latest.info.sandbox, caller) ? { id: latest.info.id, agent: latest.info.agent } : null;
    const wasOpen = !!chat && terminalInstances.has(chat.id);
    const id = await runOnTaskChat(
      projectPath,
      chat,
      {
        worktree: { path: task.worktreePath, branch: task.branch || '' },
        taskId: task.taskNumber,
        sandbox: hookResult.sandbox,
        background: !hookResult.foreground,
      },
      await chatHookRun(projectPath, task, 'review', hookResult),
    );
    if (hookResult.foreground && id) {
      if (wasOpen) useAppStore.getState().showTerminal(id);
      onForegroundOpen?.();
    }
    return;
  }
  await addProjectTerminal(
    projectPath,
    { name: 'Review', command: hookResult.command, source: 'custom', priority: 0 },
    {
      existingWorktree: { path: task.worktreePath, branch: task.branch || '', createdAt: task.createdAt },
      taskId: task.taskNumber,
      skipAutoHook: true,
      sandbox: hookResult.sandbox,
      background: !hookResult.foreground,
    },
  );
  if (hookResult.foreground && onForegroundOpen) onForegroundOpen();
}

/**
 * Creates a task and starts it as moving it to In progress would, start-hook
 * dialog and all, then shows its terminal. Resolves false when
 * the task could not be created; the draft is the caller's to keep.
 */
export async function createAndStartTask(
  projectPath: string,
  name: string,
  description: string | undefined,
): Promise<boolean> {
  const result = await window.api.task.create(projectPath, name, description);
  const taskNumber = result?.task?.taskNumber;
  const task =
    result?.success && taskNumber != null ? await window.api.task.getByNumber(projectPath, taskNumber) : null;
  if (!task) {
    useProjectStore.getState().addToast(result?.error ?? 'Failed to create task', 'error');
    return false;
  }
  startTodo(projectPath, task);
  return true;
}

/** Moves a to-do to In Progress as the board does, start hook and all, and shows its terminal. */
export function startTodo(projectPath: string, task: TaskWithWorkspace): void {
  const { selection } = useAppStore.getState();
  beginTransition(projectPath, { origStatus: 'todo', newStatus: 'in_progress', task });
  const { terminalsByProject, displayStates } = useTerminalStore.getState();
  const slot = terminalsByProject[projectPath]?.find((id) => displayStates[id]?.taskId === task.taskNumber);
  const own = stackOf({ ptyId: '', projectPath, taskId: task.taskNumber });
  if (slot) useAppStore.getState().showTerminal(slot, joinStack(selection, projectPath, own));
}
