import { StringDecoder } from 'node:string_decoder';
import type { ActiveSession, PtyId, PtyReconnectResult, PtySpawnOptions, PtySpawnResult } from './types';
import type { SandboxSpec } from './sandbox/types';
import { getSandboxProvider } from './sandbox/registry';
import { generateId } from './utils/ids';
import { clearHookStatus } from './hookStatus';
import { getShellIntegrationDir, resolveShellIntegration } from './shellIntegration';
import { SessionCredential } from './sessionCredential';
import { SandboxLaunchError } from './sessionEnv';
import { sandboxReferenceEnv } from './sandbox/cliAccess';
import { pushRaw, typedPush } from './ipc/helpers';
import { getLogger } from './logger';
import { holdCallsFrom } from './apiAuth';
import { dropDecisionsFrom } from './decisions';
import { terminalLocale } from './locale';
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { getOuidSocketDir } from './paths';
import {
  attachHolder,
  endStartingHolders,
  exitStatus,
  holderToken,
  spawnHolder,
  type HolderLink,
  type Welcome,
} from './ouid/holderLink';
import { forgetTerminal, loadRecords, saveRecord, saveScreen, type TerminalRecord } from './ouid/terminalRecords';

const ptyLog = getLogger().scope('pty');

/**
 * Builds the command string to run in the spawned shell.
 *
 * Env vars (OUIJIT_* and any custom vars from the caller) are passed to the
 * PTY process as real environment variables, so the shell expands $VAR /
 * ${VAR} references itself when it parses the command.
 *
 * The command must NOT be pre-substituted with the raw env values. Splicing a
 * value into the command text lets the shell re-parse and re-evaluate any
 * shell metacharacters it contains (backticks, $(), quotes) — e.g. a task
 * named ``Add `.DS_Store` in .gitignore`` would have its backticks executed
 * as a command. Genuine env-var expansion inside double quotes keeps such
 * characters literal.
 *
 * `env` is accepted (and ignored) so callers can document that those values
 * reach the shell as environment variables rather than as command text.
 */
export function buildCommandString(command: string | undefined, _env?: Record<string, string> | undefined): string {
  return command || '';
}

interface ManagedPty {
  link: HolderLink;
  pid: number;
  decoder: StringDecoder;
  record: TerminalRecord;
  credential: SessionCredential;
  projectPath: string;
  command: string;
  label: string;
  taskId?: number;
  worktreePath?: string;
  /** Absent for a plain host shell. */
  sandbox?: SandboxSpec;
  isRunner: boolean;
  parentPtyId?: PtyId;
  askId?: string;
  // Array-based buffer for scroll history preservation (avoids string concatenation churn)
  outputChunks: string[];
  outputSize: number;
  // Per-tick coalescing — heavy output (find /, builds, log tails) emits many
  // small chunks; pushing each as its own message saturates the renderer with
  // serialization work and stutters the UI. We collect chunks and flush once
  // per Node event-loop tick.
  pendingForwardChunks: string[];
  forwardFlushScheduled: boolean;
  screenTimer: ReturnType<typeof setTimeout> | null;
  isAltScreen: boolean;
  lastCols: number;
  lastRows: number;
  /**
   * Whether a non-zero exit with no shell prompt counts as a launcher failure.
   * Only the integrated shells (zsh/bash/fish) emit OSC 133, so without one
   * there is no signal that the shell ever started.
   */
  watchLaunch: boolean;
  shellStarted: boolean;
  outputTail: string;
}

const activePtys = new Map<PtyId, ManagedPty>();

// Shells we've already shown the "limited support" notice for this session, so
// the toast fires once per shell rather than on every spawn.
const warnedUnsupportedShells = new Set<string>();

/** As much as the holder keeps, so a restarted ouid has the same history a running one does. */
const MAX_BUFFER_SIZE = 1024 * 1024;
const SCREEN_SAVE_DELAY = 2000;
const OSC_133_PREFIX = '\x1b]133;';
const LAUNCH_FAILURE_LOG_BYTES = 2048;

