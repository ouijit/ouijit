/**
 * Single done-transition lifecycle. All three entry points (kanban drag,
 * terminal Close Task menu, CLI set-status done) funnel through `completeTask`
 * so the observable behavior of marking a task done is identical regardless
 * of where it's triggered.
 *
 * Order is (prompt) → spawn → persist, which ends the task's other sessions. With no hookControl
 * the Done dialog is shown first — the same prompt every other column shows —
 * and its result drives the spawn; shift-drag and the CLI pass an explicit
 * hookControl to run/skip headlessly.
 */

import log from 'electron-log/renderer';
import { addProjectTerminal } from '../components/terminal/terminalActions';
import { useProjectStore } from '../stores/projectStore';
import { loadTasks, moveTask, projectDefaultSandbox } from '../stores/projectDataStore';
import { generateId } from '../utils/ids';
import { headlessHookRun, hookSandbox, type HookControl } from './hookRun';
import { hookForMove, moveSurface } from './chatSettings';
import { placementProvider, type SandboxPlacement, type TaskWithWorkspace } from '../types';

const completionLog = log.scope('taskCompletion');

export interface CompleteTaskOptions {
  projectPath: string;
  task: TaskWithWorkspace;
  /**
   * How to handle the done hook. Omit to prompt with the Done dialog (the
   * default for a kanban drop / terminal "Close Task"); set it to run the hook
   * headlessly, run a custom command, or skip — used by shift-drag and the CLI.
   */
  hookControl?: HookControl;
  /** Overrides the done hook's own sandbox setting. */
  sandbox?: SandboxPlacement;
  /**
   * Kanban-only: when set, also reorder the task within the done column.
   * When omitted, only the status is written.
   */
  targetIndex?: number;
  /**
   * Skip the `setStatus` write — the server has already persisted the status
   * (e.g. the CLI path: server PATCHed, then pushed `cli:task-completed`).
   * The renderer still needs to reload tasks to reflect the new status.
   */
  skipStatusWrite?: boolean;
}

/**
 * Per-(project, task) in-flight gate. A second concurrent call awaits the
 * first instead of running its own lifecycle — without this, two callers
 * (e.g. a shift-drag racing the CLI's cli:task-completed push) would each end
 * the other's freshly-spawned done-hook terminal.
 */
const inFlight = new Map<string, Promise<void>>();

export async function completeTask(opts: CompleteTaskOptions): Promise<void> {
  const key = `${opts.projectPath}:${opts.task.taskNumber}`;
  const existing = inFlight.get(key);
  if (existing) {
    completionLog.info('completeTask already in flight, awaiting prior call', {
      taskNumber: opts.task.taskNumber,
      projectPath: opts.projectPath,
    });
    return existing;
  }
  const promise = completeTaskInner(opts).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

async function completeTaskInner(opts: CompleteTaskOptions): Promise<void> {
  const { projectPath, task, hookControl, sandbox: sandboxOverride, targetIndex, skipStatusWrite } = opts;
  const taskNumber = task.taskNumber;
  completionLog.info('completing task', {
    taskNumber,
    projectPath,
    hookMode: hookControl?.mode ?? 'prompt',
    hasTargetIndex: targetIndex != null,
    skipStatusWrite,
  });

  // 1. Resolve the effective hook command + how to run it. With no hookControl
  //    the Done dialog is shown (if a hook is configured), matching the dialog
  //    every other column transition shows; the dialog's foreground choice is
  //    honored. Headless modes (run/command/skip) come from shift-drag or the
  //    CLI flags and never prompt.
  let effectiveCommand: string | null = null;
  let foreground = false;
  let sandbox: SandboxPlacement = 'none';
  if (hookControl?.mode !== 'skip') {
    const doneHook = await hookForMove(projectPath, 'done', await moveSurface(projectPath, 'done', task, undefined));
    sandbox = hookSandbox(sandboxOverride, doneHook, await projectDefaultSandbox(projectPath));
    if (hookControl) {
      const resolved = headlessHookRun(hookControl, doneHook, sandbox);
      effectiveCommand = resolved?.command ?? null;
    } else if (doneHook) {
      const result = await useProjectStore.getState().requestRunHook({
        projectPath,
        hookType: 'done',
        hook: doneHook,
        task,
        sandbox: placementProvider(sandbox) ?? 'none',
      });
      if (result) {
        effectiveCommand = result.command;
        foreground = result.foreground;
        sandbox = result.sandbox;
      }
    }
  }

  // 2. Spawn the done-hook terminal if there's a command and a worktree to run it in.
  //    The shell-integration precmd hook emits OSC 133;D;<exit_code> after the
  //    command runs; the renderer flips the status to success/error and (for
  //    autoCloseOnSuccess: true) schedules a tidy-up on success. The PTY itself
  //    drops into an interactive shell at the worktree, so failures leave a
  //    usable debugging surface instead of a dead terminal.
  const hookTerminal = generateId('pty');
  if (effectiveCommand && task.worktreePath) {
    try {
      await addProjectTerminal(
        projectPath,
        { name: 'Done', command: effectiveCommand, source: 'custom', priority: 0 },
        {
          existingWorktree: { path: task.worktreePath, branch: task.branch || '', createdAt: task.createdAt },
          taskId: taskNumber,
          ptyId: hookTerminal,
          skipAutoHook: true,
          sandbox,
          // "Run & Open" (foreground) brings the hook terminal up so the user
          // can watch it; the background run stays out of the way and tidies up
          // on success.
          background: !foreground,
          autoCloseOnSuccess: !foreground,
        },
      );
    } catch (err) {
      // Persist status anyway — the user moved the task to done and the
      // intent should survive a hook-spawn failure. Surface the failure
      // explicitly so they can re-run the hook manually if it matters.
      const message = err instanceof Error ? err.message : String(err);
      completionLog.error('done-hook spawn failed', { taskNumber, error: message });
      useProjectStore.getState().addToast(`Done hook failed to start: ${message}`, 'error');
    }
  }

  // 3. Persist status (and order, for the kanban-drag entry point), on which
  //    ouid ends what else runs on the task. The CLI path sets `skipStatusWrite`
  //    because ouid already wrote it, and left its sessions for the hook to start beside.
  const keep = [hookTerminal];
  if (targetIndex != null) {
    await moveTask(projectPath, taskNumber, 'done', targetIndex, keep);
  } else {
    if (skipStatusWrite) await window.api.sessions.endTask(projectPath, taskNumber, keep);
    else await window.api.task.setStatus(projectPath, taskNumber, 'done', keep);
    await loadTasks(projectPath);
  }
}
