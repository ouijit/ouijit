/**
 * What ouid brings back when it starts: terminals whose holders still run are
 * reattached; ones whose holders are gone (a reboot, a crash) start again in
 * their own sandbox; and the chats that were running resume their
 * conversations.
 */

import * as fs from 'node:fs';
import { chatHost } from '../chat/host';
import { settled } from '../chat/hostedSession';
import { storedNodes, storedRow } from '../chat/sessionStore';
import { isChatAgentId } from '../chat/model';
import { describeSession, eventNote, sessionSubject, wakeFollower } from '../chat/wake';
import { isHomeChat, resumeHomeChat } from '../chat/homeChat';
import { deleteGlobalSetting, getGlobalSetting, getHook, getTaskByNumber } from '../db';
import { generateId } from '../utils/ids';
import { isProtected } from '../protectedPaths';
import { sandboxForCommand } from '../sandbox/agentAccess';
import { resolveSandbox } from '../sandbox/resolve';
import type { SandboxPlacement, SandboxSpec } from '../sandbox/types';
import type { CardLayout, CardState } from '../types';
import { pushRaw } from '../ipc/helpers';
import { getLogger } from '../logger';
import {
  getActiveSessions,
  getPtyPid,
  getPtyResumeToken,
  isPtyActive,
  onPtyExit,
  onPtyLost,
  onPtyOutput,
  reattachPtys,
  spawnPty,
} from '../ptyManager';
import { hostEnv } from '../sessionEnv';
import { getWrapperBinDir } from '../paths';
import { taskHookVars } from '../utils/hookEnvVars';
import { liveChatsAtLastStop, trackLiveChats, type LiveChat } from './drain';
import { setCardState } from './cards';
import { endProjectSessions, projectGone } from './sessions';
import {
  applyReport,
  chooseRecord,
  dropExitedOwners,
  forgetResumeState,
  loadResumeState,
  readReport,
  resolveOnPath,
  resumeEnabled,
  ResumeScanner,
  saveResumeState,
  shellQuote,
  type ResumeState,
} from './resume';
import { forgetTerminal, loadScreen, type TerminalRecord } from './terminalRecords';

const recoveryLog = getLogger().scope('ouid:recovery');

const OWNER_CHECK_MS = 5000;
/** A holder gone while ouid runs is started again after this, unless ouid is going down too. */
const LOST_DELAY_MS = 3000;

let stopping = false;

export function stopRecovering(): void {
  stopping = true;
}

/**
 * Terminals whose holders still run come back without waiting on the login
 * shell's environment; one that has to start again, and every chat, wait for it.
 */
export function recover(envLoaded: Promise<unknown>): { terminals: Promise<void>; all: Promise<void> } {
  const atLastStop = liveChatsAtLastStop();
  trackLiveChats();
  trackResumeReports();
  const stable = stableAppSessions();
  const terminals = (async () => {
    const lost = await reattachPtys();
    await endProjectSessions(projectGone);
    const { terminals: fromStable } = await stable;
    if (lost.length || fromStable.length) await envLoaded;
    await restartTerminals(lost);
    for (const { record, card } of fromStable) {
      if (await restartTerminal(record)) setCardState(record.ptyId, card);
    }
    restartLostTerminals();
  })();
  return {
    terminals,
    all: Promise.all([terminals, envLoaded, stable]).then(([, , { chats }]) => resumeChats([...atLastStop, ...chats])),
  };
}

/** Where an app from before ouid kept the terminals it had open when it quit. */
const STABLE_SNAPSHOT_KEY = 'lastSession:snapshot';

interface StableSnapshotTerminal {
  ptyId?: string;
  projectPath: string;
  taskNumber: number | null;
  worktreePath: string | null;
  sandboxProvider?: SandboxPlacement;
  surface?: 'chat';
  label: string | null;
  recencyRank?: number;
  ui?: CardLayout;
}

