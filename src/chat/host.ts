import { randomUUID } from 'node:crypto';
import { getChatRepo } from '../db';
import {
  reconfigured,
  relabel,
  storedInfo,
  storedNodes,
  storedRow,
  storedSandbox,
  storedSnapshot,
} from './sessionStore';
import type { ChatSessionRow } from '../db/repos/chatRepo';
import { resolveSandbox } from '../sandbox/resolve';
import { revokeToken } from '../apiAuth';
import { removeUntouchedProjectProfile } from '../sandbox/nono/profile';
import { homeChatDir } from './homeChatDir';
import { taskKey, taskOfKey } from './preferences';
import { spawnAgentProcess, type DriverProbe, type DriverSession } from '../agents';
import { generateTitle, titlePrompt } from './title';
import { getDriver } from './drivers';
import type { ChatDelivery, ChatStartOptions } from './startOptions';
import {
  NO_CAPABILITIES,
  isChatAgentId,
  parseSlashCommand,
  type ChatAgentId,
  type ChatAnswer,
  type ChatNode,
  type ChatRole,
  type ChatSessionInfo,
  type ChatSnapshot,
  type McpAction,
  type SequencedChatEvent,
  type UserMessageNode,
  type WakeNote,
  type CardChatSummary,
  type CardSession,
} from './model';
import { chatLog, settled, HostedSession, type ChatListener } from './hostedSession';
import { launch, runUnsandboxed, spawnAgent, stopLaunchWatch } from './sessionLaunch';
import {
  deliverPrompt,
  endTurn,
  holdCommand,
  holdForLaunch,
  holdForNextTurn,
  holdQueues,
  type PromptInput,
} from './promptDelivery';
import * as commands from './conversationCommands';

export type { ChatListener } from './hostedSession';

export class ChatSessionNotFound extends Error {
  constructor(id: string) {
    super(`Chat session ${id} not found`);
  }
}

export interface ChatHostOptions {
  spawnProcess?: typeof spawnAgentProcess;
  /**
   * Runs the agent's one-shots, such as a title. With only `spawnProcess` set
   * there are none: its stand-in agent has nothing recorded for them.
   */
  spawnOneShot?: typeof spawnAgentProcess;
  /** Takes `/clear` for a session instead of the driver; true when it did. */
  onClear?: (id: string) => Promise<boolean>;
}

export class ChatHost {
  private readonly sessions = new Map<string, HostedSession>();
  /** The chat that opened a chat, by its id, or started a task, by its `taskKey`. */
  private readonly openers = new Map<string, string>();
  private readonly listeners = new Set<ChatListener>();
  private readonly probed = new Map<ChatAgentId, DriverProbe>();

  constructor(private options: ChatHostOptions = {}) {}

  /** Tests and e2e runs only: put a recorded agent behind the app's own host. */
  _setOptionsForTesting(options: ChatHostOptions): void {
    this.options = { ...this.options, ...options };
  }

  /** What `/clear` does in a session, over the driver's own clear. */
  set onClear(hook: ChatHostOptions['onClear']) {
    this.options = { ...this.options, onClear: hook };
  }

