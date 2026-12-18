import log from 'electron-log/renderer';
import { OuijitTerminal, resolveTerminalLabel } from '../terminal/terminalReact';
import {
  registerTerminal,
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
import { useChatStore, listenForChatEvents, loadCardChats } from '../../stores/chatStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useProjectStore } from '../../stores/projectStore';
import { generateId } from '../../utils/ids';
import { placementProvider, sameSandbox } from '../../sandbox/types';
import { loadChatSettings } from '../../services/chatSettings';
import { projectTaskOpening } from '../../stores/projectDataStore';
import { listenForHomeChat, useHomeChatStore } from '../../stores/homeChatStore';
import { onResync } from '../../services/serverResync';
import { useAppStore } from '../../stores/appStore';
import { chatTrashed, confirmChatTrash, startHomeChat } from './homeChatActions';
import { UNTITLED_CHAT, taskChatAgent, titleFromMessage, type ChatHookType } from '../../chat/preferences';
import { AGENT_TERMINAL_COMMANDS, stillWorking } from '../../chat/model';
import type {
  ChatAgentId,
  ChatAttachment,
  ChatSessionStatus,
  SequencedChatEvent,
  UserMessageNode,
} from '../../chat/model';
import type { SandboxPlacement, CardLayout, TaskWithWorkspace } from '../../types';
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

function forwardLabel(id: string, event: SequencedChatEvent): void {
  const label = event.event.type === 'session' ? event.event.patch.label : undefined;
  const instance = terminalInstances.get(id);
  if (label && instance?.surface === 'chat' && instance.label !== label) {
    instance.label = label;
    useTerminalStore.getState().updateDisplay(id, { label });
  }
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
      const status = stillWorking(info) ? 'thinking' : cardStatus(info.status);
      // Waiting on an approval is never quiet: it may be the user it waits on.
      if (status && instance?.surface === 'chat')
        instance.setAgentStatus(status, info.quiet === true && info.status === 'idle');
    }
  });
}

/** Start feeding chat events to the store and the cards. Call once at startup. */
export function initChat(): void {
  listenForChatEvents(forwardLabel);
  followSessionStatus();
  listenForWantedChats();
  listenForHomeChat();
  void applyChatSettings().catch(() => {});
  onResync(applyChatSettings);
}

export async function applyChatSettings(): Promise<void> {
  const { enabled, taskAgent } = await loadChatSettings();
  useHomeChatStore.getState().setTaskAgent(taskAgent);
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
  initialUiState?: CardLayout;
  /** The task `taskId` names, already read. */
  task?: TaskWithWorkspace | null;
  /** Show a stored chat's transcript, and start its agent only once the card is on screen. */
  dormant?: boolean;
  /** Already running in ouid: shown as it is now, its agent's start not waited for. */
  live?: boolean;
}

const dormant = new Map<string, () => Promise<boolean>>();

/** A chat on a card in the sidebar, its agent not yet started, is started when something it follows has news for it. */
export function listenForWantedChats(): () => void {
  return window.api.chat.onWanted((id) => void wakeDormantChat(id));
}

export async function wakeDormantChat(id: string): Promise<void> {
  const start = dormant.get(id);
  if (!start) return;
  dormant.delete(id);
  if (!terminalInstances.has(id)) return;
  const session = useChatStore.getState().sessions[id];
  if (session) useChatStore.getState().adopt({ ...session, info: { ...session.info, status: 'starting' } });
  await start();
}

