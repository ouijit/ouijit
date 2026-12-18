/**
 * Terminal lifecycle actions — spawn, close, reconnect.
 * These are imperative functions that create OuijitTerminal instances
 * and register them in both the instance registry and the Zustand store.
 */

import type {
  PtySpawnOptions,
  RunConfig,
  WorktreeInfo,
  ActiveSession,
  RunnerScript,
  SnapshotTerminalUi,
  TaskWithWorkspace,
  SandboxPlacement,
  SandboxSpec,
} from '../../types';
import { SHELL_LABEL, placementProvider } from '../../types';
import { useTerminalStore, type TerminalDisplayState, type TerminalStatus } from '../../stores/terminalStore';
import { useProjectStore } from '../../stores/projectStore';
import { loadCardChats, useChatStore } from '../../stores/chatStore';
import { isHomeChat } from '../../stores/homeChatStore';
import { useCanvasStore, persistCanvas } from '../../stores/canvasStore';
import { useAppStore } from '../../stores/appStore';
import { OuijitTerminal, resolveTerminalLabel } from './terminalReact';
import { terminalInstances, restoreTerminalOnce } from './terminalRegistry';
import type { RegisteredTerminal } from './terminalTypes';
import type { TerminalPanel } from './panelTypes';
import { generateId } from '../../utils/ids';
import { parseOsc133ExitCodes } from './osc133';
import { buildEditorCommand } from './editorCommand';
import { readSnapshot, snapshotRecency } from './sessionSnapshot';
import { descriptionToHookPrompt } from '../../utils/descriptionAttachments';
import { taskHookVars } from '../../utils/hookEnvVars';
import { detectPullRequestForTask } from '../../services/githubTaskActions';
import { hookSandbox } from '../../services/hookRun';
import { projectDefaultSandbox } from '../../stores/projectDataStore';
import log from 'electron-log/renderer';

const actionsLog = log.scope('terminalActions');

// ── Types ────────────────────────────────────────────────────────────

export interface AddProjectTerminalOptions {
  /** The id its session takes, chosen by the caller; one is minted otherwise. Must not be live. */
  ptyId?: string;
  existingWorktree?: WorktreeInfo & { prompt?: string };
  /**
   * Overrides a restored terminal's sandbox, or where the continue hook runs.
   * Absent, a terminal that runs no hook opens on the host.
   */
  sandbox?: SandboxPlacement;
  taskId?: number;
  skipAutoHook?: boolean;
  background?: boolean;
  /** Overrides the auto-derived card label (e.g. a user-renamed terminal being
   *  restored from a session snapshot). */
  label?: string;
  /** Apply persisted UI state (plan, browser, runner panel) after spawn — for session restore. */
  initialUiState?: SnapshotTerminalUi;
  /** If set, the new terminal takes this loading slot's place in the stack
   *  instead of entering it anew, so the loading card becomes the terminal. */
  replaceLoadingId?: string;
  /** Close this terminal automatically after a short grace period when its
   *  underlying command exits with code 0 (signalled by OSC 133;D from the
   *  shell-integration precmd hook). On non-zero exit it stays open so the
   *  failure is debuggable in the interactive shell that survives the command. */
  autoCloseOnSuccess?: boolean;
}

// ── Apply persisted UI state from a session snapshot ────────────────

/**
 * Re-apply per-terminal UI state captured in a session snapshot. Shared by
 * the cross-launch restore path (fresh shells) and the renderer-reload
 * reconnect path (live PTYs), so the two stay in lockstep.
 */
export async function applyInitialUiState(term: OuijitTerminal, ui: SnapshotTerminalUi): Promise<void> {
  // Runner panels are restored idle (never auto-respawned): a benign `npm run
  // dev` is fine to re-run, but a destructive `Reset DB` should not fire on
  // Resume. The script is preloaded so one click re-launches it.
  const panels: TerminalPanel[] = [];
  let activeId: string | null = null;

  if (ui.panels) {
    // New shape: a list of panels.
    for (const sp of ui.panels) {
      const id = generateId('panel');
      switch (sp.kind) {
        case 'runner':
          panels.push({
            id,
            kind: 'runner',
            scriptName: sp.scriptName ?? null,
            scriptCommand: sp.scriptCommand ?? null,
            command: sp.scriptCommand ?? null,
            // Legacy snapshots (pre-source) default to 'script'; harmless since
            // a restored runner is idle until the user re-runs it.
            source: sp.source ?? 'script',
            restartIfRunning: sp.restartIfRunning ?? false,
            ...(placementProvider(sp.sandboxProvider) && { sandbox: sp.sandboxProvider }),
            ...(sp.env && { env: sp.env }),
            ...(sp.private && { private: true }),
            ...(sp.shell && { shell: true }),
            status: 'idle',
          });
          break;
        case 'browser':
          if (sp.url) panels.push({ id, kind: 'browser', url: sp.url });
          break;
        case 'plan':
          if (sp.planPath) panels.push({ id, kind: 'plan', planPath: sp.planPath });
          break;
      }
    }
    const ai = ui.activePanelIndex;
    activeId = ai != null && ai >= 0 && ai < panels.length ? panels[ai].id : null;
    if (ui.panelFullWidth != null) term.panelFullWidth = ui.panelFullWidth;
    if (ui.panelSplitRatio != null) term.panelSplitRatio = ui.panelSplitRatio;
  } else {
    // Legacy singleton shape — at most one panel was open (mutually exclusive).
    if (ui.planPath) {
      const id = generateId('panel');
      panels.push({ id, kind: 'plan', planPath: ui.planPath });
      if (ui.planPanelOpen ?? true) activeId = id;
    }
    if (ui.browser?.url) {
      const id = generateId('panel');
      panels.push({ id, kind: 'browser', url: ui.browser.url });
      if (ui.browser.panelOpen) activeId = id;
    }
    if (ui.runner) {
      const id = generateId('panel');
      panels.push({
        id,
        kind: 'runner',
        scriptName: ui.runner.scriptName ?? null,
        scriptCommand: ui.runner.scriptCommand,
        command: ui.runner.scriptCommand,
        source: 'script',
        restartIfRunning: false,
        status: 'idle',
      });
    }
    term.panelFullWidth = ui.browser?.fullWidth ?? ui.runner?.fullWidth ?? true;
    if (ui.browser?.splitRatio != null) term.panelSplitRatio = ui.browser.splitRatio;
  }

  term.setTags(ui.tags ?? []);

  term.panels = panels;
  // Diff and an active panel are mutually exclusive — the diff wins on restore.
  term.activePanelId = ui.diffPanelOpen ? null : activeId;
  term.syncPanels();

  if (ui.diffPanelOpen) {
    term.diffPanelOpen = true;
    term.pushDisplayState({ diffPanelOpen: true });
  }
}

