import * as path from 'node:path';
import { getLogger } from '../logger';
import { getAutomationRepo, getChatRepo, getGlobalSetting, getTaskByNumber, setGlobalSetting } from '../db';
import { typedPush } from '../ipc/helpers';
import { machineNews } from '../ouid/machines';
import { findChat, findTask } from './lookup';
import { taskEvents, type TaskStatusChange } from '../taskEvents';
import { getSessionTaskContext } from '../sessions';
import { readDefinition } from '../automations/folder';
import { summarize } from '../automations/service';
import { chatHost } from './host';
import { Mailbox, type Check, type Saved } from './mailbox';
import { announce, loadHomeChatSettings, restartingHomeChat, resumeHomeChat } from './homeChat';
import {
  automationKey,
  automationOfKey,
  taskKey,
  taskOfKey,
  type FollowerNews,
  type TaskRef,
  type WakeEvent,
} from './preferences';
import {
  pendingRequests,
  type ChatAnswer,
  type ChatSessionInfo,
  type ChatSessionStatus,
  type RequestNode,
  type ToolCallNode,
  type WakeNote,
} from './model';

const wakeLog = getLogger().scope('chat:wake');

const COLUMNS: Record<string, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  in_review: 'In review',
  done: 'Done',
};

/** What following a chat follows, wherever it runs: its task's key if it has a task. Null for no such chat. */
export async function chatSubject(id: string): Promise<string | null> {
  const info = await findChat(id);
  if (!info) return sessionTask(id) ? sessionSubject(id) : null;
  return info.taskId != null ? taskKey(info.projectPath, info.taskId) : id;
}

export async function followSubject(id: string): Promise<string | null> {
  return (await chatSubject(id)) ?? (readDefinition(id) ? automationKey(id) : null);
}

export async function taskName(projectPath: string, taskNumber: number): Promise<string> {
  const task = await findTask(projectPath, taskNumber).catch(() => null);
  return task?.name ?? `T-${taskNumber}`;
}

/** A task as Chat is told about it: its name, number and project, named as the sidebar and `project list` name it. */
export async function describeTask(projectPath: string, taskNumber: number): Promise<string> {
  return `${await taskName(projectPath, taskNumber)} (T-${taskNumber} in ${path.basename(projectPath)})`;
}

export async function describeSession(info: ChatSessionInfo): Promise<string> {
  const who = info.taskId != null ? await describeTask(info.projectPath, info.taskId) : (info.label ?? info.id);
  return `${who}, chat ${info.id},`;
}

/** A session as the person reading the transcript knows it: its task's name, or its card's. */
export async function sessionName(info: ChatSessionInfo): Promise<string> {
  return info.taskId != null ? taskName(info.projectPath, info.taskId) : (info.label ?? 'A chat');
}

export const eventNote = (who: string, what: string, subject?: string): WakeNote => ({
  kind: 'event',
  text: `${who} ${what}`,
  who,
  ...(subject && { subject }),
});

/** How whoever was working with a chat whose agent has gone carries its conversation on. */
export async function carryOnHint(info: ChatSessionInfo): Promise<string> {
  if (info.taskId != null) {
    const task = await getTaskByNumber(info.projectPath, info.taskId);
    if (!task) return 'Its task is gone.';
    if (task.status === 'done') return 'Its task is done.';
  }
  return 'Message it again and it picks up where it left off.';
}

function ended(status: ChatSessionStatus): boolean {
  return status === 'exited' || status === 'error';
}

/** Whoever messaged a chat that ended before reading it would otherwise take the message as being worked on. */
async function tellUnreadSenders(info: ChatSessionInfo, unread: { from: string; text: string }[]): Promise<void> {
  if (unread.length === 0) return;
  const [who, name] = await Promise.all([describeSession(info), sessionName(info)]);
  for (const sender of new Set(unread.map((message) => message.from))) {
    const quoted = unread
      .filter((message) => message.from === sender)
      .map((message) => `"${message.text}"`)
      .join(', ');
    await mailbox.post(
      sender,
      `${who} ended before reading your message ${quoted}. Nothing is working on it. ${await carryOnHint(info)}`,
      eventNote(name, 'ended before reading your message', sessionSubject(info.id)),
    );
  }
}

