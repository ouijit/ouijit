import log from 'electron-log/renderer';
import { OuijitTerminal, resolveTerminalLabel } from '../terminal/terminalReact';
import {
  registerTerminal,
  registerTerminals,
  spawnRunner,
  applyInitialUiState,
  addProjectTerminal,
  closeProjectTerminal,
  inScope,
  tasksOf,
  type ReconnectScope,
} from '../terminal/terminalActions';
import { byRecency } from '../terminal/cardState';
import { restoreTerminalsOnce, terminalInstances } from '../terminal/terminalRegistry';
import type { RegisteredTerminal } from '../terminal/terminalTypes';
import { useChatStore, listenForChatEvents, loadCardChats, readTranscript } from '../../stores/chatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useProjectStore } from '../../stores/projectStore';
import { generateId } from '../../utils/ids';
import { withinSandbox } from '../../sandbox/agentAccess';
import { placementProvider } from '../../sandbox/types';
import { loadChatSettings } from '../../services/chatSettings';
import { projectTaskOpening } from '../../stores/projectDataStore';
import { listenForHomeChat, useHomeChatStore } from '../../stores/homeChatStore';
import { onResync } from '../../services/serverResync';
import { useAppStore } from '../../stores/appStore';
import { chatTrashed, confirmChatTrash, startHomeChat } from './homeChatActions';
import { UNTITLED_CHAT, taskChatAgent, titleFromMessage, type ChatHookType } from '../../chat/preferences';
import { namedAgent } from '../../agents/registry';
import { stillWorking } from '../../chat/model';
import type {
  ChatAgentId,
  ChatAttachment,
  ChatSessionInfo,
  ChatSessionStatus,
  SequencedChatEvent,
  UserMessageNode,
} from '../../chat/model';
import type { SandboxPlacement, TaskWithWorkspace } from '../../types';
import type { ChatDelivery } from '../../chat/startOptions';

const chatLog = log.scope('chatActions');

/** A chat's status, as the card's status dot reads it: waiting on a person counts as ready for one. */
function cardStatus(status: ChatSessionStatus): 'thinking' | 'ready' | 'error' | null {
  switch (status) {
    case 'running':
      return 'thinking';
    case 'idle':
    case 'awaiting':
      return 'ready';
    case 'error':
      return 'error';
    default:
      return null;
  }
}

function cardStatusOf(info: ChatSessionInfo): 'thinking' | 'ready' | 'error' | null {
  return stillWorking(info) ? 'thinking' : cardStatus(info.status);
}

/** The last event each chat sounded for, so the same turn end delivered twice sounds once. */
const sounded = new Map<string, number>();

/**
 * Only a live event sounds: a snapshot, a resync's replay or a reconnect sets
 * the card's status through the store, quietly, since what it reports already
 * happened.
 */
function forwardEvent(id: string, event: SequencedChatEvent, before: ChatSessionInfo | undefined): void {
  const instance = terminalInstances.get(id);
  if (instance?.surface !== 'chat' || event.event.type !== 'session') return;
  const { label } = event.event.patch;
  if (label && instance.label !== label) {
    instance.label = label;
    useTerminalStore.getState().updateDisplay(id, { label });
  }
  const after = useChatStore.getState().sessions[id]?.info;
  if (!before || !after || after === before) return;
  // Waiting on an approval is never quiet: it may be the user it waits on.
  const quiet = after.quiet === true && after.status === 'idle';
  if (quiet || cardStatusOf(after) !== 'ready' || cardStatusOf(before) === 'ready') return;
  if (sounded.get(id) === event.seq) return;
  sounded.set(id, event.seq);
  instance.announceReady();
}

/**
 * A card reads as working until its turn and the work it left in the background
 * have both ended. It follows the store rather than the events, because a
 * snapshot sets the store too: a card opened on a chat already mid-turn, as a
 * machine's are when it connects, never gets an event saying so.
 */
function followSessionStatus(): void {
  useChatStore.subscribe((state, prev) => {
    for (const [id, { info }] of Object.entries(state.sessions)) {
      if (info === prev.sessions[id]?.info) continue;
      const instance = terminalInstances.get(id);
      const status = cardStatusOf(info);
      if (status && instance?.surface === 'chat') instance.setAgentStatus(status, true);
    }
  });
}