// ── Add a terminal to the system ─────────────────────────────────────

export function registerTerminal(
  term: OuijitTerminal,
  projectPath: string,
  initial: Partial<TerminalDisplayState>,
  background?: boolean,
  replaceLoadingId?: string,
): void {
  const ptyId = term.ptyId;

  terminalInstances.set(ptyId, term);

  term.setProjectNameGetter(
    () => useAppStore.getState().projects.find((p) => p.path === term.projectPath)?.name ?? 'Ouijit',
  );

  if (replaceLoadingId) {
    useTerminalStore.getState().rekeyTerminal(replaceLoadingId, ptyId);
    useTerminalStore.getState().updateDisplay(ptyId, { ...initial, isLoading: false });
  } else {
    useTerminalStore.getState().addTerminal(projectPath, ptyId, initial, { background });
  }

  useCanvasStore.getState().ensureProject(projectPath);
  useCanvasStore.getState().addNode(projectPath, ptyId);
  persistCanvas(projectPath);

  if (!background) requestAnimationFrame(() => term.focus());
}

// ── Worktree hook environment ────────────────────────────────────────

/** The env vars handed to a worktree-backed terminal's hook. */
export function buildWorktreeStartEnv(params: {
  hookType: string;
  projectPath: string;
  worktreeInfo: WorktreeInfo;
  label: string;
  task: TaskWithWorkspace | null;
}): Record<string, string> {
  const { hookType, projectPath, worktreeInfo, label, task } = params;
  return {
    OUIJIT_HOOK_TYPE: hookType,
    ...taskHookVars({ projectPath, worktree: worktreeInfo, name: label, task }),
  };
}

// ── Spawn a new project terminal ─────────────────────────────────────