/** What a session works on, so news of it goes to the chat that follows the task. */
export function sessionTask(id: string): TaskRef | null {
  const context = getSessionTaskContext(id);
  return context ? { projectPath: context.projectPath, taskNumber: context.taskId } : null;
}

/** What Chat has not been told yet, kept across restarts. */
const MAILBOX_KEY = 'homeChat:mailbox';

function isCurrent(check: Check): boolean {
  if ('idle' in check) return !busy(chatHost.snapshot(check.idle)?.info.status);
  if ('request' in check) {
    const { session, id } = check.request;
    return pendingRequests(chatHost.snapshot(session)?.nodes ?? []).some((node) => node.id === id);
  }
  return false;
}

/** Its agent gone while its conversation is still open: nothing would ever make it ready again. */
function dead(id: string): boolean {
  const status = chatHost.snapshot(id)?.info.status;
  return status !== undefined && ended(status);
}

const wanted = new Set<(id: string) => void>();

/** A card's chat with something waiting for it and no agent running: the window starts it if its card is open. */
export function onChatWanted(listener: (id: string) => void): () => void {
  wanted.add(listener);
  return () => wanted.delete(listener);
}

const mailbox = new Mailbox({
  exists: (id) => chatHost.roleOf(id) !== null,
  ready: (id) => chatHost.isLive(id) && chatHost.snapshot(id)?.info.status === 'idle' && !restartingHomeChat(id),
  wake: (id) => {
    const live = chatHost.isLive(id);
    // A card's chat is started from its card, which the window holds; one whose card is closed takes it once reopened.
    if (chatHost.roleOf(id) !== 'home') {
      if (!live) for (const listener of wanted) listener(id);
      return;
    }
    if (live && !dead(id)) return;
    wakeLog.info(live ? 'restarting a conversation whose agent stopped' : 'starting a conversation', { id });
    (live ? chatHost.stop(id) : Promise.resolve())
      .then(() => resumeHomeChat(id))
      .catch((error: unknown) => wakeLog.warn('conversation not started', { id, error: String(error) }));
  },
  // A chat another follows reports to it, so news that starts its turn makes no sound of its own.
  send: async (id, text, notes) => {
    await chatHost.prompt(id, { text, wake: true, notes, quiet: getChatRepo().follower(sessionSubject(id)) !== null });
  },
  isCurrent,
  save: (saved: Saved) => void setGlobalSetting(MAILBOX_KEY, JSON.stringify(saved)),
  log: (message, data) => wakeLog.info(message, data),
});

export function taskSubject(task: TaskRef): string {
  return taskKey(task.projectPath, task.taskNumber);
}

/** A task's chat is heard about as its task, and an automation's run as its automation, so a new session is still the work Chat set going. */
export function sessionSubject(id: string): string {
  const task = sessionTask(id);
  if (task) return taskSubject(task);
  const run = chatHost.roleOf(id) === 'automation' ? getAutomationRepo().runBySession(id) : undefined;
  return run ? automationKey(run.automation_id) : id;
}

/**
 * Each task, or chat with no task, is followed by whoever last set it work by
 * starting or messaging it. That is a chat, which hears what happens to it,
 * or the user or a terminal, which nobody tells. Whoever it passes from is
 * told once. It ends when the task is done, or the chat following it is
 * deleted.
 */
export function follow(by: string | null, subject: string, told?: { text: string; note: WakeNote }): void {
  // Called after the work it records has been done, which a failure here must not undo.
  try {
    const role = by ? chatHost.roleOf(by) : null;
    // An automation's run ends with its turn, so what it sets going is followed by nobody, as a terminal's is.
    const to = role && role !== 'automation' ? by : null;
    // Working on its own task, or messaging itself, is not setting anyone work.
    if (by && (subject === by || subject === sessionSubject(by))) return;
    // One of Chat's conversations works for the user alone.
    if (chatHost.roleOf(subject) === 'home') return;
    const before = getChatRepo().follower(subject);
    if (before === to) return;
    if (to) getChatRepo().follow(subject, to);
    else getChatRepo().unfollow(subject);
    void announce();
    if (!before) return;
    void (told ? Promise.resolve(told) : takenOver(subject, to))
      .then(({ text, note }) => mailbox.post(before, text, note))
      .catch((error: unknown) => wakeLog.warn('handover not told', { subject, error: String(error) }));
  } catch (error) {
    wakeLog.warn('not followed', { subject, error: String(error) });
  }
}