/** A chat card's agent started again on its own conversation, in the card already open. */
export async function startCardChat(id: string): Promise<void> {
  if (dormant.has(id)) return wakeDormantChat(id);
  const term = terminalInstances.get(id);
  if (!term) return;
  const snapshot = await window.api.chat.start({
    id,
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
  const provider = placementProvider(sandbox);
  const asked = typeof sandbox === 'object' ? sandbox : provider && { provider, settings: projectPath };
  return latest && sameSandbox(latest.info.sandbox, asked) ? { id: latest.info.id, agent: latest.info.agent } : null;
}

/** Open a chat card. Resolves false when the agent could not be started at all, or a dormant chat has nothing stored. */
export async function addChatCard(projectPath: string, options: AddChatCardOptions = {}): Promise<boolean> {
  if (options.id) dormant.delete(options.id);
  const stored = options.id ? await window.api.chat.snapshot(options.id) : null;
  if (options.dormant && !stored) return false;
  const opening = await projectTaskOpening(projectPath);
  let task: TaskWithWorkspace | null = null;
  if (options.task !== undefined) task = options.task;
  else if (options.taskId != null) task = await window.api.task.getByNumber(projectPath, options.taskId);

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
  const term = new OuijitTerminal({
    ptyId: id,
    projectPath,
    label,
    sandbox,
    taskId: options.taskId ?? null,
    taskPrompt: task?.prompt,
    worktreePath: options.worktree?.path,
    worktreeBranch: options.worktree?.branch,
    mergeTarget: task?.mergeTarget,
    surface: 'chat',
    chatAgent: agent,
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
  if (options.initialUiState) await applyInitialUiState(term, options.initialUiState);

  const start = async (eager: boolean): Promise<boolean> => {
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
        eager,
        ...(options.model && { model: options.model }),
      });
    } catch (error) {
      chatLog.error('chat failed to start', { error: String(error) });
      useProjectStore.getState().addToast(`Chat failed to start: ${String(error)}`, 'error');
      return false;
    }
    useChatStore.getState().adopt(started);
    term.sandbox = started.info.sandbox ?? undefined;
    void loadCardChats(projectPath);
    return true;
  };
  if (options.dormant && stored) {
    useChatStore.getState().adopt(stored);
    dormant.set(id, () => start(true));
    return true;
  }
  term.setAgentStatus('ready');
  if (options.live && stored) {
    useChatStore.getState().adopt(stored);
    void start(false);
    return true;
  }
  if (!(await start(false))) return false;
  await runOnCard(term, options.setup, options.firstPrompt);
  return true;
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
  card: Omit<AddChatCardOptions, 'id' | 'setup' | 'firstPrompt' | 'resumeLatest' | 'dormant'>,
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
  const command = term?.chatAgent ? AGENT_TERMINAL_COMMANDS[term.chatAgent] : undefined;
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
  const asked = useChatStore
    .getState()
    .sessions[id]?.nodes.find((node): node is UserMessageNode => node.kind === 'user_message' && !node.wake);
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

/** Put the cards of chat sessions still running in the main process back, after a window reload. */
export async function reconnectChatSessions(scope?: ReconnectScope): Promise<void> {
  const [live, cards] = await Promise.all([window.api.chat.listLive(), window.api.cards.states()]);
  const liveIds = new Set(live.map((info) => info.id));
  // A card whose agent is not running: its transcript, the agent started once it is shown.
  const stopped = await Promise.all(
    Object.entries(cards)
      .filter(([id, card]) => card.chat && !liveIds.has(id) && !terminalInstances.has(id))
      .map(async ([id]) => (await window.api.chat.snapshot(id).catch(() => null))?.info),
  );
  const reconnecting = [
    ...live.filter((info) => info.role !== 'home').map((info) => ({ info, live: true })),
    ...stopped.flatMap((info) => (info ? [{ info, live: false }] : [])),
  ].filter(({ info }) => inScope(scope, info.projectPath) && !terminalInstances.has(info.id));
  if (reconnecting.length === 0) return;

  await restoreTerminalsOnce(
    reconnecting.map(({ info }) => info.id),
    async (claimed) => {
      const ids = new Set(claimed);
      const claimedChats = reconnecting.filter(({ info }) => ids.has(info.id));
      const tasks = await tasksOf(claimedChats.map(({ info }) => info));
      await Promise.all(
        claimedChats.map(async ({ info, live }) => {
          const ui = cards[info.id]?.ui;
          try {
            const ok = await addChatCard(info.projectPath, {
              id: info.id,
              agent: info.agent,
              taskId: info.taskId ?? undefined,
              task: info.taskId != null ? (tasks.get(info.projectPath)?.get(info.taskId) ?? null) : undefined,
              worktree: info.worktreePath ? { path: info.worktreePath, branch: '' } : undefined,
              sandbox: info.sandbox ?? undefined,
              ...(live && info.label && { label: info.label }),
              ...(ui && { initialUiState: ui }),
              background: true,
              ...(live ? { live: true } : { dormant: true }),
            });
            if (!ok && live) chatLog.warn('could not reconnect chat card', { id: info.id });
          } catch (error) {
            chatLog.warn('could not reconnect chat card', { id: info.id, error: String(error) });
          }
        }),
      );
    },
  );
  useTerminalStore.getState().restoreOrder(
    byRecency(
      cards,
      reconnecting.map(({ info }) => info.id),
    ),
  );
}