/**
 * The terminals and chats an app from before ouid had open when it quit, as it
 * does to update to this one: it could not keep them running, so they start
 * again, once, with their panels and tags: terminals as shells in the sandbox
 * they ran in, as that app brought them back, and chats on their
 * conversations. One in a folder macOS asks about is left for its task to
 * open, as this server has no grant for it yet.
 */
async function stableAppSessions(): Promise<{
  terminals: { record: TerminalRecord; card: CardState }[];
  chats: LiveChat[];
}> {
  const stored = await getGlobalSetting(STABLE_SNAPSHOT_KEY);
  if (!stored) return { terminals: [], chats: [] };
  deleteGlobalSetting(STABLE_SNAPSHOT_KEY);
  let open: StableSnapshotTerminal[];
  try {
    open = (JSON.parse(stored) as { terminals?: StableSnapshotTerminal[] }).terminals ?? [];
  } catch {
    return { terminals: [], chats: [] };
  }
  const now = Date.now();
  const cardOf = (t: StableSnapshotTerminal): CardState => ({ ui: t.ui, focusedAt: now - (t.recencyRank ?? 0) });
  const chats = open.flatMap((t) => {
    if (t.surface !== 'chat' || !t.ptyId) return [];
    setCardState(t.ptyId, { ...cardOf(t), chat: true });
    return [{ id: t.ptyId, midTurn: false }];
  });
  const terminals = await Promise.all(
    open
      .filter((t) => t.surface !== 'chat' && !isProtected(t.worktreePath ?? t.projectPath))
      .map(async (t) => ({
        card: cardOf(t),
        record: {
          ptyId: generateId('pty'),
          options: {
            cwd: t.worktreePath ?? t.projectPath,
            projectPath: t.projectPath,
            ...(t.taskNumber != null && { taskId: t.taskNumber }),
            ...(t.worktreePath && { worktreePath: t.worktreePath }),
            ...(t.label && { label: t.label }),
            cols: 80,
            rows: 24,
          },
          sandbox: await resolveSandbox({ projectPath: t.projectPath, placement: t.sandboxProvider ?? 'none' }),
        } as TerminalRecord,
      })),
  );
  return { terminals, chats };
}

// ── OSC 7577 reports ───────────────────────────────────────────────────

const states = new Map<string, ResumeState>();
const scanners = new Map<string, ResumeScanner>();

function stateOf(ptyId: string): ResumeState {
  let state = states.get(ptyId);
  if (!state) {
    state = loadResumeState(ptyId);
    states.set(ptyId, state);
  }
  return state;
}

function trackResumeReports(): void {
  if (!resumeEnabled()) {
    recoveryLog.warn('program resume is off: ouid state is not private to this user');
    return;
  }
  // Reports are applied one at a time per terminal, in the order they arrived.
  const queues = new Map<string, Promise<void>>();
  onPtyOutput((ptyId, data) => {
    let scanner = scanners.get(ptyId);
    if (!scanner) {
      scanner = new ResumeScanner((body) => {
        const token = getPtyResumeToken(ptyId);
        const root = getPtyPid(ptyId);
        if (!token || !root) return;
        const report = readReport(body, token);
        const next = (queues.get(ptyId) ?? Promise.resolve())
          .then(async () => {
            if (await applyReport(stateOf(ptyId), report, root)) saveResumeState(ptyId, stateOf(ptyId));
          })
          .catch((error: unknown) => recoveryLog.warn('resume report not applied', { ptyId, error: String(error) }));
        queues.set(ptyId, next);
      });
      scanners.set(ptyId, scanner);
    }
    scanner.feed(data);
  });
  onPtyExit((ptyId) => {
    // A terminal whose program ended or that was closed is not brought back.
    scanners.delete(ptyId);
    states.delete(ptyId);
    forgetResumeState(ptyId);
  });
  setInterval(() => void dropEndedPrograms(), OWNER_CHECK_MS).unref();
}