async function takenOver(subject: string, by: string | null): Promise<{ text: string; note: WakeNote }> {
  const [what, name] = await describeSubject(subject);
  const info = by ? chatHost.snapshot(by)?.info : undefined;
  const who = info ? `${await sessionName(info)} (chat ${info.id})` : 'a terminal';
  return {
    text: `${who} set ${what} work and follows it now. You won't hear from it again unless you message it.`,
    note: eventNote(name, 'was taken over', subject),
  };
}

async function describeSubject(subject: string): Promise<[string, string]> {
  const automation = automationOfKey(subject);
  if (automation) return [`the automation ${automation}`, automation];
  const task = taskOfKey(subject);
  if (task) {
    return Promise.all([describeTask(task.projectPath, task.taskNumber), taskName(task.projectPath, task.taskNumber)]);
  }
  const info = await findChat(subject).catch(() => null);
  const name = info ? await sessionName(info) : 'A chat';
  return [`${name} (chat ${subject})`, name];
}

/** An answer to one of its requests is told to whoever follows it, unless that is who answered. */
export async function answered(by: string | null, id: string, requestId: string, answer: ChatAnswer): Promise<void> {
  const to = getChatRepo().follower(sessionSubject(id));
  const info = chatHost.snapshot(id)?.info;
  if (!to || to === by || !info) return;
  const said = describeAnswer(id, requestId, answer);
  const [who, name] = await Promise.all([describeSession(info), sessionName(info)]);
  if (!by) {
    await mailbox.post(to, `the user answered ${who} request ${requestId} themselves: ${said}.`, {
      kind: 'decision',
      text: `You answered ${name}: ${said}`,
    });
    return;
  }
  const answerer = chatHost.snapshot(by)?.info;
  const whoAnswered = answerer ? `${await sessionName(answerer)} (chat ${by})` : 'a terminal';
  await mailbox.post(
    to,
    `${whoAnswered} answered ${who} request ${requestId}: ${said}.`,
    eventNote(name, `was answered: ${said}`, sessionSubject(id)),
  );
}

/** An answer in the words its options were shown in. */
function describeAnswer(id: string, requestId: string, answer: ChatAnswer): string {
  switch (answer.kind) {
    case 'option': {
      const request = chatHost.snapshot(id)?.nodes.find((n) => n.id === requestId);
      const option = request?.kind === 'request' ? request.options.find((o) => o.id === answer.optionId) : undefined;
      return option?.label ?? answer.optionId;
    }
    case 'answers':
      return Object.entries(answer.answers)
        .map(([question, reply]) => `${question}=${reply.join('/')}`)
        .join(', ');
    default:
      return answer.kind;
  }
}

/** A message to the chat that follows the sender, or opened it, reports back rather than setting that chat work. */
export function reportsTo(by: string, to: string): boolean {
  if (getChatRepo().follower(sessionSubject(by)) === to) return true;
  const context = chatHost.context(by);
  return Boolean(context && chatHost.openerOf(by, context.projectPath, context.taskId) === to);
}

export function unfollow(subject: string): void {
  getChatRepo().unfollow(subject);
  void announce();
}

export type Followed =
  | { task: number; project: string; name: string; status: string }
  | { chat: string; label: string; status: string }
  | { automation: string; name: string; status: string };

/** Listed for what is on a machine that cannot be reached, which is still followed once it can. */
const UNREACHABLE = 'unreachable';