/**
 * A logout or shutdown signals every process at once, so a program can end
 * just before ouid hears it is going down. Whatever ended on its own this
 * recently is kept to start again, rather than taken as ended by the user.
 */
export const DOWN_GRACE_MS = 10_000;
const ending = new Map<
  PtyId,
  { timer: ReturnType<typeof setTimeout>; forget: () => void; managed: ManagedPty; status: number }
>();

type OutputListener = (ptyId: PtyId, data: string) => void;
const outputListeners = new Set<OutputListener>();
type ExitListener = (ptyId: PtyId, record: TerminalRecord, status: number) => void;
const exitListeners = new Set<ExitListener>();

/** Every terminal's output as it arrives, after it is kept for replay. */
export function onPtyOutput(listener: OutputListener): () => void {
  outputListeners.add(listener);
  return () => outputListeners.delete(listener);
}

/** A terminal whose program ended, or that was closed. */
export function onPtyExit(listener: ExitListener): () => void {
  exitListeners.add(listener);
  return () => exitListeners.delete(listener);
}

type LostListener = (record: TerminalRecord) => void;
const lostListeners = new Set<LostListener>();

/** A terminal whose holder went away with its program still running, as a crash or a machine going down does. */
export function onPtyLost(listener: LostListener): () => void {
  lostListeners.add(listener);
  return () => lostListeners.delete(listener);
}

function getDefaultShell(): string {
  if (process.platform === 'win32') {
    return process.env.COMSPEC || 'cmd.exe';
  }
  return process.env.SHELL || '/bin/bash';
}

/**
 * Flush any pending forwarded chunks for a PTY as a single message.
 */
function flushPendingForward(ptyId: PtyId): void {
  const managed = activePtys.get(ptyId);
  if (!managed) return;
  managed.forwardFlushScheduled = false;
  if (managed.pendingForwardChunks.length === 0) return;
  const payload =
    managed.pendingForwardChunks.length === 1 ? managed.pendingForwardChunks[0] : managed.pendingForwardChunks.join('');
  managed.pendingForwardChunks.length = 0;
  pushRaw(`pty:data:${ptyId}`, [payload]);
}

function trackAltScreen(managed: ManagedPty, data: string): void {
  const on = Math.max(data.lastIndexOf('\x1b[?1049h'), data.lastIndexOf('\x1b[?47h'));
  const off = Math.max(data.lastIndexOf('\x1b[?1049l'), data.lastIndexOf('\x1b[?47l'));
  if (on > off) managed.isAltScreen = true;
  else if (off > on) managed.isAltScreen = false;
}

function keep(managed: ManagedPty, data: string): void {
  managed.outputChunks.push(data);
  managed.outputSize += data.length;
  while (managed.outputSize - managed.outputChunks[0].length >= MAX_BUFFER_SIZE) {
    managed.outputSize -= managed.outputChunks.shift()!.length;
  }
  const over = managed.outputSize - MAX_BUFFER_SIZE;
  if (over > 0) {
    const first = managed.outputChunks[0];
    const cut = /[\udc00-\udfff]/.test(first[over] ?? '') ? over + 1 : over;
    managed.outputChunks[0] = first.slice(cut);
    managed.outputSize -= cut;
  }
  managed.screenTimer ??= setTimeout(() => {
    managed.screenTimer = null;
    if (activePtys.get(managed.record.ptyId) === managed)
      saveScreen(managed.record.ptyId, managed.outputChunks.join(''));
  }, SCREEN_SAVE_DELAY);
}

/**
 * Handle PTY output: always buffer for history, and forward to clients.
 */
function handlePtyOutput(ptyId: PtyId, data: string): void {
  const managed = activePtys.get(ptyId);
  if (!managed || !data) return;

  trackAltScreen(managed, data);
  if (managed.watchLaunch && !managed.shellStarted) {
    const window = managed.outputTail + data;
    if (window.includes(OSC_133_PREFIX)) managed.shellStarted = true;
    managed.outputTail = window.slice(-(OSC_133_PREFIX.length - 1));
  }

  keep(managed, data);
  for (const listener of outputListeners) listener(ptyId, data);

  managed.pendingForwardChunks.push(data);
  if (!managed.forwardFlushScheduled) {
    managed.forwardFlushScheduled = true;
    setImmediate(() => flushPendingForward(ptyId));
  }
}

