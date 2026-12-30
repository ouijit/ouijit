import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { chatHost } from '../chat/host';
import { stillWorking, type ChatSessionInfo } from '../chat/model';
import { getHookStatus } from '../hookStatus';
import { getLogger } from '../logger';
import { getTaskByNumber, isProjectRegistered, taskExists, taskNumberOfWorktree } from '../db';
import { homeChatDir } from '../chat/homeChatDir';
import { typedPush } from '../ipc/helpers';
import { getActiveSessions, getPtyPid, isPtyActive, killPty } from '../ptyManager';
import { inScope, type EndedScope } from '../endedScope';
import { forgetChatCards } from './cards';
import { connectedMachines, remotePath } from './machines';
import type { ActiveSession, MachineSessions } from '../types';

const execFileAsync = promisify(execFile);
const sessionsLog = getLogger().scope('ouid:sessions');

export const LOCAL_NAME = process.platform === 'darwin' ? 'This Mac' : 'This computer';

const CHAT_CLOSE_MS = 8000;
const TERM_GRACE_MS = 4000;

function cardChats() {
  return chatHost.list().filter((info) => info.role === 'card' && info.status !== 'exited');
}

function labelFor(projectPath: string, label: string | undefined): string {
  const project = path.basename(projectPath);
  return label ? `${project} / ${label}` : project;
}

export function localSessions(): MachineSessions {
  const result: MachineSessions = {
    host: null,
    name: LOCAL_NAME,
    agents: 0,
    working: 0,
    terminals: 0,
    waiting: [],
    sessions: [],
  };
  for (const session of getActiveSessions()) {
    const hook = getHookStatus(session.ptyId);
    const item = { label: labelFor(session.projectPath, session.label), projectPath: session.projectPath };
    const working = hook?.status === 'thinking';
    if (hook) result.agents++;
    else result.terminals++;
    if (working) result.working++;
    if (hook?.status === 'ready' && hook.thinkingCount > 0) result.waiting.push({ ...item, sessionId: session.ptyId });
    if (!session.isRunner) result.sessions.push({ ...item, sessionId: session.ptyId, working });
  }
  for (const info of cardChats()) {
    const item = { label: labelFor(info.projectPath, info.label), projectPath: info.projectPath, sessionId: info.id };
    const working = stillWorking(info);
    result.agents++;
    if (working) result.working++;
    if (info.status === 'awaiting') result.waiting.push(item);
    result.sessions.push({ ...item, working });
  }
  return result;
}

/** Whether a session in `projectPath` belongs to no project now. Chat's folder is never registered as one. */
export function projectGone(projectPath: string): boolean {
  const chat = homeChatDir();
  if (projectPath === chat || projectPath.startsWith(`${chat}/`)) return false;
  return !isProjectRegistered(projectPath);
}

/** A script's terminal has no task of its own, only the worktree of the card it runs beside. */
function scopeOf(session: ActiveSession): EndedScope {
  const { projectPath, taskId, worktreePath } = session;
  const taskNumber = taskId ?? (worktreePath ? taskNumberOfWorktree(projectPath, worktreePath) : null);
  return { projectPath, ...(taskNumber != null && { taskNumber }) };
}

function chatScope(info: ChatSessionInfo): EndedScope {
  return { projectPath: info.projectPath, ...(info.taskId != null && { taskNumber: info.taskId }) };
}

/**
 * Ends all that runs for a session, a task or a project on this machine:
 * terminals, chats, and the scripts and shells beside them, but not `keep`.
 * Every window drops the cards in `scope` on the push, whether or not anything
 * in it was still running, so what makes work go away only has to call this.
 */
export async function endSessions(scope: EndedScope, keep: string[] = []): Promise<void> {
  if ('projectPath' in scope && scope.taskNumber === undefined) {
    chatHost.forgetOpeners((path) => path === scope.projectPath);
  }
  const ending = (id: string, at: EndedScope) => !keep.includes(id) && inScope(scope, id, at);
  const ptys = getActiveSessions().filter((session) => {
    const { ptyId, parentPtyId = ptyId } = session;
    if (keep.includes(parentPtyId)) return false;
    return ending(ptyId, scopeOf(session)) || ending(parentPtyId, scopeOf(session));
  });
  const chats = chatHost
    .list()
    .filter((info) => ('sessionId' in scope || info.role === 'card') && ending(info.id, chatScope(info)));
  if (ptys.length || chats.length) {
    sessionsLog.info('ending sessions', { ...scope, terminals: ptys.length, chats: chats.length });
  }
  forgetChatCards((info) => ending(info.id, chatScope(info)));
  const stopped = stop(ptys, chats);
  typedPush('sessions:ended', { scope, kept: keep });
  await stopped;
}