/** Start feeding chat events to the store and the cards. Call once at startup. */
export function initChat(): void {
  listenForChatEvents(forwardEvent);
  followSessionStatus();
  listenForWantedChats();
  listenForHomeChat();
  void applyChatSettings().catch(() => {});
  onResync(applyChatSettings);
}

export async function applyChatSettings(): Promise<void> {
  const { enabled, taskAgent, sendKey } = await loadChatSettings();
  useHomeChatStore.getState().setTaskAgent(taskAgent);
  useHomeChatStore.getState().setSendKey(sendKey);
  await setChatEnabled(enabled);
}

/** Turn chat on or off for the app: Chat starts or stops, and its page and sidebar group come and go. */
export async function setChatEnabled(enabled: boolean): Promise<void> {
  useHomeChatStore.getState().setEnabled(enabled);
  if (enabled) {
    await startHomeChat();
    return;
  }
  if (useAppStore.getState().selection.kind === 'chat') useAppStore.getState().select({ kind: 'none' });
  const { currentId } = useHomeChatStore.getState();
  if (currentId) await window.api.chat.stop(currentId).catch(() => {});
}

export interface SetupCommand {
  name: string;
  command: string;
  hookType: ChatHookType;
  sandbox?: SandboxPlacement;
}

export interface AddChatCardOptions {
  /** The card and session id. A stored session under it resumes. */
  id?: string;
  agent?: ChatAgentId;
  worktree?: { path: string; branch: string };
  taskId?: number;
  /** A stored session keeps its own. */
  sandbox?: SandboxPlacement;
  label?: string;
  background?: boolean;
  replaceLoadingId?: string;
  /** Run before the first prompt goes out, in a runner panel on the card. */
  setup?: SetupCommand;
  /** Sent as the first message. */
  firstPrompt?: string;
  /** Chosen before the first message goes; one the agent does not have fails its start. */
  model?: string;
  /** Pick up the task's most recent chat rather than starting a new one. */
  resumeLatest?: boolean;
}

const dormant = new Map<string, () => Promise<unknown>>();

/** A chat on a card in the sidebar, its agent not yet started, is started when something it follows has news for it. */
export function listenForWantedChats(): () => void {
  return window.api.chat.onWanted((id) => void wakeDormantChat(id));
}

export async function wakeDormantChat(id: string): Promise<void> {
  const start = dormant.get(id);
  if (!start) return;
  dormant.delete(id);
  if (!terminalInstances.has(id)) return;
  useChatStore.getState().patchInfo(id, { status: 'starting' });
  await start();
}

/** A chat card's agent started again on its own conversation, in the card already open. */
export async function startCardChat(id: string): Promise<void> {
  if (dormant.has(id)) return wakeDormantChat(id);
  const term = terminalInstances.get(id);
  if (term) await startOnCard(term);
}

async function startOnCard(term: RegisteredTerminal): Promise<void> {
  const snapshot = await window.api.chat.start({
    id: term.ptyId,
    agent: term.chatAgent ?? 'claude',
    projectPath: term.projectPath,
    cwd: term.worktreePath ?? term.projectPath,
    taskId: term.taskId,
    worktreePath: term.worktreePath,
    sandbox: term.sandbox,
    eager: true,
  });
  useChatStore.getState().adopt(snapshot);
}

/**
 * A chat whose agent has not taken a turn yet, on another agent instead. What
 * was sent meanwhile goes to the new one once it starts.
 */
export async function switchChatAgent(id: string, agent: ChatAgentId): Promise<void> {
  const term = terminalInstances.get(id);
  if (!term) return;
  try {
    await window.api.chat.stop(id);
    term.chatAgent = agent;
    const snapshot = await window.api.chat.start({
      id,
      agent,
      projectPath: term.projectPath,
      cwd: term.worktreePath ?? term.projectPath,
      taskId: term.taskId,
      worktreePath: term.worktreePath,
      sandbox: term.sandbox,
      eager: true,
      reconfigure: true,
    });
    term.sandbox = snapshot.info.sandbox ?? undefined;
    useChatStore.getState().adopt(snapshot);
  } catch (error) {
    useProjectStore.getState().addToast(String(error instanceof Error ? error.message : error), 'error');
  }
}

/**
 * The chat a task picks back up where it is reopened in `sandbox`: its latest,
 * unless that started somewhere else, since a conversation stays where it started.
 */