function holderSocketFor(ptyId: PtyId): string {
  return path.join(getOuidSocketDir(), `${randomBytes(6).toString('hex')}-${ptyId.slice(-8)}.sock`);
}

export interface SpawnExtras {
  /** Run this instead of the record's command, as recovery does after a reboot. */
  command?: string;
  /** Output shown before the program's own, such as the screen it had before a reboot. */
  preface?: string;
}

/**
 * Spawn a new PTY with the user's shell, under a holder.
 */
export async function spawnPty(
  options: Omit<PtySpawnOptions, 'sandbox'>,
  sandbox?: SandboxSpec | null,
  extras: SpawnExtras = {},
): Promise<PtySpawnResult> {
  // Routed here only when no connected machine owns it.
  if (options.cwd.startsWith('ssh://'))
    return { success: false, error: `Not connected to the machine ${options.cwd} is on` };
  const wrapper = getSandboxProvider(sandbox?.provider);
  const ptyId = options.ptyId ?? generateId('pty');
  const releaseCalls = holdCallsFrom(ptyId);
  let credential: SessionCredential | undefined;
  try {
    credential = SessionCredential.issue(ptyId, sandbox);
    const shell = getDefaultShell();
    const resumeToken = randomBytes(16).toString('hex');
    const referenceEnv = await sandboxReferenceEnv(wrapper && sandbox);

    const expandedCommand = buildCommandString(extras.command ?? options.command, options.env);

    // Resolve the shell's integration provider (zsh/bash/fish, or a fail-open
    // POSIX fallback for anything else) and let it build the spawn recipe: the
    // binary to exec, its argv, and any env vars it needs (e.g. zsh's ZDOTDIR).
    const integration = resolveShellIntegration(shell);
    const program = (env: Record<string, string>) => {
      const {
        file,
        args,
        env: added,
      } = integration.launch({
        shell,
        integrationDir: getShellIntegrationDir(),
        command: expandedCommand,
        zdotdir: env['ZDOTDIR'],
      });
      return { file, args, env: { ...env, ...referenceEnv, OSC7577_TOKEN: resumeToken, ...added } };
    };

    // Fail-open shell (not zsh/bash/fish): it launches, but the wrapper-PATH fix
    // and OSC 133 status signals are absent. Tell the user once per shell so the
    // degraded behavior isn't a silent mystery, with a path to request support.
    if (!integration.isIntegrated && !warnedUnsupportedShells.has(shell)) {
      warnedUnsupportedShells.add(shell);
      ptyLog.warn('shell has no integration provider', { shell });
      typedPush('shell-unsupported', { shell });
    }

    let launched: Awaited<ReturnType<SessionCredential['launch']>>;
    try {
      launched = await credential.launch({
        target: {
          projectPath: options.projectPath || options.cwd,
          cwd: options.cwd,
          taskId: options.taskId,
          worktreePath: options.worktreePath,
        },
        env: async (base) => ({ TERM: 'xterm-256color', ...(await terminalLocale(base)), ...options.env }),
        program,
      });
    } catch (error) {
      if (error instanceof SandboxLaunchError) {
        typedPush('sandbox-launch-failed', { ptyId, provider: error.provider, error: error.message });
      }
      throw error;
    }

    const cols = options.cols || 80;
    const rows = options.rows || 24;
    const holderSocket = holderSocketFor(ptyId);
    const heldBy = holderToken();
    const { link, welcome, tail } = await spawnHolder({
      socketPath: holderSocket,
      token: heldBy,
      cols,
      rows,
      cwd: launched.cwd,
      file: launched.launch.file,
      args: launched.launch.args,
      env: launched.launch.env,
    });

    const { ptyId: _ptyId, ...recordOptions } = options;
    const record: TerminalRecord = {
      ptyId,
      options: recordOptions,
      sandbox: sandbox ?? null,
      label: options.label || expandedCommand || 'Shell',
      command: expandedCommand,
      holderSocket,
      holderToken: heldBy,
      ...credential.kept,
      resumeToken,
      cols,
      rows,
      createdAt: new Date().toISOString(),
    };
    saveRecord(record);
    const managed = manage(record, credential, link, welcome, {
      watchLaunch: wrapper != null && integration.isIntegrated,
    });
    if (extras.preface) keep(managed, extras.preface);
    // What the program printed before ouid attached, such as a launcher's banner or a fast failure.
    if (tail.length > 0) handlePtyOutput(ptyId, managed.decoder.write(tail));
    link.start();
    ptyLog.info('spawned', {
      ptyId,
      shell,
      shellIntegration: integration.id,
      spawnFile: launched.launch.file,
      cwd: options.cwd,
      pid: welcome.pid,
      label: record.label,
    });

    return { success: true, ptyId };
  } catch (error) {
    credential?.revoke();
    ptyLog.error('spawn failed', { ptyId, error: error instanceof Error ? error.message : String(error) });
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to spawn PTY',
    };
  } finally {
    releaseCalls();
  }
}