/** A program that exited while its terminal runs on was ended by the user, so is not resumed. */
async function dropEndedPrograms(): Promise<void> {
  if (stopping) return;
  for (const [ptyId, state] of states) {
    if (!isPtyActive(ptyId)) continue;
    if (await dropExitedOwners(state)) saveResumeState(ptyId, state);
  }
}

// ── Terminals whose holder is gone ──────────────────────────────────────

const DIVIDER = '\r\n\x1b[2m── Ouijit restarted this terminal ──\x1b[0m\r\n';

async function forget(record: TerminalRecord, why: string): Promise<void> {
  recoveryLog.info('not restarting a terminal', { ptyId: record.ptyId, why });
  forgetTerminal(record.ptyId);
  forgetResumeState(record.ptyId);
}

function isDir(dir: string | null | undefined): dir is string {
  try {
    return !!dir && fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Whether a terminal on this one's task already runs a command, so its continue hook would start a second agent there. */
function taskHasCommandRunning({ options }: TerminalRecord): boolean {
  return getActiveSessions().some(
    (s) =>
      !s.isRunner &&
      !!s.command &&
      s.taskId === options.taskId &&
      s.projectPath === (options.projectPath || options.cwd),
  );
}

/**
 * What a restarted terminal runs: its program's resume command, else, if it was
 * started with a command and no other terminal on its task runs one, the task's
 * continue hook, else a shell.
 */
async function restartCommand(
  record: TerminalRecord,
): Promise<{ command: string; cwd: string; env?: Record<string, string>; sandbox?: SandboxSpec | null }> {
  const { options } = record;
  const resume = chooseRecord(loadResumeState(record.ptyId));
  if (resume && resumeEnabled() && (!resume.cwdRequired || isDir(resume.cwd))) {
    // The path is the one the restarted shell will search, wrappers first, as the program was found before.
    const pathValue = `${getWrapperBinDir()}:${(await hostEnv(record.sandbox)).PATH ?? ''}`;
    const program = resolveOnPath(resume.argv[0], pathValue);
    if (program) {
      return {
        command: [program, ...resume.argv.slice(1)].map(shellQuote).join(' '),
        cwd: isDir(resume.cwd) ? resume.cwd : options.cwd,
      };
    }
  }
  if (options.taskId != null && options.worktreePath && record.command && !taskHasCommandRunning(record)) {
    const [hook, task] = await Promise.all([
      getHook(options.projectPath || options.cwd, 'continue'),
      getTaskByNumber(options.projectPath || options.cwd, options.taskId),
    ]);
    if (hook?.command && task?.branch) {
      return {
        command: hook.command,
        cwd: options.cwd,
        sandbox: record.sandbox && sandboxForCommand(record.sandbox, hook.command),
        env: taskHookVars({
          projectPath: options.projectPath || options.cwd,
          worktree: { path: options.worktreePath, branch: task.branch },
          name: task.name,
          task: { ...task, taskNumber: options.taskId } as Parameters<typeof taskHookVars>[0]['task'],
        }),
      };
    }
  }
  return { command: '', cwd: options.cwd };
}

/** One at a time, those with a program to resume first, as a task's continue hook runs only where no program is back on it. */
async function restartTerminals(records: TerminalRecord[]): Promise<void> {
  const resumable = (record: TerminalRecord) => (chooseRecord(loadResumeState(record.ptyId)) ? 0 : 1);
  for (const record of [...records].sort((a, b) => resumable(a) - resumable(b))) await restartTerminal(record);
}

/** Terminals whose holders go while ouid runs; ones that go together start again together. */
function restartLostTerminals(): void {
  let waiting: TerminalRecord[] = [];
  let restarting = Promise.resolve();
  onPtyLost((record) => {
    waiting.push(record);
    if (waiting.length > 1) return;
    setTimeout(() => {
      const lost = waiting;
      waiting = [];
      if (stopping) return;
      restarting = restarting
        .then(() => restartTerminals(lost))
        .catch((error: unknown) => recoveryLog.error('terminals not restarted', { error: String(error) }));
    }, LOST_DELAY_MS);
  });
}

/**
 * Start a terminal again where it was, in the sandbox it ran in: the record
 * carries the resolved sandbox, and spawnPty refuses to start a sandboxed
 * terminal without its backend, so nothing here can reach the host.
 */
export async function restartTerminal(record: TerminalRecord): Promise<boolean> {
  const { options } = record;
  if (options.isRunner || options.askId) return (await forget(record, 'a runner'), false);
  const projectPath = options.projectPath || options.cwd;
  if (!isDir(projectPath) || !isDir(options.cwd)) return (await forget(record, 'its folder is gone'), false);
  if (projectGone(projectPath)) return (await forget(record, 'its project is gone'), false);
  if (options.taskId != null) {
    const task = await getTaskByNumber(projectPath, options.taskId);
    if (!task || task.status === 'done') return (await forget(record, 'its task is done'), false);
  }

  const { command, cwd, env, sandbox = record.sandbox } = await restartCommand(record);
  forgetResumeState(record.ptyId);
  states.delete(record.ptyId);
  const screen = loadScreen(record.ptyId);
  const preface = screen ? `${screen}\x1b[?1049l\x1b[0m${DIVIDER}` : '';
  const result = await spawnPty(
    { ...options, cwd, ptyId: record.ptyId, ...(env && { env: { ...options.env, ...env } }) },
    sandbox,
    { command, preface },
  );
  if (!result.success) {
    recoveryLog.error('terminal not restarted', { ptyId: record.ptyId, error: result.error });
    await forget(record, 'it failed to start');
    return false;
  }
  recoveryLog.info('restarted a terminal', {
    ptyId: record.ptyId,
    how: command ? (env ? 'continue hook' : 'resume command') : 'shell',
    sandbox: record.sandbox?.provider ?? 'host',
  });
  pushRaw('pty:restarted', [record.ptyId]);
  return true;
}

// ── Chats ─────────────────────────────────────────────────────────────

/**
 * Each chat that was running starts again on its conversation. A turn that was
 * cut off is marked interrupted, and whoever follows the chat is told; the
 * turn is not carried on.
 */
async function resumeChats(chats: LiveChat[]): Promise<void> {
  for (const { id, midTurn } of chats) {
    const row = storedRow(id);
    if (!row || row.trashed_at || !isChatAgentId(row.agent) || chatHost.isLive(id)) continue;
    if (!isHomeChat(id) && projectGone(row.project_path)) continue;
    if (row.task_id != null) {
      const task = await getTaskByNumber(row.project_path, row.task_id);
      if (!task || task.status === 'done') continue;
    }
    // A step its agent never closed outlives the turn it was in, so the open steps are only for a list an older ouid wrote.
    const cutOff = midTurn ?? settled(storedNodes(id)).length > 0;
    try {
      if (isHomeChat(id)) await resumeHomeChat(id);
      else
        await chatHost.start({
          id,
          agent: row.agent,
          projectPath: row.project_path,
          cwd: row.cwd,
          taskId: row.task_id,
          worktreePath: row.worktree_path ?? undefined,
          eager: true,
        });
    } catch (error) {
      recoveryLog.warn('chat not resumed', { id, error: String(error) });
      continue;
    }
    recoveryLog.info('resumed a chat', { id, cutOff });
    if (!cutOff) continue;
    const info = chatHost.snapshot(id)?.info;
    if (!info) continue;
    const who = await describeSession(info);
    await wakeFollower(
      null,
      `${who} was cut off mid-turn when Ouijit restarted. Its conversation is back, but the turn was not carried on; message it to continue.`,
      eventNote(info.label ?? 'A chat', 'was interrupted by a restart'),
      sessionSubject(id),
    );
  }
}
