/**
 * Terminal lifecycle actions — spawn, close, reconnect.
 * These are imperative functions that create OuijitTerminal instances
 * and register them in both the instance registry and the Zustand store.
 */

import type {
  PtySpawnOptions,
  PtyReconnectResult,
  RunConfig,
  WorktreeInfo,
  ActiveSession,
  RunnerScript,
  CardLayout,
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
import { terminalInstances, restoreTerminalOnce, restoreTerminalsOnce } from './terminalRegistry';
import type { PtyExit, RegisteredTerminal } from './terminalTypes';
import type { TerminalPanel } from './panelTypes';
import { generateId } from '../../utils/ids';
import { parseOsc133ExitCodes } from './osc133';
import { buildEditorCommand } from './editorCommand';
import { byRecency } from './cardState';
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
   *  put back from ouid). */
  label?: string;
  /** Apply persisted UI state (plan, browser, runner panel) after spawn — for session restore. */
  initialUiState?: CardLayout;
  /** If set, the new terminal takes this loading slot's place in the stack
   *  instead of entering it anew, so the loading card becomes the terminal. */
  replaceLoadingId?: string;
  /** Close this terminal automatically after a short grace period when its
   *  underlying command exits with code 0 (signalled by OSC 133;D from the
   *  shell-integration precmd hook). On non-zero exit it stays open so the
   *  failure is debuggable in the interactive shell that survives the command. */
  autoCloseOnSuccess?: boolean;
}

// ── Put back a card's layout ────────────────────────────────────────