function manage(
  record: TerminalRecord,
  credential: SessionCredential,
  link: HolderLink,
  welcome: Welcome,
  launch: { watchLaunch: boolean },
): ManagedPty {
  const { ptyId, options } = record;
  const managed: ManagedPty = {
    link,
    pid: welcome.pid,
    decoder: new StringDecoder('utf8'),
    record,
    credential,
    projectPath: options.projectPath || options.cwd,
    command: record.command,
    label: record.label,
    taskId: options.taskId,
    worktreePath: options.worktreePath,
    ...(record.sandbox && { sandbox: record.sandbox }),
    isRunner: options.isRunner || false,
    parentPtyId: options.parentPtyId,
    ...(options.askId && { askId: options.askId }),
    outputChunks: [],
    outputSize: 0,
    pendingForwardChunks: [],
    forwardFlushScheduled: false,
    screenTimer: null,
    isAltScreen: false,
    lastCols: welcome.cols,
    lastRows: welcome.rows,
    watchLaunch: launch.watchLaunch,
    shellStarted: !launch.watchLaunch,
    outputTail: '',
  };
  activePtys.set(ptyId, managed);

  link.on('output', (bytes) => handlePtyOutput(ptyId, managed.decoder.write(bytes)));
  link.on('exited', (exit) => ended(managed, exit.signal ? 128 + exit.signal : exit.code, exit.code));
  link.on('close', () => {
    if (activePtys.get(ptyId) !== managed) return;
    // Its record and saved screen stay, for recovery to start it again.
    activePtys.delete(ptyId);
    if (managed.screenTimer) clearTimeout(managed.screenTimer);
    saveScreen(ptyId, managed.outputChunks.join(''));
    credential.revoke();
    ptyLog.warn('holder lost', { ptyId });
    for (const listener of lostListeners) listener(managed.record);
  });
  return managed;
}

function ended(managed: ManagedPty, status: number, exitCode: number): void {
  const { ptyId } = managed.record;
  if (activePtys.get(ptyId) !== managed) return;
  handlePtyOutput(ptyId, managed.decoder.end());
  ptyLog.info('exited', { ptyId, status });
  // Drain any output buffered in the same tick as the exit so the user
  // sees the final lines before the exit message.
  flushPendingForward(ptyId);
  pushRaw(`pty:exit:${ptyId}`, [status]);
  const provider = managed.sandbox?.provider;
  if (managed.watchLaunch && provider && exitCode !== 0 && !managed.shellStarted) {
    ptyLog.error('sandbox launcher exited before starting the shell', {
      ptyId,
      provider,
      exitCode,
      output: managed.outputChunks.join('').slice(-LAUNCH_FAILURE_LOG_BYTES),
    });
    typedPush('sandbox-launch-failed', { ptyId, provider, exitCode });
  }
  activePtys.delete(ptyId);
  if (managed.screenTimer) clearTimeout(managed.screenTimer);
  managed.link.release();
  clearHookStatus(ptyId);
  managed.credential.revoke();
  void dropDecisionsFrom(ptyId);
  const forget = () => {
    clearTimeout(ending.get(ptyId)?.timer);
    ending.delete(ptyId);
    forgetTerminal(ptyId);
    for (const listener of exitListeners) listener(ptyId, managed.record, status);
  };
  ending.set(ptyId, { timer: setTimeout(forget, DOWN_GRACE_MS).unref(), forget, managed, status });
}

