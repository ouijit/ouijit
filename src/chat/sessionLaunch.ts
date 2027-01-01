import * as fs from 'node:fs';
import { getAllProjects, getGlobalSetting, setGlobalSetting } from '../db';
import { getWorktreesRoot } from '../paths';
import { CHAT_AGENT_LABELS, CHAT_SETTING_KEYS, parseChatSettings } from './preferences';
import { SessionCredential } from '../sessionCredential';
import { hostEnv, sandboxLaunch } from '../sessionEnv';
import { sandboxCliAccessFor, sandboxReferenceEnv } from '../sandbox/cliAccess';
import { getCliReferencePath, readCliReference } from '../cliReferencePath';
import type { AgentProcess, AgentSpawn, DriverProbe, DriverSink, spawnAgentProcess } from '../agents';
import { getDriver } from './drivers';
import type {
  ChatAgentId,
  ChatAnswer,
  ChatNode,
  ReasoningNode,
  RequestNode,
  ToolCallNode,
  UserMessageNode,
} from './model';
import { chatLog, settled, type HostedSession } from './hostedSession';
import { endTurn } from './promptDelivery';
import { sandboxUnavailableReason } from '../sandbox/nono/binary';
import type { SandboxSpec } from '../sandbox/types';
import { withConversationCommands } from './conversationCommands';
import { protectedRootOf } from '../protectedPaths';

const CHAT_SURFACE = `You are talking with the user in Ouijit Chat, which renders your replies as Markdown. To show the user an image, such as a screenshot or a diagram you made, put it in your reply as a Markdown image with an absolute path: ![what it shows](/absolute/path/to/image.png). An image you only read with a tool is seen by you, not by the user.`;

// Stands over the reference's "From a sandbox" section, which is written for a card.
const CHAT_READ_ONLY = `As Chat at View, you reach every project rather than one: every command that reads or lists works, as do following and unfollowing, your own tags and panels, drafts, and ouijit ask. Commands that move a task or message, answer or interrupt an agent are Forbidden; ask the user to raise Ouijit CLI access to Whole board in Chat's settings. Even then, tasks you start run in your sandbox, and you steer only the agents running in it.`;

const CARD_CHAT_FOLLOWS = `You follow the tasks and chats you start, open a chat on or message, and \`ouijit chat follow\` adds one. Ouijit messages you about them, in messages starting "Ouijit:", when one finishes a turn, waits on an approval, changes column or has a hook fail, even while this chat is not on screen. So don't sit waiting on that work: end your turn by saying what you are waiting on. Drop one with \`ouijit chat unfollow\`.

Chat, Ouijit's main chat, may be the one driving you rather than the user, and reads your replies when it does. Either way, say what came of the work in your reply itself.`;

class AgentLoggedOut extends Error {}
class SandboxRefused extends Error {}

const LOGIN_CHECK_MS = 5000;
const SANDBOX_CHECK_MS = 500;