/** What a conversation follows. A task since deleted is dropped from it. */
export async function following(conversation: string): Promise<Followed[]> {
  const out: Followed[] = [];
  for (const subject of getChatRepo().following(conversation)) {
    const automation = automationOfKey(subject);
    if (automation) {
      const def = readDefinition(automation);
      if (def) out.push({ automation, name: def.name, status: summarize(def).state });
      else unfollow(subject);
      continue;
    }
    const ref = taskOfKey(subject);
    if (ref) {
      const task = await findTask(ref.projectPath, ref.taskNumber).catch(() => undefined);
      if (task === undefined) {
        out.push({ task: ref.taskNumber, project: ref.projectPath, name: `T-${ref.taskNumber}`, status: UNREACHABLE });
      } else if (task) {
        out.push({ task: ref.taskNumber, project: ref.projectPath, name: task.name, status: task.status });
      } else unfollow(subject);
      continue;
    }
    const info = await findChat(subject).catch(() => undefined);
    if (info === undefined) out.push({ chat: subject, label: subject, status: UNREACHABLE });
    else if (info) out.push({ chat: subject, label: info.label ?? subject, status: info.status });
    else unfollow(subject);
  }
  return out;
}

/** Kept for a machine that connects after it happened, as one does to an ouid that has just started and recovered. */
const keptNews: FollowerNews[] = [];
const MAX_KEPT_NEWS = 100;
let newsSeq = 0;

export function newsSince(seq: number): FollowerNews[] {
  return keptNews.filter((news) => news.seq > seq);
}

/**
 * Tell the chat following `subject` what happened, here or on any machine
 * this one is connected to, when the wake settings ask for that kind.
 */
export async function wakeFollower(
  kind: WakeEvent | null,
  text: string,
  note: WakeNote,
  subject: string | null,
  { check }: { check?: Check } = {},
): Promise<void> {
  if (subject) {
    const news: FollowerNews = { kind, text, note, subject, seq: ++newsSeq };
    keptNews.push(news);
    if (keptNews.length > MAX_KEPT_NEWS) keptNews.shift();
    typedPush('chat:news', news);
  }
  await tellFollower(kind, text, note, subject, { check });
}

/** Tell the chat here that follows `subject`. `release` ends the following once told. */
async function tellFollower(
  kind: WakeEvent | null,
  text: string,
  note: WakeNote,
  subject: string | null,
  { release = false, check }: { release?: boolean; check?: Check } = {},
): Promise<void> {
  const to = subject ? getChatRepo().follower(subject) : null;
  if (!to) return;
  if (release) unfollow(subject!);
  if (kind && !(await loadHomeChatSettings()).wake[kind]) return;
  await mailbox.post(to, text, { ...note, subject: subject! }, check);
}

/** Straight to one conversation, whatever the settings: the answer to something it asked. */
export function tellConversation(id: string, text: string, note: WakeNote): Promise<void> {
  return mailbox.post(id, text, note);
}

/**
 * A move a decision of Chat's makes is told as that decision's outcome, so
 * the column change it causes is not told again.
 */
const quiet = new Set<string>();

export function quietMove(projectPath: string, taskNumber: number): () => void {
  const key = `${projectPath}#${taskNumber}`;
  quiet.add(key);
  return () => quiet.delete(key);
}

function busy(status: ChatSessionStatus | undefined): boolean {
  return status === 'running' || status === 'awaiting';
}

/** A worker's request as a line: what kind of thing it asks, with the request itself kept for showing in full. */
function requestNote(sessionId: string, info: ChatSessionInfo, name: string, request: RequestNode): WakeNote {
  const nodes = chatHost.snapshot(sessionId)?.nodes ?? [];
  const call = nodes.find((node): node is ToolCallNode => node.kind === 'tool_call' && node.id === request.toolCallId);
  const command = call?.tool === 'command' ? (call.command ?? request.title) : undefined;
  const edited = call?.tool === 'edit' ? call.files[0]?.path : undefined;
  const asks =
    request.request === 'questions'
      ? 'has a question'
      : command
        ? 'asked to run a command'
        : edited
          ? `asked to edit ${path.basename(edited)}`
          : 'asked for approval';
  return {
    kind: 'event',
    text: `${name} ${asks}`,
    request: {
      session: sessionId,
      name: info.taskId != null ? `${name} (T-${info.taskId})` : name,
      node: request,
      ...(command && { command }),
      ...(command &&
        call &&
        call.title?.trim() &&
        call.title.trim() !== command.trim() && { step: call.title.trim().replace(/[.…]+$/, '') }),
    },
  };
}