/**
 * Reattach to every terminal a previous ouid left running. Returns the records
 * whose holder is gone, which recovery starts again.
 */
export async function reattachPtys(): Promise<TerminalRecord[]> {
  const lost: TerminalRecord[] = [];
  for (const record of loadRecords()) {
    if (activePtys.has(record.ptyId)) continue;
    try {
      const { link, welcome, tail } = await attachHolder(record.holderSocket, record.holderToken ?? '');
      const credential = SessionCredential.restore(record.ptyId, record, record.sandbox);
      if (credential.kept.token !== record.token) {
        Object.assign(record, credential.kept);
        // Thrown from here, it would have recovery start a second copy of a terminal still running.
        try {
          saveRecord(record);
        } catch (error) {
          ptyLog.error('could not save the record', { ptyId: record.ptyId, error: String(error) });
        }
      }
      const managed = manage(record, credential, link, welcome, { watchLaunch: false });
      const replay = managed.decoder.write(tail);
      trackAltScreen(managed, replay);
      keep(managed, replay);
      link.start();
      if (!welcome.exited) {
        // A full-screen program repaints on a size change, so its screen is whole again.
        link.resize(welcome.cols, Math.max(1, welcome.rows - 1));
        setTimeout(() => link.resize(welcome.cols, welcome.rows), 50);
      }
      ptyLog.info('reattached', { ptyId: record.ptyId, pid: welcome.pid, exited: welcome.exited });
    } catch (error) {
      ptyLog.info('holder gone', { ptyId: record.ptyId, error: String(error) });
      lost.push(record);
    }
  }
  return lost;
}

/** ouid is going away and coming back: let go of every holder, leaving its program running. */
export function detachAllPtys(): void {
  endStartingHolders();
  for (const { timer } of ending.values()) clearTimeout(timer);
  ending.clear();
  for (const managed of activePtys.values()) {
    if (managed.screenTimer) clearTimeout(managed.screenTimer);
    saveScreen(managed.record.ptyId, managed.outputChunks.join(''));
    managed.link.removeAllListeners();
    managed.link.detach();
  }
  activePtys.clear();
}

/** End every terminal at once, holders included. */
export function endAllPtys(): void {
  endStartingHolders();
  for (const { forget } of [...ending.values()]) forget();
  for (const managed of activePtys.values()) {
    managed.link.removeAllListeners();
    managed.link.signal('SIGKILL');
    managed.link.release();
    forgetTerminal(managed.record.ptyId);
    pushRaw(`pty:exit:${managed.record.ptyId}`, [exitStatus({ code: 0, signal: 9 }), { killed: true }]);
  }
  activePtys.clear();
}

/**
 * Reconnect to an existing PTY after renderer reload
 * Returns buffered output (full scroll history) for replay
 */
export function reconnectPty(ptyId: PtyId): PtyReconnectResult {
  const ended = activePtys.has(ptyId) ? undefined : ending.get(ptyId);
  const managed = activePtys.get(ptyId) ?? ended?.managed;
  if (!managed) {
    return { success: false, error: `PTY ${ptyId} not found` };
  }

  // Drop any chunks queued for forwarding — `outputChunks` already contains
  // them, and the renderer replays the full history below. Without this clear,
  // a scheduled setImmediate flush would re-send those same chunks after the
  // replay, producing duplicated output on reconnect.
  managed.pendingForwardChunks.length = 0;

  return {
    success: true,
    bufferedOutput: managed.outputChunks.join(''),
    isAltScreen: managed.isAltScreen,
    lastCols: managed.lastCols,
    lastRows: managed.lastRows,
    ...(ended && { exitCode: ended.status }),
  };
}

/**
 * Get list of active sessions (for restoration after renderer reload)
 */