/** How the agents say they have no login to work with. */
const LOGGED_OUT =
  /not logged in|please run \/login|run `?codex login|invalid api key|authentication_error|unauthorized|\b401\b|no api key|credentials? (?:not found|missing)/i;

export interface LaunchContext {
  probe: (agent: ChatAgentId, fresh?: boolean) => Promise<DriverProbe>;
  spawn: (credential: SessionCredential, spawn: AgentSpawn) => Promise<AgentProcess>;
}

export async function launch(
  session: HostedSession,
  resume: { agentSessionId: string; fork: boolean } | null,
  context: LaunchContext,
): Promise<void> {
  const driver = getDriver(session.info.agent);
  const agentLabel = CHAT_AGENT_LABELS[session.info.agent];
  const id = session.info.id;
  stopLaunchWatch(session);
  session.emit({
    type: 'session',
    patch: { status: 'starting', mcp: undefined, agentLogin: undefined, sandboxRefused: undefined },
  });
  let login: string | undefined;
  try {
    const noSandbox = session.row.sandbox?.provider === 'nono' ? sandboxUnavailableReason() : null;
    if (noSandbox && !session.info.unsandboxed) throw new SandboxRefused(noSandbox);
    if (!noSandbox && session.info.unsandboxed) session.emit({ type: 'session', patch: { unsandboxed: undefined } });
    const probe = await context.probe(session.info.agent);
    if (!probe.installed || probe.problem) {
      throw new Error(probe.problem ?? `${agentLabel} is not installed`);
    }
    login = probe.login;
    if (probe.loggedIn === false) throw new AgentLoggedOut(`${agentLabel} is not logged in.`);
    session.emit({ type: 'session', patch: { agentVersion: probe.version } });
    const stored = new Map<string, string | undefined>();
    await Promise.all(
      Object.values(CHAT_SETTING_KEYS).map(async (key) => stored.set(key, await getGlobalSetting(key))),
    );
    const settings = parseChatSettings((key) => stored.get(key));
    const sandbox = sandboxOf(session);
    const chosenMode = session.launchMode ?? (resume ? (session.info.pendingMode ?? session.info.mode) : undefined);
    const credential = SessionCredential.issue(id, sandbox);
    session.credential = credential;
    const referenceEnv = await sandboxReferenceEnv(sandbox);
    session.referenceEnv = referenceEnv;
    const reference = readCliReference(referenceEnv.OUIJIT_SANDBOX_REFERENCE_FILE ?? getCliReferencePath());
    const access = sandbox ? await sandboxCliAccessFor(sandbox.settings) : 'all';
    const readOnlyChat = session.info.role === 'home' && access === 'read';
    session.driver = await driver.start({
      cwd: session.row.cwd,
      projectPath: session.row.project_path,
      sessionId: id,
      resume,
      ...(chosenMode && { mode: chosenMode }),
      spawn: (spawn) => context.spawn(credential, spawn),
      sink: driverSink(session, () => relaunch(session, context), login),
      preferences: { piApprovals: settings.piApprovals, acpCommand: settings.acpCommand },
      instructions: [
        reference,
        readOnlyChat && CHAT_READ_ONLY,
        session.info.role === 'card' && CARD_CHAT_FOLLOWS,
        CHAT_SURFACE,
        session.instructions,
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
    // For a driver that cannot launch in a mode, switch to it once started.
    if (chosenMode && session.driver.setMode && session.info.mode !== chosenMode) {
      await session.driver.setMode(chosenMode);
    }
    if (chosenMode) session.emit({ type: 'session', patch: { mode: chosenMode, pendingMode: null } });
    if (session.launchModel) {
      await chooseModel(session, agentLabel, session.launchModel);
      session.launchModel = undefined;
    }
    session.emit({
      type: 'session',
      patch: {
        capabilities: { ...session.driver.capabilities, commands: true },
        commands: withConversationCommands(session.info.commands, session.driver),
        ...(session.info.status === 'starting' && { status: 'idle' }),
      },
    });
    if (session.queued.some((node) => node.held)) void endTurn(session);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    chatLog.error('chat session failed to start', { id, agent: session.info.agent, error: detail });
    const loggedOut = error instanceof AgentLoggedOut || LOGGED_OUT.test(detail);
    session.emit({
      type: 'session',
      patch: {
        status: 'error',
        statusDetail: detail,
        ...(loggedOut && login && { agentLogin: login }),
        ...(error instanceof SandboxRefused && { sandboxRefused: { reason: detail, platform: platformName() } }),
      },
    });
    session.driver = null;
    session.credential?.revoke();
    if (loggedOut && login) watchForLogin(session, resume, context);
    if (error instanceof SandboxRefused) {
      session.retryLaunch = () => launch(session, resume, context);
      watchForSandbox(session, resume, context);
    }
  }
}

/** Agents list their models once started, a moment after the launch returns. */
const MODELS_WAIT_MS = 30_000;

async function chooseModel(session: HostedSession, label: string, wanted: string): Promise<void> {
  const driver = session.driver!;
  try {
    if (!driver.setModel) throw new Error(`${label} cannot choose a model here`);
    const until = Date.now() + MODELS_WAIT_MS;
    while (session.info.models.length === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    const models = session.info.models;
    if (models.length === 0) throw new Error(`${label} did not say which models it has`);
    const asked = wanted.toLowerCase();
    const found = models.find((m) => m.id.toLowerCase() === asked || m.label.toLowerCase() === asked);
    if (!found) {
      throw new Error(`No model called ${wanted} for ${label}. Choose one of: ${models.map((m) => m.id).join(', ')}`);
    }
    await driver.setModel(found.id);
    session.emit({ type: 'session', patch: { model: found.id } });
  } catch (error) {
    await driver.close();
    throw error;
  }
}

/** The sandbox it launches in: none only once the user chose that for this chat, on a machine with none. */
function sandboxOf(session: HostedSession): SandboxSpec | null {
  return session.info.unsandboxed ? null : session.row.sandbox;
}

/** Start a chat that is waiting for want of a sandbox without one: the user's choice, for this chat alone. */
export function runUnsandboxed(session: HostedSession): void {
  const retry = session.retryLaunch;
  if (!session.info.sandboxRefused || !retry) throw new Error('This chat is not waiting on a sandbox');
  session.retryLaunch = null;
  session.emit({ type: 'session', patch: { unsandboxed: true } });
  session.starting = retry();
}

function platformName(): string {
  const os = process.platform === 'darwin' ? 'macOS' : process.platform === 'linux' ? 'Linux' : process.platform;
  return `${os} ${process.arch}`;
}

/** Once the agent reports a login, the session starts, and what was sent meanwhile goes to it. */
function watchForLogin(
  session: HostedSession,
  resume: { agentSessionId: string; fork: boolean } | null,
  context: LaunchContext,
): void {
  let checking = false;
  const watch = setInterval(() => {
    if (checking) return;
    checking = true;
    void context
      .probe(session.info.agent, true)
      .then((probe) => {
        if (session.launchWatch !== watch || probe.loggedIn === false) return;
        stopLaunchWatch(session);
        session.starting = launch(session, resume, context);
      })
      .catch(() => undefined)
      .finally(() => (checking = false));
  }, LOGIN_CHECK_MS);
  watch.unref?.();
  session.launchWatch = watch;
}

/** Once this machine has a sandbox, the session starts, and what was sent meanwhile goes to it. */
function watchForSandbox(
  session: HostedSession,
  resume: { agentSessionId: string; fork: boolean } | null,
  context: LaunchContext,
): void {
  const watch = setInterval(() => {
    if (session.launchWatch !== watch || sandboxUnavailableReason()) return;
    stopLaunchWatch(session);
    session.starting = launch(session, resume, context);
  }, SANDBOX_CHECK_MS);
  watch.unref?.();
  session.launchWatch = watch;
}

export function stopLaunchWatch(session: HostedSession): void {
  session.retryLaunch = null;
  if (session.launchWatch) clearInterval(session.launchWatch);
  session.launchWatch = null;
}

function relaunch(session: HostedSession, context: LaunchContext): Promise<void> {
  session.relaunchPending = false;
  const previous = session.driver;
  session.driver = null;
  const agentSessionId = session.info.agentSessionId;
  session.starting = (async () => {
    await previous?.close();
    await launch(session, agentSessionId ? { agentSessionId, fork: false } : null, context);
  })();
  return session.starting;
}

const REACHED_ROOTS_KEY = 'chat:reachedProtectedRoots';

/**
 * Chat reads every project and every task's worktree to answer about them; it changes them only through tasks.
 * nono looks at each grant, and macOS asks before ouid looks inside a folder it guards, so a project there is
 * granted unasked only once a launch the user asked for has been let into that folder.
 */
export async function chatReadPaths(background: boolean): Promise<string[]> {
  const reached = new Set<string>(JSON.parse((await getGlobalSetting(REACHED_ROOTS_KEY)) ?? '[]'));
  const before = reached.size;
  const granted: string[] = [];
  for (const { path: dir } of await getAllProjects()) {
    const root = protectedRootOf(dir);
    if (!root || reached.has(root)) granted.push(dir);
    else if (!background && (await readable(dir))) {
      granted.push(dir);
      reached.add(root);
    }
  }
  if (reached.size > before) await setGlobalSetting(REACHED_ROOTS_KEY, JSON.stringify([...reached]));
  return [...granted, getWorktreesRoot()];
}

function readable(dir: string): Promise<boolean> {
  return fs.promises.access(dir, fs.constants.R_OK).then(
    () => true,
    () => false,
  );
}

export async function spawnAgent(
  session: HostedSession,
  credential: SessionCredential | null,
  spawn: AgentSpawn,
  run: typeof spawnAgentProcess,
): Promise<AgentProcess> {
  const sandbox = sandboxOf(session);
  const program = (from: Record<string, string>) => {
    const env = { ...from };
    for (const [key, value] of Object.entries(spawn.env ?? {})) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    return { file: spawn.command, args: spawn.args, env };
  };
  const target = {
    projectPath: session.row.project_path,
    cwd: spawn.cwd ?? session.row.cwd,
    taskId: session.row.task_id ?? undefined,
    worktreePath: session.row.worktree_path ?? undefined,
    ...(session.info.role === 'home' && { readPaths: await chatReadPaths(session.background) }),
  };
  const { launch, cwd } = credential
    ? await credential.launch({ target, program: (env) => program({ ...env, ...session.referenceEnv }) })
    : await sandboxLaunch(program(await hostEnv(sandbox)), { ...target, sandbox });
  chatLog.info('spawning agent', { id: session.info.id, file: launch.file, sandbox });
  const proc = run(launch.file, launch.args, cwd, launch.env);
  session.processes.add(proc);
  proc.once('exit', () => session.processes.delete(proc));
  // Stopped before there was a process to kill; the stop waits on this launch, which a silent agent never settles.
  if (session.stopping) proc.kill('SIGTERM');
  return proc;
}

function driverSink(session: HostedSession, relaunchNow: () => Promise<void>, login?: string): DriverSink {
  const id = session.info.id;
  const sink: DriverSink = {
    node: (node) => {
      if (login && node.kind === 'notice' && node.level === 'error' && LOGGED_OUT.test(node.text)) {
        session.emit({ type: 'session', patch: { agentLogin: login } });
      }
      if (session.info.retrying) session.emit({ type: 'session', patch: { retrying: null } });
      session.emit({ type: 'node', node: restamped(session.nodes, node) });
      // Pi reports nothing more once a compaction is done, so its landing ends the wait.
      if (node.kind === 'compaction' && session.info.compacting) sink.session({ status: 'idle' });
    },
    append: (nodeId, field, delta) => {
      if (session.info.retrying) session.emit({ type: 'session', patch: { retrying: null } });
      session.emit({ type: 'append', id: nodeId, field, delta });
    },
    remove: (ids) => ids.length && session.emit({ type: 'remove', ids }),
    read: (userMessageId) => session.read(userMessageId),
    session: (incoming) => {
      const patch =
        incoming.commands && session.driver
          ? { ...incoming, commands: withConversationCommands(incoming.commands, session.driver) }
          : incoming;
      const wasBusy = session.info.status === 'running' || session.info.status === 'awaiting';
      const awaited =
        patch.status === 'running' && session.asks.size > 0 ? { ...patch, status: 'awaiting' as const } : patch;
      const ended = awaited.status !== undefined && awaited.status !== 'running' && awaited.status !== 'awaiting';
      const next = ended
        ? {
            ...awaited,
            ...(session.info.stopping && { stopping: false }),
            ...(session.info.compacting && { compacting: null }),
            ...(session.info.retrying && { retrying: null }),
          }
        : awaited.status === 'running' && session.info.agentLogin
          ? { ...awaited, agentLogin: undefined }
          : awaited;
      session.emit({ type: 'session', patch: next });
      if (next.status === 'exited' || next.status === 'error') {
        for (const node of settled(session.nodes)) session.emit({ type: 'node', node });
      }
      if (wasBusy && next.status === 'idle') {
        for (const id of session.unread.keys()) session.unread.set(id, true);
        if (session.relaunchPending) void relaunchNow().then(() => endTurn(session));
        else void endTurn(session);
      }
    },
    ask: (request) =>
      new Promise<ChatAnswer>((resolve) => {
        const node: RequestNode = { ...request, kind: 'request', status: 'pending', createdAt: Date.now() };
        session.asks.set(node.id, { resolve });
        session.emit({ type: 'node', node });
        if (session.info.status === 'running') session.emit({ type: 'session', patch: { status: 'awaiting' } });
      }),
    history: (nodes) => {
      // An agent with no record of the conversation — its session file gone —
      // is not a reason to throw away the transcript Ouijit kept.
      if (nodes.length === 0) return;
      const incoming = new Set(nodes.map((node) => node.id));
      // A record that opens with a compaction has dropped what came before
      // it; that part of the transcript is kept rather than read as stale.
      const overlap = session.nodes.findIndex((node) => incoming.has(node.id));
      const start = nodes[0]?.kind === 'compaction' ? (overlap === -1 ? session.nodes.length : overlap) : 0;
      const covered = session.nodes.slice(start);
      const merged = mergedHistory(covered, nodes);
      const kept = new Set(merged.map((node) => node.id));
      const stale = covered.filter((node) => !kept.has(node.id)).map((node) => node.id);
      if (stale.length) session.emit({ type: 'remove', ids: stale });
      // A node event updates a node in place or appends it, so whatever is
      // out of the record's order is taken out and appended again.
      const remaining = covered.filter((node) => kept.has(node.id));
      let inOrder = 0;
      while (inOrder < remaining.length && remaining[inOrder].id === merged[inOrder].id) inOrder++;
      const moved = remaining.slice(inOrder).map((node) => node.id);
      if (moved.length) session.emit({ type: 'remove', ids: moved });
      for (const node of merged) session.emit({ type: 'node', node });
    },
    reset: () => {
      session.queued.splice(0);
      session.queuedCommands.clear();
      session.unread.clear();
      if (session.nodes.length) session.emit({ type: 'remove', ids: session.nodes.map((node) => node.id) });
    },
    log: (message, data) => chatLog.info(message, { id, ...data }),
    relaunch: () => {
      const busy = session.info.status === 'running' || session.info.status === 'awaiting';
      if (busy) session.relaunchPending = true;
      else void relaunchNow();
    },
  };
  return sink;
}

/**
 * A node a driver sends again keeps when it first appeared, since drivers
 * stamp every send; a thought or a step gets when it finished, for its duration.
 */
function restamped(nodes: ChatNode[], node: ChatNode): ChatNode {
  const before = nodes.find((other) => other.id === node.id);
  if (!before) return node;
  const timed = (n: ChatNode): n is ReasoningNode | ToolCallNode => n.kind === 'reasoning' || n.kind === 'tool_call';
  const going = (n: ReasoningNode | ToolCallNode) => n.status === 'running' || n.status === 'pending';
  if (timed(node) && timed(before) && !going(node)) {
    const endedAt = going(before) ? Date.now() : before.endedAt;
    return { ...node, createdAt: before.createdAt, ...(endedAt !== undefined && { endedAt }) };
  }
  return { ...node, createdAt: before.createdAt };
}

/** Made by Ouijit as they happen, so no agent's record of the conversation holds them. */
const OUIJIT_KINDS = new Set<ChatNode['kind']>(['notice', 'request', 'ask']);

/**
 * The transcript an agent's record of the conversation gives, in the record's
 * order and under its ids. An agent that numbers messages itself names the
 * user's messages and its compactions differently from how they were shown
 * live, so those are matched in order instead; a match keeps when it happened
 * and what only Ouijit knew about it. Ouijit's own nodes, and a compaction
 * already shown, stay after the node they followed: a record puts a compaction
 * where its summary sits in the context, ahead of what it kept verbatim.
 */
function mergedHistory(stored: ChatNode[], record: ChatNode[]): ChatNode[] {
  const ids = new Set(record.map((node) => node.id));
  const byId = new Map(stored.map((node) => [node.id, node]));
  const unmatched = stored.filter(
    (node) => !ids.has(node.id) && (node.kind === 'user_message' || node.kind === 'compaction'),
  );
  const matchedAt = new Map<string, number>();
  const merged = record.map((node, index) => {
    let before = byId.get(node.id);
    if (!before && (node.kind === 'user_message' || node.kind === 'compaction')) {
      const at = unmatched.findIndex(
        (other) =>
          other.kind === node.kind && (node.kind !== 'user_message' || (other as UserMessageNode).text === node.text),
      );
      if (at !== -1) before = unmatched.splice(at, 1)[0];
    }
    if (!before) return node;
    matchedAt.set(before.id, index);
    return carried(before, node);
  });
  const following = new Map<number, ChatNode[]>();
  const follow = (after: number, node: ChatNode) => following.set(after, [...(following.get(after) ?? []), node]);
  const placed = new Set<number>();
  let last = -1;
  stored.forEach((node, at) => {
    const index = matchedAt.get(node.id);
    const previous = at > 0 ? matchedAt.get(stored[at - 1].id) : -1;
    if (index !== undefined && node.kind === 'compaction' && previous !== undefined) {
      placed.add(index);
      follow(previous, merged[index]);
    } else if (index !== undefined) last = index;
    else if (OUIJIT_KINDS.has(node.kind) && !ids.has(node.id)) follow(last, node);
  });
  return [
    ...(following.get(-1) ?? []),
    ...merged.flatMap((node, index) => [...(placed.has(index) ? [] : [node]), ...(following.get(index) ?? [])]),
  ];
}

function carried(before: ChatNode, node: ChatNode): ChatNode {
  if (node.kind === 'user_message' && before.kind === 'user_message') {
    return {
      ...node,
      createdAt: before.createdAt,
      attachments: node.attachments.length ? node.attachments : before.attachments,
      ...(before.wake && { wake: true }),
      ...(before.notes && { notes: before.notes }),
      ...(before.from && { from: before.from }),
    };
  }
  if (node.kind === 'reasoning' && before.kind === 'reasoning' && before.endedAt !== undefined) {
    return { ...node, createdAt: before.createdAt, endedAt: node.endedAt ?? before.endedAt };
  }
  return { ...node, createdAt: before.createdAt };
}