export async function resumableChat(
  projectPath: string,
  taskId: number,
  sandbox: SandboxPlacement | undefined,
): Promise<{ id: string; agent: ChatAgentId } | null> {
  const latest = await window.api.chat.latestForTask(projectPath, taskId);
  return latest && runsIn(latest.info, projectPath, sandbox) ? { id: latest.info.id, agent: latest.info.agent } : null;
}

/** The task's running chat with nothing sent to it yet, where a new one would run. */
export async function emptyTaskChat(
  projectPath: string,
  taskId: number,
  sandbox: SandboxPlacement | undefined,
): Promise<{ id: string; agent: ChatAgentId } | null> {
  const empty = await window.api.chat.emptyForTask(projectPath, taskId);
  return empty && runsIn(empty, projectPath, sandbox) ? { id: empty.id, agent: empty.agent } : null;
}

function runsIn(info: ChatSessionInfo, projectPath: string, sandbox: SandboxPlacement | undefined): boolean {
  const provider = placementProvider(sandbox);
  return withinSandbox(
    info.sandbox,
    typeof sandbox === 'object' ? sandbox : provider && { provider, settings: projectPath },
  );
}

/** Open a chat card, resolving once its session exists, before its agent has launched. False when there is no session. */
export async function addChatCard(projectPath: string, options: AddChatCardOptions = {}): Promise<boolean> {
  if (options.id) dormant.delete(options.id);
  const stored = options.id ? await window.api.chat.snapshot(options.id) : null;
  const opening = await projectTaskOpening(projectPath);
  let task: TaskWithWorkspace | null = null;
  if (options.taskId != null) {
    task = await window.api.task.getByNumber(projectPath, options.taskId);
    if (!task) return false;
  }

  let id = options.id;
  let agent = options.agent ?? taskChatAgent(opening, await loadChatSettings());
  const provider = placementProvider(options.sandbox);
  const sandbox = provider ? options.sandbox : undefined;
  if (!id && options.resumeLatest && options.taskId != null) {
    const latest = await resumableChat(projectPath, options.taskId, sandbox);
    if (latest) {
      id = latest.id;
      agent = latest.agent;
    }
  }
  id ??= generateId('pty');

  const label =
    options.label ?? stored?.info.label ?? resolveTerminalLabel(task?.name, options.worktree?.branch, undefined);
  const term = chatTerminal(id, projectPath, {
    label,
    sandbox,
    taskId: options.taskId ?? null,
    task,
    worktree: options.worktree,
    agent,
  });
  registerTerminal(
    term,
    projectPath,
    {
      label,
      sandboxProvider: provider,
      taskId: options.taskId ?? null,
      worktreeBranch: options.worktree?.branch ?? null,
      surface: 'chat',
    },
    options.background,
    options.replaceLoadingId,
  );
  term.bindChat(id);

  term.setAgentStatus('ready');
  let started: Awaited<ReturnType<typeof window.api.chat.start>>;
  try {
    started = await window.api.chat.start({
      id,
      agent,
      projectPath,
      cwd: options.worktree?.path ?? projectPath,
      taskId: options.taskId ?? null,
      worktreePath: options.worktree?.path,
      sandbox,
      label,
      ...(options.model && { model: options.model }),
      eager: true,
    });
  } catch (error) {
    chatFailedToStart(error);
    return false;
  }
  useChatStore.getState().adopt(started);
  term.sandbox = started.info.sandbox ?? undefined;
  void loadCardChats(projectPath);
  // A launch that fails reaches the card as the session's status, not here.
  void runOnCard(term, options.setup, options.firstPrompt);
  return true;
}

function chatFailedToStart(error: unknown): void {
  chatLog.error('chat failed to start', { error: String(error) });
  useProjectStore.getState().addToast(`Chat failed to start: ${String(error)}`, 'error');
}

function chatTerminal(
  id: string,
  projectPath: string,
  card: {
    label: string;
    sandbox: SandboxPlacement | undefined;
    taskId: number | null;
    task: TaskWithWorkspace | null;
    worktree: { path: string; branch: string } | undefined;
    agent: ChatAgentId;
  },
): OuijitTerminal {
  return new OuijitTerminal({
    ptyId: id,
    projectPath,
    label: card.label,
    sandbox: card.sandbox,
    taskId: card.taskId,
    taskPrompt: card.task?.prompt,
    worktreePath: card.worktree?.path,
    worktreeBranch: card.worktree?.branch,
    mergeTarget: card.task?.mergeTarget,
    surface: 'chat',
    chatAgent: card.agent,
  });
}