export function getActiveSessions(): ActiveSession[] {
  return Array.from(activePtys.entries()).map(([ptyId, managed]) => ({
    ptyId,
    projectPath: managed.projectPath,
    command: managed.command,
    label: managed.label,
    taskId: managed.taskId,
    worktreePath: managed.worktreePath,
    isRunner: managed.isRunner,
    parentPtyId: managed.parentPtyId,
    ...(managed.askId && { askId: managed.askId }),
    sandbox: managed.sandbox,
  }));
}

export function getActiveSessionCount(): number {
  return activePtys.size;
}

/**
 * Update a PTY's display label (user renamed the terminal card). Keeps the
 * managed record in sync so `getActiveSessions` — and therefore the reconnect
 * path after a renderer reload — restores the renamed label, not the original.
 */
export function setPtyLabel(ptyId: PtyId, label: string): void {
  const managed = activePtys.get(ptyId);
  if (!managed) return;
  managed.label = label;
  managed.record.label = label;
  saveRecord(managed.record);
}

export function isPtyActive(ptyId: PtyId): boolean {
  return activePtys.has(ptyId);
}

/**
 * The terminal a pty's commands speak for: a runner's parent. A runner has no
 * row of its own, so what it asks or leaves waiting belongs to the terminal it
 * runs on.
 */
export function callerTerminal(ptyId: PtyId): PtyId {
  const managed = activePtys.get(ptyId);
  return managed?.isRunner && managed.parentPtyId ? managed.parentPtyId : ptyId;
}

/** What a sandbox needs to wrap a command run inside this PTY. */
export function getPtySpawnContext(
  ptyId: PtyId,
): { projectPath: string; taskId?: number; worktreePath?: string; sandbox?: SandboxSpec } | null {
  const managed = activePtys.get(ptyId);
  if (!managed) return null;
  const { projectPath, taskId, worktreePath, sandbox } = managed;
  return { projectPath, taskId, worktreePath, sandbox };
}

/**
 * Resolve the task context for a ptyId. Returns null when the pty isn't live
 * or isn't bound to a task.
 */
export function getPtyTaskContext(ptyId: PtyId): { projectPath: string; taskId: number } | null {
  const managed = activePtys.get(ptyId);
  if (managed && managed.taskId != null) {
    return { projectPath: managed.projectPath, taskId: managed.taskId };
  }
  return null;
}

/** The terminal's first process, which every program it resumes descends from. */
export function getPtyPid(ptyId: PtyId): number | null {
  return activePtys.get(ptyId)?.pid ?? null;
}

/** The secret a terminal's program signs its resume reports with. */
export function getPtyResumeToken(ptyId: PtyId): string | null {
  return activePtys.get(ptyId)?.record.resumeToken ?? null;
}

export function writeToPty(ptyId: PtyId, data: string): void {
  activePtys.get(ptyId)?.link.input(data);
}

export function resizePty(ptyId: PtyId, cols: number, rows: number): void {
  const managed = activePtys.get(ptyId);
  if (!managed) return;
  managed.link.resize(cols, rows);
  managed.lastCols = cols;
  managed.lastRows = rows;
  managed.record.cols = cols;
  managed.record.rows = rows;
}

/**
 * End a terminal: its whole process group, so what the shell started (dev
 * servers, watchers) goes with it, and after a grace period by force. The
 * holder sees to that, since this ouid may be gone before the period is over.
 */
export function killPty(ptyId: PtyId): void {
  const managed = activePtys.get(ptyId);
  if (!managed) return;
  ptyLog.info('killing', { ptyId, pid: managed.pid });
  const { link } = managed;
  link.removeAllListeners();
  link.release();
  activePtys.delete(ptyId);
  if (managed.screenTimer) clearTimeout(managed.screenTimer);
  forgetTerminal(ptyId);
  clearHookStatus(ptyId);
  managed.credential.revoke();
  void dropDecisionsFrom(ptyId);
  const status = exitStatus({ code: 0, signal: 1 });
  flushPendingForward(ptyId);
  pushRaw(`pty:exit:${ptyId}`, [status, { killed: true }]);
  for (const listener of exitListeners) listener(ptyId, managed.record, status);
}