/** Ends what a move to Done left running for its hook, unless the task has left Done since. */
export async function endDoneTask(projectPath: string, taskNumber: number, keep: string[] = []): Promise<void> {
  if ((await getTaskByNumber(projectPath, taskNumber))?.status !== 'done') return;
  await endSessions({ projectPath, taskNumber }, keep);
}

/** End what still runs on a task or project that went away while ouid could not end it. */
export async function endOrphanedSessions(): Promise<void> {
  chatHost.forgetOpeners(projectGone);
  const orphaned = new Map<string, EndedScope>();
  for (const scope of [...getActiveSessions().map(scopeOf), ...cardChats().map(chatScope)]) {
    if (!('projectPath' in scope)) continue;
    const { projectPath, taskNumber } = scope;
    if (projectGone(projectPath)) orphaned.set(projectPath, { projectPath });
    else if (taskNumber !== undefined && !taskExists(projectPath, taskNumber)) {
      orphaned.set(`${projectPath}\0${taskNumber}`, scope);
    }
  }
  await Promise.all([...orphaned.values()].map((scope) => endSessions(scope)));
}

async function stop(ptys: { ptyId: string }[], chats: { id: string }[]): Promise<void> {
  for (const { ptyId } of ptys) killPty(ptyId);
  await Promise.all(
    chats.map(async ({ id }) => {
      await Promise.race([chatHost.stop(id), sleep(CHAT_CLOSE_MS)]);
      if (chatHost.isLive(id)) chatHost.kill(id);
    }),
  );
}

/** Every machine's sessions: this one's, then each connected machine's, as its own ouid counts them. */
export async function allSessions(): Promise<MachineSessions[]> {
  const remote = await Promise.all(
    connectedMachines().map(async (machine): Promise<MachineSessions | null> => {
      try {
        const counted = (await machine.invoke('sessions:local', [])) as MachineSessions;
        const place = <T extends { projectPath: string }>(item: T): T => ({
          ...item,
          projectPath: remotePath(machine.host, item.projectPath),
        });
        return {
          ...counted,
          host: machine.host,
          name: machine.name,
          waiting: counted.waiting.map(place),
          sessions: (counted.sessions ?? []).map(place),
        };
      } catch (error) {
        sessionsLog.warn('could not count sessions', { host: machine.host, error: String(error) });
        return null;
      }
    }),
  );
  return [localSessions(), ...remote.filter((counted): counted is MachineSessions => !!counted)];
}

/** Every process below `roots`, as `ps` shows the tree now. */
async function descendants(roots: number[]): Promise<number[]> {
  if (process.platform === 'win32' || roots.length === 0) return [];
  const { stdout } = await execFileAsync('ps', ['-A', '-o', 'pid=,ppid=']).catch(() => ({ stdout: '' }));
  const children = new Map<number, number[]>();
  for (const line of stdout.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || ppid === undefined) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [...roots];
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (found.includes(child)) continue;
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signal(pids: number[], name: NodeJS.Signals): void {
  for (const pid of pids) {
    try {
      process.kill(pid, name);
    } catch {
      // Gone already.
    }
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * End every terminal and chat on this machine, with whatever each started:
 * a terminal's whole process tree, not only its group, since a program can
 * leave the group and keep running. Resolves with how many are left.
 */
export async function stopLocalSessions(): Promise<{ left: number }> {
  const ptys = getActiveSessions().map((session) => session.ptyId);
  const roots = ptys.map(getPtyPid).filter((pid): pid is number => pid != null);
  const tree = [...roots, ...(await descendants(roots))];
  sessionsLog.info('stopping every session', { terminals: ptys.length, chats: cardChats().length });

  await stop(
    ptys.map((ptyId) => ({ ptyId })),
    cardChats(),
  );

  signal(tree.filter(alive), 'SIGTERM');
  for (let waited = 0; waited < TERM_GRACE_MS && tree.some(alive); waited += 200) await sleep(200);
  signal(tree.filter(alive), 'SIGKILL');
  for (let waited = 0; waited < 2000 && tree.some(alive); waited += 100) await sleep(100);

  const survivors = tree.filter(alive);
  const left = ptys.filter(isPtyActive).length + cardChats().length + (survivors.length ? 1 : 0);
  if (left) sessionsLog.warn('sessions left after stopping', { left, survivors });
  return { left };
}

/** Stop the sessions on one machine, by host, or on every machine with none. */
export async function stopSessions(host?: string | null): Promise<{ left: number }> {
  const results = await Promise.all([
    host ? { left: 0 } : stopLocalSessions(),
    ...connectedMachines()
      .filter((machine) => host === null || host === undefined || machine.host === host)
      .map((machine) =>
        (machine.invoke('sessions:stop-local', []) as Promise<{ left: number }>).catch((error: unknown) => {
          sessionsLog.warn('could not stop sessions', { host: machine.host, error: String(error) });
          return { left: 1 };
        }),
      ),
  ]);
  return { left: results.reduce((sum, result) => sum + result.left, 0) };
}