function reviseRequest(sessionId: string, request: RequestNode): void {
  const revise = (note: WakeNote): WakeNote =>
    note.request?.session === sessionId && note.request.node.id === request.id
      ? { ...note, request: { ...note.request, node: request } }
      : note;
  chatHost.reviseWakeNotes(revise);
}

async function restoreMailbox(): Promise<void> {
  try {
    const saved = await getGlobalSetting(MAILBOX_KEY);
    if (saved) await mailbox.restore(JSON.parse(saved) as Saved);
  } catch (error) {
    wakeLog.warn('held messages not restored', { error: String(error) });
  }
}

/** Follow every other chat and every task for what Chat should hear about. Once per process. */
export function installHomeChatWakes(): void {
  getChatRepo().dropReports();
  void restoreMailbox();
  const lastStatus = new Map<string, ChatSessionStatus>();
  chatHost.subscribe((sessionId, { event }) => {
    const info = chatHost.snapshot(sessionId)?.info;
    if (!info) return;
    if (event.type === 'session' && event.patch.status === 'idle') void mailbox.deliver(sessionId);
    if (event.type === 'session' && event.patch.status) {
      const before = lastStatus.get(sessionId);
      lastStatus.set(sessionId, event.patch.status);
      // Read now: the session and what it had not read are dropped right after it ends.
      if (ended(event.patch.status) && !(before && ended(before))) {
        const unread = new Set(chatHost.unread(sessionId).map((message) => message.id));
        const fromSenders = chatHost
          .snapshot(sessionId)!
          .nodes.flatMap((node) =>
            node.kind === 'user_message' && node.from && unread.has(node.id)
              ? [{ from: node.from, text: node.text }]
              : [],
          );
        void tellUnreadSenders(info, fromSenders).catch((error: unknown) =>
          wakeLog.warn('unread senders not told', { sessionId, error: String(error) }),
        );
      }
      // A run's turn is the run, whose outcome the runner tells.
      if (busy(before) && event.patch.status === 'idle' && info.role !== 'automation') {
        void Promise.all([describeSession(info), sessionName(info)]).then(([who, name]) =>
          wakeFollower(
            'turnEnded',
            `${who} finished its turn.`,
            eventNote(name, 'finished its turn'),
            sessionSubject(sessionId),
            { check: { idle: sessionId } },
          ),
        );
      }
      return;
    }
    if (event.type === 'node' && event.node.kind === 'request') {
      const request = event.node;
      if (request.status !== 'pending') {
        reviseRequest(sessionId, request);
        return;
      }
      void Promise.all([describeSession(info), sessionName(info)]).then(([who, name]) =>
        wakeFollower(
          'asked',
          `${who} is waiting on an approval: ${request.title} (request ${request.id}).`,
          requestNote(sessionId, info, name, request),
          sessionSubject(sessionId),
          { check: { request: { session: sessionId, id: request.id } } },
        ),
      );
    }
  });
  machineNews.on('news', ({ kind, text, note, subject }) => void tellFollower(kind, text, note, subject));
  taskEvents.on('status', (change) => typedPush('task:status', change));
  const moved = (change: TaskStatusChange) => {
    if (quiet.has(`${change.projectPath}#${change.taskNumber}`)) {
      if (change.to === 'done') unfollow(taskSubject(change));
      return;
    }
    // Who hears is settled as the move happens: a task Chat starts is followed only once it has moved.
    if (!getChatRepo().follower(taskSubject(change))) return;
    const to = COLUMNS[change.to] ?? change.to;
    void Promise.all([
      describeTask(change.projectPath, change.taskNumber),
      taskName(change.projectPath, change.taskNumber),
    ]).then(([who, name]) =>
      tellFollower(
        'taskMoved',
        `${who} moved from ${COLUMNS[change.from] ?? change.from} to ${to}.`,
        eventNote(name, `moved to ${to}`),
        taskSubject(change),
        { release: change.to === 'done' },
      ),
    );
  };
  taskEvents.on('status', moved);
  machineNews.on('status', moved);
}