  subscribe(listener: ChatListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isLive(id: string): boolean {
    return this.sessions.has(id);
  }

  list(): ChatSessionInfo[] {
    return [...this.sessions.values()].map((session) => session.info);
  }

  /** What was queued while a restart was coming, sent now that it is not. */
  sendHeldQueues(): void {
    holdQueues(false);
    for (const session of this.sessions.values()) {
      if (session.driver && session.info.status === 'idle' && session.queued.length > 0) void endTurn(session);
    }
  }

  /** Every running card's chat, and these cards' stored ones, without their transcripts. */
  cardSessions(cardIds: string[]): CardSession[] {
    const live = this.list().filter((info) => info.role === 'card');
    const stopped = cardIds.flatMap((id) => {
      const row = this.sessions.has(id) ? undefined : storedRow(id);
      return row ? [storedInfo(row)] : [];
    });
    return [...live.map((info) => ({ info, live: true })), ...stopped.map((info) => ({ info, live: false }))];
  }

  context(id: string): { projectPath: string; taskId: number | null; cwd: string } | null {
    const session = this.sessions.get(id);
    return session
      ? { projectPath: session.info.projectPath, taskId: session.info.taskId, cwd: session.info.cwd }
      : null;
  }

  /** A live session's snapshot, or a stored one's when it is not running. */
  snapshot(id: string): ChatSnapshot | null {
    const live = this.sessions.get(id);
    if (live) return live.snapshot();
    const row = storedRow(id);
    return row ? storedSnapshot(row) : null;
  }

  /** What `snapshot` says of a session, without reading a stored one's transcript. */
  info(id: string): ChatSessionInfo | null {
    const live = this.sessions.get(id);
    if (live) return live.info;
    const row = storedRow(id);
    return row ? storedInfo(row) : null;
  }

  /** Write a live session's pending changes now rather than on the next timer. */
  flush(id: string): void {
    this.sessions.get(id)?.flush();
  }

  /** Read off the stored row for a session that is not running, so a role outlives its process. */
  roleOf(id: string): ChatRole | null {
    return this.sessions.get(id)?.info.role ?? storedRow(id)?.role ?? null;
  }

  since(id: string, seq: number): SequencedChatEvent[] | null {
    return this.sessions.get(id)?.since(seq) ?? null;
  }

  /**
   * The events after `seq`, waiting up to `waitMs` for the first one when
   * there are none yet: a long poll, so a client over plain HTTP can follow a
   * chat live. Null when `seq` has fallen out of the replay window.
   */
  async waitFor(id: string, seq: number, waitMs: number): Promise<SequencedChatEvent[] | null> {
    const ready = this.since(id, seq);
    if (ready === null || ready.length > 0 || waitMs <= 0) return ready;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, waitMs);
      const unsubscribe = this.subscribe((sessionId) => {
        if (sessionId === id) done();
      });
      function done() {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    });
    return this.since(id, seq);
  }

  firstAsked(id: string): string | null {
    const live = this.sessions.get(id);
    if (!live) return getChatRepo().firstAsked(id);
    const asked = live.nodes.find((node): node is UserMessageNode => node.kind === 'user_message' && !node.wake);
    return asked?.text ?? null;
  }

  /** When its last turn began: the latest message sent to it, typed or a wake. Null with none. */
  lastTurnAt(id: string): number | null {
    const live = this.sessions.get(id);
    if (!live) return getChatRepo().lastTurnAt(id);
    return live.nodes.findLast((node) => node.kind === 'user_message')?.createdAt ?? null;
  }

  /** A project's card chats, by the first thing the user asked in each; one with nothing asked yet is left out. */
  cardChats(projectPath: string): CardChatSummary[] {
    return getChatRepo()
      .listCardChats(projectPath)
      .flatMap((row) => {
        const asked = this.firstAsked(row.id);
        if (asked === null || !isChatAgentId(row.agent)) return [];
        return [
          {
            id: row.id,
            taskId: row.task_id,
            agent: row.agent,
            sandbox: storedSandbox(row),
            firstMessage: asked,
            updatedAt: row.updated_at,
          },
        ];
      });
  }

  /** A running chat on the task with nothing sent to it yet. */
  emptyTaskChat(projectPath: string, taskId: number): ChatSessionInfo | null {
    return (
      this.list().find(
        (info) =>
          info.role === 'card' &&
          info.projectPath === projectPath &&
          info.taskId === taskId &&
          this.firstAsked(info.id) === null &&
          this.unread(info.id).length === 0,
      ) ?? null
    );
  }

  /** The most recent stored session of a task. */
  latestForTask(projectPath: string, taskId: number): ChatSnapshot | null {
    const [row] = getChatRepo().listForTask(projectPath, taskId);
    return row ? (this.snapshot(row.id) ?? storedSnapshot(row)) : null;
  }

  async start(options: ChatStartOptions): Promise<ChatSnapshot> {
    const id = options.id ?? `pty-${randomUUID()}`;
    const live = this.sessions.get(id);
    if (live?.stopping) await live.stopping;
    else if (live) {
      await live.starting;
      return live.snapshot();
    }

    let stored = storedRow(id);
    const role = stored?.role ?? options.role ?? 'card';
    if ((options.role ?? 'card') !== role) throw new Error(`Session ${id} already exists in another role`);
    const asked = () => resolveSandbox({ projectPath: options.projectPath, placement: options.sandbox ?? 'none' });
    if (stored && options.reconfigure) stored = reconfigured(stored, options.agent, await asked());
    const agent = stored && isChatAgentId(stored.agent) ? stored.agent : options.agent;
    const sandbox = stored ? storedSandbox(stored) : await asked();
    const base: ChatSessionInfo = stored
      ? storedInfo(stored)
      : {
          id,
          role,
          ...(options.label && { label: options.label }),
          agent,
          agentSessionId: null,
          projectPath: options.projectPath,
          cwd: options.cwd,
          worktreePath: options.worktreePath ?? null,
          sandbox,
          taskId: options.taskId,
          status: 'starting',
          capabilities: NO_CAPABILITIES,
          models: [],
          efforts: [],
          modes: [],
          commands: [],
        };
    const session = new HostedSession(
      {
        id,
        project_path: stored?.project_path ?? options.projectPath,
        task_id: stored ? stored.task_id : options.taskId,
        cwd: stored?.cwd ?? options.cwd,
        worktree_path: stored ? stored.worktree_path : (options.worktreePath ?? null),
        agent,
        sandbox,
      },
      { ...base, status: 'starting', statusDetail: undefined },
      stored?.created_at ?? new Date().toISOString(),
      (sessionId, event) => this.broadcast(sessionId, event),
    );
    // What the agent before had not read goes to the one now, in the order it was sent, with what Ouijit held.
    if (stored)
      session.nodes = storedNodes(id).map((node) =>
        node.kind === 'user_message' && node.unread ? { ...node, unread: undefined, held: true } : node,
      );
    session.queued.push(
      ...session.nodes.filter((node): node is UserMessageNode => node.kind === 'user_message' && node.held === true),
    );
    session.seq = stored?.seq ?? 0;
    session.instructions = options.instructions ?? '';
    session.launchMode = options.mode ?? this.openersMode(options);
    session.launchModel = options.model;
    session.background = !!options.background;
    for (const node of settled(session.nodes)) session.emit({ type: 'node', node });
    this.sessions.set(id, session);
    if (!stored) session.flush();

    const resume =
      options.resume ?? (base.agentSessionId ? { agentSessionId: base.agentSessionId, fork: false } : null);
    if (options.resume)
      session.info = { ...session.info, agentSessionId: options.resume.fork ? null : options.resume.agentSessionId };
    session.starting = launch(session, resume, {
      probe: (agent, fresh) => this.probe(agent, fresh),
      spawn: (token, spawn) => spawnAgent(session, token, spawn, this.options.spawnProcess ?? spawnAgentProcess),
    });
    if (!options.eager) await session.starting;
    return session.snapshot();
  }

  /** A version check spawns the agent's binary, so one that passed holds for the rest of the run. */
  private async probe(agent: ChatAgentId, fresh = false): Promise<DriverProbe> {
    const known = this.probed.get(agent);
    if (known && !fresh) return known;
    const probe = await getDriver(agent).probe();
    if (probe.installed && !probe.problem && probe.loggedIn !== false) this.probed.set(agent, probe);
    else this.probed.delete(agent);
    return probe;
  }

  /**
   * A short title for a conversation that opens with `message`, from a one-shot
   * of its agent in the session's own sandbox. Null where the agent has no
   * one-shot, or it fails.
   */
  async suggestTitle(id: string, message: string): Promise<string | null> {
    const session = this.sessions.get(id);
    const run = this.options.spawnOneShot ?? (this.options.spawnProcess ? null : spawnAgentProcess);
    const oneShot = session && run && getDriver(session.info.agent).oneShot?.(titlePrompt(message));
    if (!session || !run || !oneShot) return null;
    // Without the session's Ouijit token: a one-shot has no business with the API.
    return generateTitle((spawn) => spawnAgent(session, null, spawn, run), oneShot);
  }

  private broadcast(sessionId: string, event: SequencedChatEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(sessionId, event);
      } catch (error) {
        chatLog.warn('chat listener threw', { error: String(error) });
      }
    }
  }

  private require(id: string): HostedSession {
    const session = this.sessions.get(id);
    if (!session) throw new ChatSessionNotFound(id);
    return session;
  }

  private async requireDriver(id: string): Promise<{ session: HostedSession; driver: DriverSession }> {
    const session = this.require(id);
    return { session, driver: await session.readyDriver() };
  }

  async prompt(id: string, input: PromptInput, delivery: ChatDelivery = 'auto'): Promise<string> {
    const blocked = this.require(id);
    await blocked.starting;
    if (!blocked.driver && (blocked.info.agentLogin || blocked.info.sandboxRefused)) {
      return holdForLaunch(blocked, input);
    }
    const { session, driver } = await this.requireDriver(id);
    const busy = session.info.status === 'running' || session.info.status === 'awaiting';
    const command = parseSlashCommand(input.text, session.info.commands, session.info.agent);
    if (command?.kind === 'terminal') {
      throw new Error(`/${command.name} runs in the agent's terminal`);
    }
    // A compaction would take the turn's own work into its summary, so one asked for mid-turn waits.
    if (command?.kind === 'conversation' && command.action === 'compact' && busy && driver.compact) {
      return holdCommand(session, input.text, () => commands.compact(session, command.argument || undefined));
    }
    if (
      command?.kind === 'conversation' &&
      (await commands.runConversationCommand(session, driver, command, busy, this.options.onClear))
    ) {
      return '';
    }
    if (delivery === 'interrupt' && busy) {
      const id = holdForNextTurn(session, input);
      await commands.interrupt(session);
      return id;
    }
    return deliverPrompt(session, driver, input, delivery === 'interrupt' ? 'auto' : delivery, busy);
  }

  /** Messages sent that the agent has not read yet: steered into a step not yet over, or waiting for the turn. */
  unread(id: string): { id: string; text: string; delivery: 'steer' | 'queued' }[] {
    const session = this.sessions.get(id);
    if (!session) return [];
    return session.nodes.flatMap((node) =>
      node.kind === 'user_message' &&
      (session.unread.has(node.id) || session.queued.some((queued) => queued.id === node.id))
        ? [
            {
              id: node.id,
              text: node.text,
              delivery: node.delivery === 'steer' ? ('steer' as const) : ('queued' as const),
            },
          ]
        : [],
    );
  }

  /** Answer a pending request. False when it was already answered, here or on another client. */
  answer(id: string, requestId: string, answer: ChatAnswer, { byChat = false } = {}): boolean {
    return this.require(id).answer(requestId, answer, { byChat });
  }

  /** What `chat` opens or starts under `key`, a chat's id or a task's `taskKey`, starts in its mode. */
  openedBy(key: string, chat: string): void {
    this.openers.set(key, chat);
  }

  /** Forgets who started a removed project's tasks, whose numbers a project added back reuses. */
  forgetOpeners(matches: (projectPath: string) => boolean): void {
    for (const key of this.openers.keys()) {
      const task = taskOfKey(key);
      if (task && matches(task.projectPath)) this.openers.delete(key);
    }
  }

  /**
   * The chat that opened a chat; on a task, the chat that started it, or after
   * a relaunch has emptied `openers`, the chat that follows it.
   */
  openerOf(id: string, projectPath: string, taskId: number | null): string | null {
    if (this.openers.has(id)) return this.openers.get(id)!;
    if (taskId == null) return null;
    const key = taskKey(projectPath, taskId);
    return this.openers.get(key) ?? getChatRepo().follower(key);
  }

  /** A chat starts in its opener's mode. Modes are the agent's own, so only a chat on the opener's agent takes it. */
  private openersMode(options: ChatStartOptions): string | undefined {
    const opener = this.openerOf(options.id ?? '', options.projectPath, options.taskId);
    if (!opener) return undefined;
    const repo = getChatRepo();
    const live = this.sessions.get(opener)?.info;
    const row = live ? undefined : repo.get(opener);
    const chat = live ?? (row ? (JSON.parse(row.info) as ChatSessionInfo) : undefined);
    return chat?.agent === options.agent ? chat.mode : undefined;
  }

  /** Add one of Ouijit's own nodes to a conversation, or replace it by id, whether or not it is running. */
  putNode(id: string, node: ChatNode): void {
    const live = this.sessions.get(id);
    if (live) {
      live.emit({ type: 'node', node });
      return;
    }
    const row = storedRow(id);
    if (!row) return;
    const nodes = storedNodes(id);
    const at = nodes.findIndex((stored) => stored.id === node.id);
    getChatRepo().save(
      row,
      [{ nodeId: node.id, position: at === -1 ? nodes.length : at, body: JSON.stringify(node) }],
      [],
    );
  }

  /** Rewrite the notes of every wake a live Chat conversation holds. */
  reviseWakeNotes(revise: (note: WakeNote) => WakeNote): void {
    for (const session of this.sessions.values()) {
      if (session.info.role !== 'home') continue;
      for (const node of session.nodes) {
        if (node.kind !== 'user_message' || !node.notes) continue;
        const notes = node.notes.map(revise);
        if (notes.some((note, index) => note !== node.notes![index]))
          session.emit({ type: 'node', node: { ...node, notes } });
      }
    }
  }

  async interrupt(id: string): Promise<void> {
    await commands.interrupt(this.require(id));
  }

  /** Name a session, live or stored. False when there is no such session. */
  setLabel(id: string, label: string): boolean {
    const live = this.sessions.get(id);
    if (live) {
      live.emit({ type: 'session', patch: { label } });
      return true;
    }
    const row = storedRow(id);
    if (!row) return false;
    relabel(row, label);
    return true;
  }

  async setModel(id: string, model: string): Promise<void> {
    await commands.setModel(this.require(id), model);
  }

  async setEffort(id: string, effort: string): Promise<void> {
    await commands.setEffort(this.require(id), effort);
  }

  async setMode(id: string, mode: string): Promise<void> {
    await commands.setMode(this.require(id), mode);
  }

  async rewind(id: string, userMessageId: string): Promise<void> {
    await commands.rewind(this.require(id), userMessageId);
  }

  async stopBackground(id: string, taskId: string): Promise<void> {
    await commands.stopBackground(this.require(id), taskId);
  }

  async backgroundOutput(id: string, taskId: string): Promise<string | null> {
    return commands.backgroundOutput(this.require(id), taskId);
  }

  async runUnsandboxed(id: string): Promise<void> {
    const session = this.require(id);
    await session.starting;
    runUnsandboxed(session);
    await session.starting;
  }

  async compact(id: string): Promise<void> {
    await commands.compact(this.require(id));
  }

  /** A sign-in returns the page to open, in the browser rather than here. */
  async mcp(id: string, action: McpAction): Promise<string | null> {
    const mcp = this.require(id).driver?.mcp;
    if (!mcp) throw new Error('This agent has no MCP servers to manage');
    switch (action.kind) {
      case 'refresh':
        await mcp.refresh();
        return null;
      case 'add':
        await mcp.add(action.spec, action.scope);
        return null;
      case 'remove':
        await mcp.remove(action.name, action.scope);
        return null;
      case 'approve':
        await mcp.approve(action.name);
        return null;
      case 'sign-in':
        return mcp.signIn(action.name);
    }
  }

  /**
   * Branch the conversation into a new session under a new id, which the
   * caller opens as a card of its own.
   */
  async fork(id: string): Promise<ChatSnapshot> {
    const source = this.snapshot(id);
    if (!source?.info.agentSessionId) throw new Error('Nothing to fork yet: the agent has not started a conversation');
    const row = storedRow(id);
    const snapshot = await this.start({
      agent: source.info.agent,
      projectPath: source.info.projectPath,
      cwd: source.info.cwd,
      taskId: source.info.taskId,
      worktreePath: row?.worktree_path ?? undefined,
      sandbox: (row && storedSandbox(row)) ?? 'none',
      resume: { agentSessionId: source.info.agentSessionId, fork: true },
    });
    const forked = this.require(snapshot.info.id);
    if (forked.nodes.length === 0) forked.nodes = source.nodes.map((node) => ({ ...node }));
    return forked.snapshot();
  }

  /**
   * Stop the agent and drop the session from memory, keeping its transcript.
   * The agent takes a moment to go, and a start asked for meanwhile waits for it.
   */
  stop(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return Promise.resolve();
    session.stopping ??= this.shutDown(session);
    return session.stopping;
  }

  private async shutDown(session: HostedSession): Promise<void> {
    const id = session.info.id;
    // A start waiting on an agent that never answers settles only once the agent is gone.
    if (!session.driver) for (const proc of session.processes) proc.kill('SIGTERM');
    await session.starting;
    stopLaunchWatch(session);
    session.cancelAsks();
    const driver = session.driver;
    session.driver = null;
    try {
      await driver?.close();
    } catch (error) {
      chatLog.warn('agent did not close cleanly', { id, error: String(error) });
    }
    for (const node of settled(session.nodes)) session.emit({ type: 'node', node });
    session.emit({ type: 'session', patch: { status: 'exited' } });
    session.flush();
    this.sessions.delete(id);
    revokeToken(id);
    this.releaseChatProfile(session);
  }

  /**
   * Chat's profile is written at launch under its folder's name, and every
   * userData has its own folder, so one would be left behind by each. The last
   * session in Chat's sandbox to end removes it while it is still the stub
   * Ouijit wrote.
   */
  private releaseChatProfile(session: HostedSession): void {
    const sandbox = session.info.sandbox;
    if (sandbox?.provider !== 'nono' || sandbox.settings !== homeChatDir()) return;
    for (const other of this.sessions.values()) {
      if (other.info.sandbox?.settings === sandbox.settings) return;
    }
    removeUntouchedProjectProfile(sandbox.settings);
  }

  async trash(id: string): Promise<void> {
    await this.stop(id);
    getChatRepo().trash(id, new Date().toISOString());
  }

  async trashProjectChat(id: string): Promise<void> {
    const info = this.info(id);
    if (info?.role !== 'card' || info.taskId !== null) throw new Error(`Not a project's chat: ${id}`);
    await this.trash(id);
  }

  restoreProjectChat(id: string): void {
    const row = storedRow(id);
    if (!isProjectChat(row) || !row.trashed_at) throw new Error(`No chat ${id} in the trash`);
    getChatRepo().restore(id);
  }

  async discard(id: string): Promise<void> {
    await this.stop(id);
    getChatRepo().delete(id);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.stop(id)));
  }

  /** A session whose agent would not close when asked: its processes go by force, and it is dropped as exited. */
  kill(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    for (const proc of session.processes) proc.kill('SIGKILL');
    session.emit({ type: 'session', patch: { status: 'exited' } });
    session.flush();
    this.sessions.delete(id);
    revokeToken(id);
    this.releaseChatProfile(session);
  }

  /** App-quit: no time to wait for a graceful close. */
  /** Ends every session for good: what their agents report as they go is not heard. */
  killAll(): void {
    this.listeners.clear();
    for (const session of this.sessions.values()) {
      session.flush();
      for (const proc of session.processes) proc.kill('SIGTERM');
      revokeToken(session.info.id);
    }
    const ended = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of ended) this.releaseChatProfile(session);
  }
}

/** A card's chat on its project alone, with no task to go to the trash with. */
export function isProjectChat(row: ChatSessionRow | undefined): row is ChatSessionRow {
  return row?.role === 'card' && row.task_id === null;
}

export const chatHost = new ChatHost();