export async function addProjectTerminal(
  projectPath: string,
  runConfig?: RunConfig,
  options?: AddProjectTerminalOptions,
): Promise<boolean> {
  let terminalCwd = projectPath;
  const worktreeInfo: (WorktreeInfo & { prompt?: string }) | undefined = options?.existingWorktree;

  if (worktreeInfo) {
    terminalCwd = worktreeInfo.path;
  }

  // Look up the current task. Name, merge target AND prompt all come from this
  // live fetch — the worktree snapshot's prompt is a stale copy from worktree
  // creation time and would not reflect a description edited afterwards.
  let task: TaskWithWorkspace | null = null;
  if (options?.taskId != null) {
    task = await window.api.task.getByNumber(projectPath, options.taskId);
  }
  const taskName = task?.name;
  const mergeTarget = task?.mergeTarget;
  const taskPrompt = task?.prompt;

  const label = options?.label ?? resolveTerminalLabel(taskName, worktreeInfo?.branch, runConfig?.name);
  const command = runConfig?.command;

  let startCommand = command;
  let startEnv: Record<string, string> | undefined;
  let requested: SandboxPlacement | undefined = options?.sandbox;

  if (worktreeInfo) {
    startEnv = buildWorktreeStartEnv({
      hookType: 'continue',
      projectPath,
      worktreeInfo,
      label,
      task,
    });

    if (!runConfig && !options?.skipAutoHook) {
      const [hooks, projectDefault] = await Promise.all([
        window.api.hooks.get(projectPath),
        projectDefaultSandbox(projectPath),
      ]);
      if (hooks.continue) startCommand = hooks.continue.command;
      requested = hookSandbox(requested, hooks.continue, projectDefault);
    }
  }

  // An unavailable backend is passed through regardless: the spawn refuses it
  // with a reason, where falling back would run the command unsandboxed.
  const sandboxProvider = placementProvider(requested);
  const useSandbox = sandboxProvider != null;
  const sandbox = useSandbox ? requested : undefined;

  const term = new OuijitTerminal({
    projectPath,
    command: startCommand,
    label,
    sandbox,
    taskId: options?.taskId ?? null,
    taskPrompt,
    worktreePath: worktreeInfo?.path,
    worktreeBranch: worktreeInfo?.branch,
    mergeTarget,
    closeOnSuccess: options?.autoCloseOnSuccess ? closeProjectTerminal : undefined,
  });

  // The viewport element is not in the DOM yet; XTermContainer attaches it.
  term.openTerminal();

  // For sandbox: register early (before spawn) so the card shows. Skip if
  // we're replacing an existing loading slot — that slot is already the
  // visible card.
  const addedEarly = useSandbox && !options?.replaceLoadingId;
  if (addedEarly) {
    registerTerminal(
      term,
      projectPath,
      {
        label,
        sandboxProvider,
        taskId: options?.taskId ?? null,
        worktreeBranch: worktreeInfo?.branch ?? null,
      },
      options?.background,
    );
  }

  const spawnOptions: PtySpawnOptions = {
    cwd: terminalCwd,
    projectPath,
    command: startCommand,
    cols: term.xterm.cols || 80,
    rows: term.xterm.rows || 24,
    label,
    taskId: options?.taskId,
    worktreePath: worktreeInfo?.path,
    env: startEnv,
    sandbox,
    ...(options?.ptyId && { ptyId: options.ptyId }),
  };

  try {
    const ptyId = await term.spawnPty(spawnOptions);

    if (!ptyId) {
      if (addedEarly) {
        setTimeout(() => {
          term.dispose();
          useTerminalStore.getState().removeTerminal(term.ptyId);
        }, 10_000);
      } else {
        setTimeout(() => term.dispose(), 10_000);
      }
      return false;
    }

    // If not added early, register now (replacing the loading slot if given).
    if (!addedEarly) {
      registerTerminal(
        term,
        projectPath,
        {
          label,
          sandboxProvider,
          taskId: options?.taskId ?? null,
          worktreeBranch: worktreeInfo?.branch ?? null,
        },
        options?.background,
        options?.replaceLoadingId,
      );
    }

    if (options?.taskId != null) {
      void detectPullRequestForTask(projectPath, options.taskId);
    }

    if (options?.initialUiState) {
      await applyInitialUiState(term, options.initialUiState);
    }

    return true;
  } catch (error) {
    actionsLog.error('terminal spawn failed', { error: error instanceof Error ? error.message : String(error) });
    if (addedEarly) {
      useTerminalStore.getState().removeTerminal(term.ptyId);
    }
    term.dispose();
    return false;
  }
}

// ── Restore a session's terminals ────────────────────────────────────

export interface RestoredTerminal {
  ptyId: string;
  projectPath: string;
  task: TaskWithWorkspace | null;
  taskId: number | null;
  worktree?: WorktreeInfo;
  sandbox?: SandboxPlacement;
  label?: string;
  ui?: SnapshotTerminalUi;
}

/**
 * Put every restored terminal's card up at once, in front of the order in the
 * order given, before any of their shells exist. Each is then started by
 * `startRestoredTerminal`, as a plain shell: a start or continue hook would
 * begin a new agent session.
 */