export async function applyInitialUiState(term: OuijitTerminal, ui: CardLayout): Promise<void> {
  // Runner panels are restored idle (never auto-respawned): a benign `npm run
  // dev` is fine to re-run, but a destructive `Reset DB` should not fire on
  // reattach. The script is preloaded so one click re-launches it.
  const panels: TerminalPanel[] = [];
  let activeId: string | null = null;

  for (const sp of ui.panels ?? []) {
    const id = generateId('panel');
    switch (sp.kind) {
      case 'runner':
        panels.push({
          id,
          kind: 'runner',
          scriptName: sp.scriptName ?? null,
          scriptCommand: sp.scriptCommand ?? null,
          command: sp.scriptCommand ?? null,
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
      case 'overview':
        panels.push({ id, kind: 'overview' });
        break;
    }
  }
  const ai = ui.activePanelIndex;
  activeId = ai != null && ai >= 0 && ai < panels.length ? panels[ai].id : null;
  if (ui.panelFullWidth != null) term.panelFullWidth = ui.panelFullWidth;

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

/** Terminals already bound, in one store update, in the order given. */
export function registerTerminals(terms: OuijitTerminal[], background?: boolean): void {
  for (const term of terms) {
    terminalInstances.set(term.ptyId, term);
    term.setProjectNameGetter(
      () => useAppStore.getState().projects.find((p) => p.path === term.projectPath)?.name ?? 'Ouijit',
    );
  }
  useTerminalStore.getState().addTerminals(
    terms.map((term) => ({ projectPath: term.projectPath, ptyId: term.ptyId, initial: term.displayState() })),
    { background },
  );
  const byProject = new Map<string, string[]>();
  for (const term of terms) byProject.set(term.projectPath, [...(byProject.get(term.projectPath) ?? []), term.ptyId]);
  for (const [projectPath, ptyIds] of byProject) {
    useCanvasStore.getState().addNodes(projectPath, ptyIds);
    persistCanvas(projectPath);
  }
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
    ptyId: options?.ptyId,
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

// ── Rename a terminal ────────────────────────────────────────────────

/**
 * Apply a user rename to the card, the terminal instance, and ouid's record of
 * the terminal, which is where a reattach reads the label from. Empty or
 * whitespace names are ignored.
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

export function closeProjectTerminals(projectPath: string): void {
  for (const ptyId of useTerminalStore.getState().terminalsByProject[projectPath] ?? []) closeProjectTerminal(ptyId);
}

// ── Reconnect to an orphaned PTY ─────────────────────────────────────

/** A terminal that ended before ouid answered had its exit pushed before the answer, while nothing was listening. */
function endedWith(result: PtyReconnectResult): PtyExit | undefined {
  return result.exitCode == null ? undefined : { exitCode: result.exitCode, killed: false };
}

/** The terminal for a PTY ouid still runs, bound to it but not yet registered: see `registerTerminals`. */
async function reattachTerminal(
  session: ActiveSession,
  opts: { worktreeBranch?: string; mergeTarget?: string; initialStatus?: TerminalStatus },
): Promise<OuijitTerminal | null> {
  const term = new OuijitTerminal({
    ptyId: session.ptyId,
    projectPath: session.projectPath,
    command: session.command,
    label: session.label,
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

  term.bind(session.ptyId, { endedWith: endedWith(result) });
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

function runnerEnded(instance: RegisteredTerminal, panelId: string, exitCode: number, killed = false): void {
  const panel = instance.panels.find((p) => p.id === panelId);
  if (panel?.kind !== 'runner') return;
  const status = exitCode === 0 ? 'success' : 'error';
  if (panel.status === status && panel.exitCode === exitCode) return;
  instance.updatePanel(panelId, { status, exitCode });
  if (status === 'error') return killed ? undefined : noteHookFailure(instance, panelId, exitCode);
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
  if (panel.hookType) {
    void window.api.automations.hookFailed(
      instance.projectPath,
      instance.taskId ?? null,
      panel.hookType,
      instance.label,
      exitCode,
    );
  }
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
): { onData(data: string): void; onExit(exitCode: number, killed: boolean): void } {
  return {
    onData: (data) => {
      for (const match of data.matchAll(/\x1b\]0;([^\x07]*)\x07/g)) {
        if (match[1]) instance.updatePanel(panelId, { command: match[1] });
      }
      updateRunnerStatusFromOsc133(data, instance, panelId);
    },
    onExit: (exitCode, killed) => runnerEnded(instance, panelId, exitCode, killed),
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
  handlers: { onData(data: string): void; onExit(exitCode: number, killed: boolean): void; onDispose?: () => void },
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

/** Which sessions a reconnect takes up: one project's, those whose project passes a test, or every one. */
export type ReconnectScope = string | ((projectPath: string) => boolean) | undefined;

export function inScope(scope: ReconnectScope, projectPath: string): boolean {
  if (scope === undefined) return true;
  return typeof scope === 'string' ? scope === projectPath : scope(projectPath);
}

export async function reconnectOrphanedSessions(scope?: ReconnectScope): Promise<void> {
  let sessions: ActiveSession[];
  try {
    sessions = await window.api.pty.getActiveSessions();
  } catch {
    return;
  }

  // `scope` only narrows which sessions are considered; the per-terminal
  // restore below is identical either way.
  const relevant = sessions.filter((s) => inScope(scope, s.projectPath));
  if (relevant.length === 0) return;

  const cards = await window.api.cards.states();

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
  await restoreTerminalsOnce(
    mainSessions.map((s) => s.ptyId),
    async (claimed) => {
      const ids = new Set(claimed);
      const claimedSessions = mainSessions.filter((s) => ids.has(s.ptyId));
      const tasks = await tasksOf(claimedSessions);
      const terms = await Promise.all(
        claimedSessions.map(async (session) => {
          let term: OuijitTerminal | null;
          try {
            const task = session.taskId != null ? tasks.get(session.projectPath)?.get(session.taskId) : undefined;
            const hookStatus = await window.api.agentHooks.getStatus(session.ptyId);
            term = await reattachTerminal(session, {
              worktreeBranch: task?.branch,
              mergeTarget: task?.mergeTarget,
              initialStatus: hookStatus?.status === 'thinking' ? 'thinking' : 'ready',
            });
          } catch (error) {
            actionsLog.warn('could not reconnect terminal', { ptyId: session.ptyId, error: String(error) });
            return null;
          }
          const ui = cards[session.ptyId]?.ui;
          if (term && ui) {
            await applyInitialUiState(term, ui).catch((error: unknown) =>
              actionsLog.warn('could not put back card layout', { ptyId: session.ptyId, error: String(error) }),
            );
          }
          return term;
        }),
      );
      const reattached = new Map(terms.flatMap((term) => (term ? [[term.ptyId, term] as const] : [])));
      registerTerminals(
        byRecency(cards, [...reattached.keys()]).map((id) => reattached.get(id)!),
        /* background */ true,
      );
    },
  );

  useTerminalStore.getState().restoreOrder(byRecency(cards, [...reattaching]));

  // Reconnect runners to their parent terminals
  for (const session of runnerSessions) {
    await restoreTerminalOnce(session.ptyId, () => reconnectRunnerToParent(session));
  }
}

/** The tasks of the projects these sessions are in, by project and number, read once per project. */
export async function tasksOf(
  sessions: { projectPath: string; taskId?: number | null }[],
): Promise<Map<string, Map<number, TaskWithWorkspace>>> {
  const projects = [...new Set(sessions.filter((s) => s.taskId != null).map((s) => s.projectPath))];
  return new Map(
    await Promise.all(
      projects.map(
        async (projectPath) =>
          [
            projectPath,
            new Map((await window.api.task.getAll(projectPath).catch(() => [])).map((t) => [t.taskNumber, t])),
          ] as const,
      ),
    ),
  );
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
  // match from its saved layout); otherwise create one in the background.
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
  parentTerminal.setRunnerChild(runnerPanelId, runner);
  parentTerminal.updatePanel(runnerPanelId, { status: 'running' });
  runner.bind(session.ptyId, {
    endedWith: endedWith(result),
    skipSideEffects: true,
    onData: (data) => {
      const oscMatches = data.matchAll(/\x1b\]0;([^\x07]*)\x07/g);
      for (const match of oscMatches) {
        if (match[1]) parentTerminal.updatePanel(runnerPanelId, { command: match[1] });
      }
      updateRunnerStatusFromOsc133(data, parentTerminal, runnerPanelId);
    },
    onExit: (exitCode, killed) => runnerEnded(parentTerminal, runnerPanelId, exitCode, killed),
  });
  return true;
}