async function runOnCard(term: RegisteredTerminal, setup: SetupCommand | undefined, prompt: string | undefined) {
  const message = prompt?.trim();
  if (setup?.command.trim()) {
    void runSetupThenPrompt(term, setup, message);
  } else if (message) {
    await sendChat(term.ptyId, message);
  }
}

/**
 * A chat hook run on a task's chat `chat`: on its card where that is open, its
 * agent started again if it has stopped, or on its card reopened. With no chat,
 * on a new one, which the message starts. Resolves the card's id, or null when
 * no chat could be started.
 */
export async function runOnTaskChat(
  projectPath: string,
  chat: { id: string; agent: ChatAgentId } | null,
  card: Omit<AddChatCardOptions, 'id' | 'setup' | 'firstPrompt' | 'resumeLatest'>,
  hook: { setup?: SetupCommand; message?: string },
): Promise<string | null> {
  const open = chat && terminalInstances.get(chat.id);
  if (chat && open?.surface === 'chat') {
    const status = useChatStore.getState().sessions[chat.id]?.info.status;
    if (!status || status === 'exited' || status === 'error') await startCardChat(chat.id);
    if (card.model) await window.api.chat.setModel(chat.id, card.model);
    await runOnCard(open, hook.setup, hook.message);
    return chat.id;
  }
  const id = chat?.id ?? generateId('pty');
  const opened = await addChatCard(projectPath, {
    ...card,
    id,
    ...(chat && { agent: chat.agent }),
    setup: hook.setup,
    firstPrompt: hook.message,
  });
  return opened ? id : null;
}

/** A hook's script runs in a runner panel beside the chat, and its message waits for it to succeed. */
async function runSetupThenPrompt(
  term: RegisteredTerminal,
  setup: SetupCommand,
  firstPrompt: string | undefined,
): Promise<void> {
  const id = term.ptyId;
  const held = { text: firstPrompt ?? '', hookType: setup.hookType };
  if (firstPrompt) useChatStore.getState().setSetup(id, { ...held, status: 'running' });
  const panelId = term.addRunnerPanel(
    {
      name: setup.name,
      command: setup.command,
      source: 'hook',
      sandbox: setup.sandbox,
    },
    true,
  );
  term.updatePanel(panelId, { hookType: setup.hookType });
  term.setPanelFullWidth(false);
  await spawnRunner(id, panelId);
  const status = await new Promise<'success' | 'error'>((resolve) => {
    const read = () => {
      const panel = useTerminalStore.getState().displayStates[id]?.panels.find((p) => p.id === panelId);
      if (!panel) return 'error';
      return panel.kind === 'runner' && (panel.status === 'success' || panel.status === 'error') ? panel.status : null;
    };
    const now = read();
    if (now) return resolve(now);
    const stop = useTerminalStore.subscribe(() => {
      const next = read();
      if (next) {
        stop();
        resolve(next);
      }
    });
  });
  if (!firstPrompt) return;
  if (status === 'success') {
    useChatStore.getState().setSetup(id, null);
    await sendChat(id, firstPrompt);
  } else {
    useChatStore.getState().setSetup(id, { ...held, status: 'failed' });
  }
}

export async function sendHeldPrompt(id: string): Promise<void> {
  const held = useChatStore.getState().setup[id];
  if (!held) return;
  useChatStore.getState().setSetup(id, null);
  await sendChat(id, held.text);
}

export async function sendChat(
  id: string,
  text: string,
  attachments: ChatAttachment[] = [],
  delivery: ChatDelivery = 'auto',
  typed = false,
): Promise<boolean> {
  try {
    await window.api.chat.prompt(id, { text, attachments, typed }, delivery);
    return true;
  } catch (error) {
    useProjectStore.getState().addToast(String(error instanceof Error ? error.message : error), 'error');
    return false;
  }
}

/**
 * A terminal on the chat's task running its agent's own UI, for a command only
 * that UI has. It starts a conversation of its own; the chat's stays the chat's.
 */