export function openRestoredTerminals(specs: RestoredTerminal[]): (OuijitTerminal | null)[] {
  const opened = specs.map((spec) => {
    try {
      return openRestoredTerminal(spec);
    } catch (error) {
      actionsLog.warn('failed to restore terminal', {
        projectPath: spec.projectPath,
        taskId: spec.taskId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  });
  const terms = opened.filter((term) => term !== null);

  useTerminalStore.getState().addTerminals(
    terms.map((term) => ({
      projectPath: term.projectPath,
      ptyId: term.ptyId,
      initial: {
        label: term.label,
        sandboxProvider: placementProvider(term.sandbox),
        taskId: term.taskId,
        worktreeBranch: term.worktreeBranch ?? null,
        tags: term.tags,
        panels: term.panels.map((p) => ({ ...p })),
        activePanelId: term.activePanelId,
        panelFullWidth: term.panelFullWidth,
        diffPanelOpen: term.diffPanelOpen,
      },
    })),
  );

  const byProject = new Map<string, string[]>();
  for (const term of terms) {
    const ids = byProject.get(term.projectPath);
    if (ids) ids.push(term.ptyId);
    else byProject.set(term.projectPath, [term.ptyId]);
  }
  for (const [projectPath, ptyIds] of byProject) {
    useCanvasStore.getState().addNodes(projectPath, ptyIds);
    persistCanvas(projectPath);
  }
  return opened;
}

function openRestoredTerminal(spec: RestoredTerminal): OuijitTerminal {
  const term = new OuijitTerminal({
    ptyId: spec.ptyId,
    projectPath: spec.projectPath,
    label: spec.label ?? resolveTerminalLabel(spec.task?.name, spec.worktree?.branch, undefined),
    sandbox: placementProvider(spec.sandbox) ? spec.sandbox : undefined,
    taskId: spec.taskId,
    taskPrompt: spec.task?.prompt,
    worktreePath: spec.worktree?.path,
    worktreeBranch: spec.worktree?.branch,
    mergeTarget: spec.task?.mergeTarget,
  });
  term.openTerminal();
  if (spec.ui) void applyInitialUiState(term, spec.ui);
  terminalInstances.set(spec.ptyId, term);
  term.setProjectNameGetter(
    () => useAppStore.getState().projects.find((p) => p.path === term.projectPath)?.name ?? 'Ouijit',
  );
  return term;
}

/** Start the shell behind a card `openRestoredTerminals` put up; a card whose shell will not start closes. */
export async function startRestoredTerminal(term: OuijitTerminal, spec: RestoredTerminal): Promise<boolean> {
  const closed = () => terminalInstances.get(term.ptyId) !== term;
  if (closed()) return false;
  const worktree = spec.worktree;
  const ptyId = await term
    .spawnPty({
      cwd: worktree?.path ?? term.projectPath,
      projectPath: term.projectPath,
      cols: term.xterm.cols || 80,
      rows: term.xterm.rows || 24,
      label: term.label,
      taskId: term.taskId ?? undefined,
      worktreePath: worktree?.path,
      env: worktree
        ? buildWorktreeStartEnv({
            hookType: 'continue',
            projectPath: term.projectPath,
            worktreeInfo: worktree,
            label: term.label,
            task: spec.task,
          })
        : undefined,
      sandbox: term.sandbox,
      ptyId: term.ptyId,
    })
    .catch((error: unknown) => {
      actionsLog.error('terminal spawn failed', { error: error instanceof Error ? error.message : String(error) });
      return null;
    });
  // A card closed while its shell was starting killed a PTY that did not exist yet.
  if (ptyId && closed()) window.api.pty.kill(ptyId);
  if (ptyId) return true;
  setTimeout(() => closeProjectTerminal(term.ptyId), 10_000);
  return false;
}

// ── Rename a terminal ────────────────────────────────────────────────

/**
 * Apply a user rename. Writes through to (1) the display state the card reads
 * from, (2) the OuijitTerminal instance — which `gatherSnapshot` persists, so
 * the rename survives a cross-launch restore — and (3) the main-process PTY
 * record, so a renderer-reload reconnect comes back with the renamed label
 * rather than the original. Empty/whitespace names are ignored.
 */
export function renameTerminal(ptyId: string, label: string): void {
  const trimmed = label.trim();
  if (!trimmed) return;
  const instance = terminalInstances.get(ptyId);
  if (instance) instance.label = trimmed;
  useTerminalStore.getState().updateDisplay(ptyId, { label: trimmed });
  window.api.pty.setLabel(ptyId, trimmed);
}

// ── Close a terminal ─────────────────────────────────────────────────

export function closeProjectTerminal(ptyId: string): void {
  const instance = terminalInstances.get(ptyId);
  const projectPath = instance?.projectPath;
  if (instance) {
    instance.dispose();
    if (instance.surface === 'chat' && projectPath) void loadCardChats(projectPath);
  }
  useTerminalStore.getState().removeTerminal(ptyId);

  if (projectPath) {
    useCanvasStore.getState().removeNode(projectPath, ptyId);
    persistCanvas(projectPath);
  }
}

// ── Reconnect to an orphaned PTY ─────────────────────────────────────

export async function reconnectTerminal(
  session: ActiveSession,
  opts: { worktreeBranch?: string; mergeTarget?: string; initialStatus?: TerminalStatus; label?: string } = {},
): Promise<OuijitTerminal | null> {
  const label = opts.label ?? session.label;
  const term = new OuijitTerminal({
    ptyId: session.ptyId,
    projectPath: session.projectPath,
    command: session.command,
    label,
    sandbox: session.sandbox,
    taskId: session.taskId ?? null,
    worktreePath: session.worktreePath,
    worktreeBranch: opts.worktreeBranch,
    mergeTarget: opts.mergeTarget,
    initialStatus: opts.initialStatus,
  });

  term.openTerminal();

  const result = await window.api.pty.reconnect(session.ptyId);
  if (!result.success) {
    term.dispose();
    return null;
  }

  term.replayBuffer(result.bufferedOutput, result.lastCols, result.isAltScreen);

  // Suppress PTY resizes while layout settles to avoid SIGWINCH → zsh % artifacts
  term.suppressResizeDuring(500);

  term.bind(session.ptyId);

  // Register in store as a background terminal — focus is restored explicitly
  // by reconnectOrphanedSessions once every PTY for the project is back, so the
  // last-reconnected one doesn't steal it.
  registerTerminal(
    term,
    session.projectPath,
    {
      label,
      sandboxProvider: session.sandbox?.provider,
      taskId: session.taskId ?? null,
      worktreeBranch: opts.worktreeBranch ?? null,
      status: opts.initialStatus ?? 'ready',
    },
    /* background */ true,
  );

  return term;
}

// ── Run hook or ad-hoc script as runner terminal ────────────────────

/**
 * Drive the parent terminal's runnerStatus from OSC 133;D sequences emitted by
 * the runner's shell-integration precmd hook. The PTY's onExit fires only when
 * the *shell* exits (i.e. when the user types `exit`), which is essentially
 * never for a long-running runner — OSC 133 is the per-command signal that
 * actually reflects whether the script succeeded or failed.
 */
export function updateRunnerStatusFromOsc133(data: string, parent: RegisteredTerminal, panelId: string): void {
  // Only the most recent exit code in this batch matters — earlier codes are
  // already visually obsolete by the time the renderer sees them.
  const codes = parseOsc133ExitCodes(data);
  if (codes.length === 0) return;
  const panel = parent.panels.find((p) => p.id === panelId);
  if (panel?.kind === 'runner' && !panel.shell) runnerEnded(parent, panelId, codes[codes.length - 1]);
}

export const RUNNER_SUCCESS_MS = 2000;
const closing = new Map<string, ReturnType<typeof setTimeout>>();

function runnerEnded(instance: RegisteredTerminal, panelId: string, exitCode: number): void {
  const panel = instance.panels.find((p) => p.id === panelId);
  if (panel?.kind !== 'runner') return;
  const status = exitCode === 0 ? 'success' : 'error';
  if (panel.status === status && panel.exitCode === exitCode) return;
  instance.updatePanel(panelId, { status, exitCode });
  if (status === 'error') return noteHookFailure(instance, panelId, exitCode);
  if (panel.shell) return;
  clearTimeout(closing.get(panelId));
  closing.set(
    panelId,
    setTimeout(() => {
      closing.delete(panelId);
      const now = instance.panels.find((p) => p.id === panelId);
      if (now?.kind === 'runner' && now.status === 'success') instance.closePanel(panelId);
    }, RUNNER_SUCCESS_MS),
  );
}

/**
 * Resolve what a runner should execute into a concrete command, scoped to the
 * project. An explicit `script` is itself the answer; otherwise the project's
 * run hook is looked up. Returns null when there is nothing to run.
 *
 * Resolved before the panel is created, so hooks and scripts take one path and
 * a missing command cannot open a panel that closes itself immediately.
 */
async function resolveRunnable(
  projectPath: string,
  script?: RunnerScript,
): Promise<{ runnable: RunnerScript; source: 'hook' | 'script' } | null> {
  if (script) return { runnable: script, source: 'script' };
  const hooks = await window.api.hooks.get(projectPath);
  if (!hooks.run) return null;
  return {
    runnable: {
      name: hooks.run.name,
      command: hooks.run.command,
      restartIfRunning: hooks.run.restartIfRunning ?? false,
    },
    source: 'hook',
  };
}

/** One of Chat's conversations runs what its panels start in its own sandbox, if it has one. */
async function homeChatSandbox(ptyId: string): Promise<SandboxSpec | undefined> {
  if (!isHomeChat(ptyId)) return undefined;
  const info = useChatStore.getState().sessions[ptyId]?.info ?? (await window.api.chat.snapshot(ptyId))?.info;
  return info?.sandbox ?? undefined;
}

/**
 * Where a runner on this card runs. Beside a sandboxed Chat, Chat's sandbox,
 * unless the user approved an ask for somewhere else: the host ('none'), or a
 * resolved sandbox of its own.
 */
async function cardPlacement(ptyId: string, sandbox?: SandboxPlacement): Promise<SandboxPlacement | undefined> {
  if (sandbox === 'none' || typeof sandbox === 'object') return sandbox;
  return (await homeChatSandbox(ptyId)) ?? sandbox;
}

/** `sandbox` absent is wherever the card runs its runners. */
export async function startRunner(
  ptyId: string,
  script?: RunnerScript,
  sandbox?: SandboxPlacement,
  replacing?: string,
): Promise<string | null> {
  const instance = terminalInstances.get(ptyId);
  if (!instance) return null;
  const placement = await cardPlacement(ptyId, sandbox);

  const resolved = await resolveRunnable(instance.projectPath, script);
  if (!resolved) {
    // Nothing to run for this project — surface it instead of opening (and then
    // closing) an empty panel.
    useProjectStore.getState().addToast('No run command configured for this project', 'error');
    return null;
  }

  const panelId = instance.addRunnerPanel(
    { ...resolved.runnable, source: resolved.source, sandbox: placement },
    true,
    replacing,
  );
  await spawnRunner(ptyId, panelId);
  return panelId;
}

/**
 * A shell beside the card, in its worktree: where the card runs its runners
 * unless `sandbox` says. One the user opened for a sandboxed agent's ask is
 * `askedBy` it, which may then read it unless it is private.
 */
export async function startShell(
  ptyId: string,
  sandbox?: SandboxPlacement,
  opts: { replacing?: string; private?: boolean; askedBy?: string } = {},
): Promise<string | null> {
  const instance = terminalInstances.get(ptyId);
  if (!instance) return null;
  const placement = await cardPlacement(ptyId, sandbox);
  const panelId = instance.addRunnerPanel(
    {
      name: SHELL_LABEL,
      command: '',
      sandbox: placement,
      shell: true,
      ...(opts.private && { private: true }),
      ...(opts.askedBy && { askedBy: opts.askedBy }),
    },
    true,
    opts.replacing,
  );
  await spawnRunner(ptyId, panelId);
  return panelId;
}

/** Kill a runner panel's child and re-run its command in the same panel. The
 *  command + source already live on the panel, so a restart is just a re-spawn. */
export async function restartRunner(ptyId: string, panelId: string): Promise<void> {
  const instance = terminalInstances.get(ptyId);
  if (!instance) return;
  const panel = instance.panels.find((p) => p.id === panelId);
  if (panel?.kind !== 'runner') return;
  instance.killRunnerChild(panelId);
  await spawnRunner(ptyId, panelId);
}

export async function spawnRunner(ptyId: string, panelId: string): Promise<void> {
  const instance = terminalInstances.get(ptyId);
  if (!instance) return;

  if (instance.runnerSpawning.has(panelId)) return;
  instance.runnerSpawning.add(panelId);

  try {
    await _spawnRunnerInner(instance, panelId);
  } finally {
    instance.runnerSpawning.delete(panelId);
  }
}

/** A hook that fails is Chat's to hear about, since it stops the task it was starting. */
function noteHookFailure(instance: RegisteredTerminal, panelId: string, exitCode: number | undefined): void {
  const panel = instance.panels.find((p) => p.id === panelId);
  if (!panel || panel.kind !== 'runner' || panel.source !== 'hook') return;
  const who = instance.taskId != null ? `${instance.label} (T-${instance.taskId})` : instance.label;
  const code = exitCode != null ? ` with exit code ${exitCode}` : '';
  void window.api.homeChat.wake(
    'hookFailed',
    `The ${panel.hookType ?? 'run'} hook on ${who} in ${instance.projectPath} failed${code}: ${panel.scriptCommand ?? ''}`,
    `The ${panel.hookType ?? 'run'} hook on ${instance.label} failed`,
    instance.taskId != null ? { projectPath: instance.projectPath, taskNumber: instance.taskId } : null,
  );
}

async function _spawnRunnerInner(instance: RegisteredTerminal, panelId: string): Promise<void> {
  const panel = instance.panels.find((p) => p.id === panelId);
  if (!panel || panel.kind !== 'runner' || (!panel.scriptCommand && !panel.shell)) {
    instance.updatePanel(panelId, { status: 'error' });
    return;
  }
  const commandStr = panel.scriptCommand ?? '';

  // Opt-in: this runnable wants a solo instance, so clear an existing one first.
  // Pass panelId to spare this panel — its command is already set and would else
  // match and close itself.
  if (panel.restartIfRunning) {
    killExistingCommandInstances(instance.projectPath, commandStr, instance.worktreePath, panelId);
  }

  // Reset the header to the command on (re)start; OSC titles refine it later.
  instance.updatePanel(panelId, { command: commandStr, status: 'running', exitCode: undefined });

  const runner = await spawnRunnerPty(
    instance,
    {
      name: panel.scriptName ?? commandStr,
      command: commandStr,
      hookType: panel.shell ? 'shell' : (panel.hookType ?? (panel.source === 'hook' ? 'run' : 'script')),
      sandbox: panel.sandbox,
      env: panel.env,
    },
    runnerPanelHandlers(instance, panelId),
  );
  if (!runner) {
    instance.updatePanel(panelId, { status: 'error' });
    return;
  }
  instance.setRunnerChild(panelId, runner);
  instance.updatePanel(panelId, { status: 'running' });
}

export function runnerPanelHandlers(
  instance: RegisteredTerminal,
  panelId: string,
): { onData(data: string): void; onExit(exitCode: number): void } {
  return {
    onData: (data) => {
      for (const match of data.matchAll(/\x1b\]0;([^\x07]*)\x07/g)) {
        if (match[1]) instance.updatePanel(panelId, { command: match[1] });
      }
      updateRunnerStatusFromOsc133(data, instance, panelId);
    },
    onExit: (exitCode) => runnerEnded(instance, panelId, exitCode),
  };
}

export interface RunnerSpec {
  name: string;
  command: string;
  hookType: string;
  sandbox?: SandboxPlacement;
  env?: Record<string, string>;
  askId?: string;
}

/**
 * A runner's PTY beside `instance`, in its worktree, bound to `handlers`. It
 * belongs to nothing until the caller puts it somewhere: a panel, or the
 * card's ask runs. Null when the PTY did not start.
 */
export async function spawnRunnerPty(
  instance: RegisteredTerminal,
  spec: RunnerSpec,
  handlers: { onData(data: string): void; onExit(exitCode: number): void; onDispose?: () => void },
): Promise<OuijitTerminal | null> {
  const path = instance.projectPath;
  const runner = new OuijitTerminal({
    projectPath: path,
    label: spec.name,
    isRunner: true,
    sandbox: spec.sandbox,
    onDispose: handlers.onDispose,
  });
  runner.openTerminal();

  const spawnOptions: PtySpawnOptions = {
    cwd: instance.worktreePath || path,
    projectPath: path,
    command: spec.command,
    cols: 80,
    rows: 24,
    label: spec.name,
    worktreePath: instance.worktreePath,
    isRunner: true,
    parentPtyId: instance.ptyId,
    ...(spec.askId && { askId: spec.askId }),
    sandbox: spec.sandbox,
    env: {
      ...spec.env,
      OUIJIT_HOOK_TYPE: spec.hookType,
      OUIJIT_PROJECT_PATH: path,
      ...(instance.worktreePath && { OUIJIT_WORKTREE_PATH: instance.worktreePath }),
      ...(instance.worktreeBranch && { OUIJIT_TASK_BRANCH: instance.worktreeBranch }),
      ...(instance.label && { OUIJIT_TASK_NAME: instance.label }),
      ...(instance.taskId != null && { OUIJIT_TASK_NUMBER: String(instance.taskId) }),
      ...(instance.taskPrompt && {
        OUIJIT_TASK_DESCRIPTION: descriptionToHookPrompt(instance.taskPrompt),
        // Deprecated alias for OUIJIT_TASK_DESCRIPTION.
        OUIJIT_TASK_PROMPT: descriptionToHookPrompt(instance.taskPrompt),
      }),
    },
  };

  try {
    const result = await window.api.pty.spawn(spawnOptions);
    if (!result.success || !result.ptyId) {
      actionsLog.warn('runner did not start', { parent: instance.ptyId, error: result.error });
      return null;
    }
    terminalInstances.set(result.ptyId, runner);
    runner.bind(result.ptyId, { skipSideEffects: true, onData: handlers.onData, onExit: handlers.onExit });
    return runner;
  } catch (error) {
    actionsLog.warn('runner did not start', { parent: instance.ptyId, error: String(error) });
    return null;
  }
}

// ── Open the worktree in the configured editor ──────────────────────

/**
 * Open a task's worktree in the configured editor.
 *
 * Spawns a new task terminal whose startup command is the editor, so the editor
 * runs in the card's main shell with a real TTY. That TTY is what terminal
 * editors — Helix, Vim, Neovim — need to render; a detached background spawn
 * (`stdio: 'ignore'`) never gives them one, which is why "Open in Editor" did
 * nothing for them on Linux. GUI editors (VS Code, etc.) work too: their
 * launcher returns immediately and the card drops into an interactive shell in
 * the worktree.
 */
export async function openWorktreeEditor(
  projectPath: string,
  worktree: WorktreeInfo,
  taskId: number | undefined,
  command: string,
): Promise<void> {
  await addProjectTerminal(
    projectPath,
    { name: 'Editor', command: buildEditorCommand(command, worktree.path), source: 'custom', priority: 0 },
    // A terminal editor only signals success once you quit it; a GUI editor's
    // launcher returns immediately. Either way the card tidies itself; a failed
    // launch exits non-zero and stays open.
    { existingWorktree: worktree, taskId, autoCloseOnSuccess: true },
  );
  useAppStore.getState().showProjectTerminals(projectPath);
}

// ── Kill existing command instances ──────────────────────────────────

/**
 * Close other running instances of `command` before a fresh launch. Scoped to
 * `worktreePath` — a task's runner lives in its own git worktree, so an
 * identically-named command in a *different* task (or a project-root terminal)
 * is a legitimately separate process and must not be torn down. Only same-cwd
 * duplicates (same worktree, or both worktree-less project-root terminals) are
 * killed. Exported for unit testing.
 */
export function killExistingCommandInstances(
  projectPath: string,
  command: string,
  worktreePath: string | undefined,
  exceptPanelId?: string,
): void {
  const store = useTerminalStore.getState();
  const ptyIds = store.terminalsByProject[projectPath] ?? [];

  // Close runner panels running the same command. Never close `exceptPanelId` —
  // that's the panel currently being (re)started, whose command field is already
  // set, so it would otherwise match and close itself the instant it launches.
  for (const id of ptyIds) {
    const instance = terminalInstances.get(id);
    if (!instance) continue;
    if (instance.worktreePath !== worktreePath) continue; // different task/worktree — leave it alone
    for (const p of [...instance.panels]) {
      if (p.id === exceptPanelId) continue;
      // Only close runners with a live child — an actually-running instance of
      // the command. Restored-idle runner panels (preloaded for one-click re-run)
      // carry a matching scriptCommand but no process, and must not be torn down.
      if (
        p.kind === 'runner' &&
        instance.runnerChildren.has(p.id) &&
        (p.command === command || p.scriptCommand === command)
      ) {
        instance.closePanel(p.id);
      }
    }
  }

  // Close terminals running the same command (reverse order for index safety)
  for (let i = ptyIds.length - 1; i >= 0; i--) {
    const instance = terminalInstances.get(ptyIds[i]);
    if (instance?.command === command && instance.worktreePath === worktreePath) {
      closeProjectTerminal(ptyIds[i]);
    }
  }
}

// ── Reconnect all orphaned sessions for a project ────────────────────

export async function reconnectOrphanedSessions(projectPath?: string): Promise<void> {
  let sessions: ActiveSession[];
  try {
    sessions = await window.api.pty.getActiveSessions();
  } catch {
    return;
  }

  // `projectPath` only narrows which sessions are considered; the per-terminal
  // restore below is identical either way.
  const relevant = projectPath ? sessions.filter((s) => s.projectPath === projectPath) : sessions;
  if (relevant.length === 0) return;

  // The session snapshot from the same launch (PTYs survive a renderer reload)
  // carries per-terminal UI state and the stack order. Match its rows to live
  // sessions by ptyId.
  const snapshot = await readSnapshot();
  const snapByPtyId = new Map(
    (snapshot?.terminals ?? [])
      .filter((t) => t.ptyId && (!projectPath || t.projectPath === projectPath))
      .map((t) => [t.ptyId as string, t] as const),
  );

  const mainSessions = relevant.filter((s) => !s.isRunner);
  const runnerSessions = relevant.filter((s) => s.isRunner && !s.askId);
  // What followed an ask run went with the window, so nothing would report its end.
  for (const session of relevant.filter((s) => s.askId)) {
    window.api.pty.kill(session.ptyId);
    void window.api.cliAsks.ended(session.askId!, { exitCode: null, output: '' });
  }
  const reattaching = new Set(mainSessions.map((s) => s.ptyId).filter((id) => !terminalInstances.has(id)));

  // Reconnect main terminals first, so runner parents exist before runners
  // reattach.
  for (const session of mainSessions) {
    await restoreTerminalOnce(session.ptyId, async () => {
      let worktreeBranch: string | undefined;
      let mergeTarget: string | undefined;
      if (session.taskId != null) {
        const task = await window.api.task.getByNumber(session.projectPath, session.taskId);
        worktreeBranch = task?.branch;
        mergeTarget = task?.mergeTarget;
      }

      const hookStatus = await window.api.agentHooks.getStatus(session.ptyId);
      const initialStatus: TerminalStatus = hookStatus?.status === 'thinking' ? 'thinking' : 'ready';

      const snapEntry = snapByPtyId.get(session.ptyId);
      const term = await reconnectTerminal(session, {
        worktreeBranch,
        mergeTarget,
        initialStatus,
        label: snapEntry?.label ?? undefined,
      });
      if (term && snapEntry) await applyInitialUiState(term, snapEntry.ui);
    });
  }

  const snapshotOrder = (snapshot ? snapshotRecency(snapshot) : []).flatMap((t) => (t.ptyId ? [t.ptyId] : []));
  const unsnapshotted = mainSessions.map((s) => s.ptyId).filter((id) => !snapByPtyId.has(id));
  useTerminalStore.getState().restoreOrder([...snapshotOrder, ...unsnapshotted].filter((id) => reattaching.has(id)));

  // Reconnect runners to their parent terminals
  for (const session of runnerSessions) {
    await restoreTerminalOnce(session.ptyId, () => reconnectRunnerToParent(session));
  }
}

/**
 * Reattach a runner (run hook / script) session to its parent terminal after a
 * renderer reload. The runner is NOT a standalone card — it lives as state on
 * the parent (runnerStatus, the runner panel). The parent must already be back
 * in `terminalInstances`, so callers reconnect main terminals first.
 *
 * Returns false if the parent could not be found (caller should leave the
 * session orphaned rather than promote it to a standalone card).
 */
export async function reconnectRunnerToParent(session: ActiveSession): Promise<boolean> {
  const parentTerminal = session.parentPtyId ? terminalInstances.get(session.parentPtyId) : undefined;
  if (!parentTerminal) {
    actionsLog.warn('could not find parent for runner', { ptyId: session.ptyId, parentPtyId: session.parentPtyId });
    return false;
  }

  // Attach to a runner panel that has no live child yet (preferring a command
  // match from the restored snapshot); otherwise create one in the background.
  let panelId =
    parentTerminal.panels.find(
      (p) =>
        p.kind === 'runner' &&
        !parentTerminal.runnerChildren.has(p.id) &&
        (p.scriptCommand === session.command || p.command === session.command),
    )?.id ?? parentTerminal.panels.find((p) => p.kind === 'runner' && !parentTerminal.runnerChildren.has(p.id))?.id;
  if (!panelId) {
    panelId = parentTerminal.addRunnerPanel(
      session.command
        ? {
            name: session.label,
            command: session.command,
            sandbox: session.sandbox,
          }
        : null,
      /* activate */ false,
    );
  }
  const runnerPanelId = panelId;

  const runner = new OuijitTerminal({
    projectPath: session.projectPath,
    label: session.label,
    isRunner: true,
    ptyId: session.ptyId,
    sandbox: session.sandbox,
  });
  runner.openTerminal();

  const result = await window.api.pty.reconnect(session.ptyId);
  if (!result.success) {
    runner.dispose();
    return false;
  }

  runner.replayBuffer(result.bufferedOutput, result.lastCols, result.isAltScreen);
  terminalInstances.set(session.ptyId, runner);
  runner.bind(session.ptyId, {
    skipSideEffects: true,
    onData: (data) => {
      const oscMatches = data.matchAll(/\x1b\]0;([^\x07]*)\x07/g);
      for (const match of oscMatches) {
        if (match[1]) parentTerminal.updatePanel(runnerPanelId, { command: match[1] });
      }
      updateRunnerStatusFromOsc133(data, parentTerminal, runnerPanelId);
    },
    onExit: (exitCode) => runnerEnded(parentTerminal, runnerPanelId, exitCode),
  });

  parentTerminal.setRunnerChild(runnerPanelId, runner);
  parentTerminal.updatePanel(runnerPanelId, { status: 'running' });
  return true;
}