export async function openAgentTerminal(id: string): Promise<void> {
  const term = terminalInstances.get(id);
  const command = term?.chatAgent ? namedAgent(term.chatAgent)?.command : undefined;
  if (!term || !command) return;
  await addProjectTerminal(
    term.projectPath,
    { name: command, command, source: 'custom', priority: 0 },
    {
      existingWorktree: term.worktreePath
        ? { path: term.worktreePath, branch: term.worktreeBranch ?? '', createdAt: '' }
        : undefined,
      taskId: term.taskId ?? undefined,
      sandbox: term.sandbox,
      label: term.label,
    },
  );
}

/** To the trash from its card, confirmed first when it holds a conversation, and undoable for a few seconds after. */
export async function trashProjectChat(id: string): Promise<void> {
  const term = terminalInstances.get(id);
  if (!term) return;
  const { projectPath } = term;
  await readTranscript(id);
  const asked = useChatStore
    .getState()
    .sessions[id]?.nodes?.find((node): node is UserMessageNode => node.kind === 'user_message' && !node.wake);
  if (asked) {
    const title = term.label && term.label !== UNTITLED_CHAT ? term.label : titleFromMessage(asked.text);
    if (!(await confirmChatTrash(title))) return;
  }
  try {
    await window.api.chat.trash(id);
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
    return;
  }
  closeProjectTerminal(id);
  useChatStore.getState().forget(id);
  chatTrashed(() => void restoreProjectChat(projectPath, id));
}

export async function restoreProjectChat(projectPath: string, id: string): Promise<void> {
  try {
    await window.api.chat.restore(id);
  } catch (error) {
    useProjectStore.getState().addToast(String(error), 'error');
  }
  await loadCardChats(projectPath);
}

/**
 * Put back the cards of chats ouid has: running ones, and stored ones whose
 * card stayed open, their agents left for when they are shown. Each card's
 * transcript is read once it is on screen.
 */
export async function reconnectChatSessions(scope?: ReconnectScope): Promise<void> {
  const [chats, cards] = await Promise.all([window.api.chat.listCards(), window.api.cards.states()]);
  const reconnecting = chats.filter(({ info }) => inScope(scope, info.projectPath) && !terminalInstances.has(info.id));
  if (reconnecting.length === 0) return;

  await restoreTerminalsOnce(
    reconnecting.map(({ info }) => info.id),
    async (claimed) => {
      const ids = new Set(claimed);
      const claimedChats = reconnecting.filter(({ info }) => ids.has(info.id));
      const tasks = await tasksOf(claimedChats.map(({ info }) => info));
      const reconnected = new Map<string, { term: OuijitTerminal; info: ChatSessionInfo; live: boolean }>();
      await Promise.all(
        claimedChats.map(async ({ info, live }) => {
          try {
            const task = info.taskId != null ? (tasks.get(info.projectPath)?.get(info.taskId) ?? null) : null;
            const sandbox = placementProvider(info.sandbox ?? undefined) ? (info.sandbox ?? undefined) : undefined;
            const term = chatTerminal(info.id, info.projectPath, {
              label: info.label ?? resolveTerminalLabel(task?.name, '', undefined),
              sandbox,
              taskId: info.taskId,
              task,
              worktree: info.worktreePath ? { path: info.worktreePath, branch: '' } : undefined,
              agent: info.agent,
            });
            const ui = cards[info.id]?.ui;
            if (ui) await applyInitialUiState(term, ui);
            reconnected.set(info.id, { term, info, live });
          } catch (error) {
            chatLog.warn('could not reconnect chat card', { id: info.id, error: String(error) });
          }
        }),
      );
      const ordered = byRecency(cards, [...reconnected.keys()]).map((id) => reconnected.get(id)!);
      for (const { term } of ordered) term.bindChat(term.ptyId);
      registerTerminals(
        ordered.map(({ term }) => term),
        /* background */ true,
      );
      for (const { term, live } of ordered) {
        if (live) term.setAgentStatus('ready', true);
        else dormant.set(term.ptyId, () => startOnCard(term).catch(chatFailedToStart));
      }
      useChatStore.getState().know(ordered.map(({ info }) => info));
      for (const projectPath of new Set(ordered.map(({ info }) => info.projectPath))) void loadCardChats(projectPath);
    },
  );
  useTerminalStore.getState().restoreOrder(
    byRecency(
      cards,
      reconnecting.map(({ info }) => info.id),
    ),
  );
}
