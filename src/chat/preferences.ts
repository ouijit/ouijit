import { CHAT_AGENT_IDS, namedAgent } from '../agents/registry';
import { isChatAgentId, type ChatAgentId, type WakeNote } from './model';
import { isSandboxProviderId, type SandboxProviderId } from '../sandbox/types';
import { DEFAULT_HOME_CHAT_INSTRUCTIONS } from './homeChatInstructions';

export const CHAT_AGENT_LABELS = Object.fromEntries(
  CHAT_AGENT_IDS.map((id) => [id, namedAgent(id)?.label ?? 'ACP agent']),
) as Record<ChatAgentId, string>;

/** globalSettings keys for the app-level chat preferences. Leaf module, shared by main and renderer. */
export const CHAT_SETTING_KEYS = {
  enabled: 'chat:enabled',
  piApprovals: 'chat:piApprovals',
  acpCommand: 'chat:acpCommand',
  taskAgent: 'chat:taskAgent',
  sendKey: 'chat:sendKey',
} as const;

/** What sends a message from a chat's composer. Shift+Enter adds a line under either. */
export type ChatSendKey = 'enter' | 'mod-enter';

export type TaskSurface = 'terminal' | 'chat';

export interface ChatSettings {
  /** Off by default: Chat itself, and tasks opening as a chat. */
  enabled: boolean;
  piApprovals: boolean;
  acpCommand: string;
  /** What a task chat runs where its project does not choose. */
  taskAgent: ChatAgentId;
  sendKey: ChatSendKey;
}

export const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  enabled: false,
  piApprovals: false,
  acpCommand: '',
  taskAgent: 'claude',
  sendKey: 'enter',
};

export function parseChatSettings(read: (key: string) => string | undefined | null): ChatSettings {
  const taskAgent = read(CHAT_SETTING_KEYS.taskAgent);
  return {
    enabled: read(CHAT_SETTING_KEYS.enabled) === '1',
    piApprovals: read(CHAT_SETTING_KEYS.piApprovals) === '1',
    acpCommand: read(CHAT_SETTING_KEYS.acpCommand) ?? '',
    taskAgent: isChatAgentId(taskAgent) ? taskAgent : DEFAULT_CHAT_SETTINGS.taskAgent,
    sendKey: read(CHAT_SETTING_KEYS.sendKey) === 'mod-enter' ? 'mod-enter' : DEFAULT_CHAT_SETTINGS.sendKey,
  };
}

export const CHAT_HOOK_TYPES = ['start', 'continue', 'review', 'done'] as const;
export type ChatHookType = (typeof CHAT_HOOK_TYPES)[number];

export const CHAT_HOOK_LABELS: Record<ChatHookType, string> = {
  start: 'Start',
  continue: 'Continue',
  review: 'Review',
  done: 'Done',
};

/** What a move does to a task that opened as a chat: a script in a runner on its card, then a message to its chat. */
export interface ChatHook {
  script: string;
  /** Always empty for done, which closes the task's chats. */
  message: string;
  /** Where the script runs, and any chat the hook opens; unset follows the project default. */
  sandbox?: SandboxProviderId;
}

export type ChatHooks = Record<ChatHookType, ChatHook>;

export function isChatHookType(value: unknown): value is ChatHookType {
  return CHAT_HOOK_TYPES.includes(value as ChatHookType);
}

export interface TaskOpening {
  surface: TaskSurface;
  /** Null follows the app's task agent. */
  agent: ChatAgentId | null;
  chatHooks: ChatHooks;
}

const NO_CHAT_HOOK: ChatHook = { script: '', message: '' };

export const DEFAULT_TASK_OPENING: TaskOpening = {
  surface: 'chat',
  agent: null,
  chatHooks: {
    start: { script: '', message: '$OUIJIT_TASK_DESCRIPTION' },
    continue: NO_CHAT_HOOK,
    review: NO_CHAT_HOOK,
    done: NO_CHAT_HOOK,
  },
};

/** globalSettings key holding a project's TaskOpening, as JSON. */
export function taskOpeningKey(projectPath: string): string {
  return `chat:taskStart:${projectPath}`;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

export function parseTaskOpening(raw: string | null | undefined): TaskOpening {
  let stored: Record<string, unknown> = {};
  try {
    stored = record(raw ? JSON.parse(raw) : {});
  } catch {
    // A value that will not parse reads as nothing stored.
  }
  const hooks = record(stored.chatHooks);
  const legacy = !stored.chatHooks && ('setup' in stored || 'firstMessage' in stored);
  if (legacy) hooks.start = { script: stored.setup, message: stored.firstMessage };
  // Before the app had a task agent, every save wrote one, Claude unless picked otherwise.
  const agent = isChatAgentId(stored.agent) && !(legacy && stored.agent === 'claude') ? stored.agent : null;
  const text = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback);
  const chatHooks = Object.fromEntries(
    CHAT_HOOK_TYPES.map((type) => {
      const hook = record(hooks[type]);
      const fallback = DEFAULT_TASK_OPENING.chatHooks[type];
      return [
        type,
        {
          script: text(hook.script, fallback.script),
          message: type === 'done' ? '' : text(hook.message, fallback.message),
          ...(isSandboxProviderId(hook.sandbox) && { sandbox: hook.sandbox }),
        },
      ];
    }),
  ) as ChatHooks;
  return {
    surface: stored.surface === 'terminal' ? 'terminal' : 'chat',
    agent,
    chatHooks,
  };
}

export function taskChatAgent(opening: Pick<TaskOpening, 'agent'>, settings: Pick<ChatSettings, 'taskAgent'>) {
  return opening.agent ?? settings.taskAgent;
}

/** Readable in logs and the database; what makes a session one of Chat's is its role, not this. */
export const HOME_CHAT_ID_PREFIX = 'home-';

export const HOME_CHAT_SETTING_KEYS = {
  agent: 'homeChat:agent',
  sandbox: 'homeChat:sandbox',
  instructions: 'homeChat:userInstructions',
  wake: 'homeChat:wake',
  current: 'homeChat:current',
  /** A JSON array of conversation ids, in pin order. */
  pinned: 'homeChat:pinned',
} as const;

/** The panels open beside one of Chat's conversations, as the window last left them. */
export function homeChatPanelsKey(id: string): string {
  return `homeChat:panels:${id}`;
}

/** A chat with no task, until its first message names it. */
export const UNTITLED_CHAT = 'New chat';

/** A chat is named from its first message, so one still untitled has nothing in it yet. */
export function isUntitledChat(label: string | undefined): boolean {
  return !label || label === UNTITLED_CHAT;
}

/** A conversation's title, until renamed: the start of what it was asked first. */
export function titleFromMessage(text: string): string {
  const line = text
    .split('\n')
    .map((l) => l.replace(/^[\s#>*`-]+/, '').trim())
    .find(Boolean);
  if (!line) return UNTITLED_CHAT;
  const flat = line.replace(/\s+/g, ' ').replace(/[`*_]/g, '');
  if (flat.length <= 42) return flat;
  const cut = flat.slice(0, 42);
  const at = cut.lastIndexOf(' ');
  return `${(at > 20 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

export interface HomeChatSummary {
  id: string;
  title: string;
  createdAt: string;
  /** When its last turn began, or it started if none has: what the list is ordered by. */
  activeAt: number;
  /** In a turn, or with work it left running in the background. */
  working: boolean;
}

/** A task, as news about it is routed: to the chat that follows it. */
export interface TaskRef {
  projectPath: string;
  taskNumber: number;
}

export interface HomeChatState {
  currentId: string;
  chats: HomeChatSummary[];
  pinnedIds: string[];
  /** What each chat follows, by its id: any chat, not only Chat's conversations. */
  following: Record<string, FollowedRef[]>;
}

/** A task followed, or a chat with no task, which is followed as itself. */
export type FollowedRef = TaskRef | { chat: string; projectPath: string; label: string };

export const taskKey = (projectPath: string, taskNumber: number) => `${projectPath}#${taskNumber}`;

export const automationKey = (id: string) => `automation:${id}`;

/** A standalone automation pinned to the band, by its folder, which names its machine. */
export const automationPin = (folder: string) => `automation:${folder}`;

export function automationOfPin(pin: string): string | null {
  return pin.startsWith('automation:/') || pin.startsWith('automation:ssh://') ? pin.slice('automation:'.length) : null;
}

export function automationOfKey(key: string): string | null {
  return key.startsWith('automation:') ? key.slice('automation:'.length) : null;
}

/** The task a `taskKey` names; null for anything else followed, such as a chat with no task. */
export function taskOfKey(key: string): TaskRef | null {
  const at = key.lastIndexOf('#');
  const taskNumber = at === -1 ? NaN : Number(key.slice(at + 1));
  return Number.isInteger(taskNumber) ? { projectPath: key.slice(0, at), taskNumber } : null;
}

export const WAKE_EVENTS = ['turnEnded', 'asked', 'taskMoved', 'hookFailed'] as const;
export type WakeEvent = (typeof WAKE_EVENTS)[number];

/** What a follower is told about `subject`, sent to every machine that might be following it there. */
export interface FollowerNews {
  kind: WakeEvent | null;
  text: string;
  note: WakeNote;
  subject: string;
  /** Counts up within one ouid's run, so news a machine fetches on connecting is not told twice. */
  seq: number;
}

export const WAKE_EVENT_LABELS: Record<WakeEvent, string> = {
  turnEnded: 'Wake when a worker finishes a turn',
  asked: 'Wake when a worker waits on an approval',
  taskMoved: 'Wake when a task changes column',
  hookFailed: 'Wake when a hook fails',
};

export interface HomeChatSettings {
  agent: ChatAgentId;
  sandbox: SandboxProviderId;
  instructions: string;
  /** What arrives in the chat as a message without the user asking. */
  wake: Record<WakeEvent, boolean>;
}

export const DEFAULT_HOME_CHAT_SETTINGS: HomeChatSettings = {
  agent: 'claude',
  sandbox: 'none',
  instructions: DEFAULT_HOME_CHAT_INSTRUCTIONS,
  wake: { turnEnded: true, asked: true, taskMoved: true, hookFailed: true },
};

export function parseHomeChatSettings(read: (key: string) => string | undefined | null): HomeChatSettings {
  const agent = read(HOME_CHAT_SETTING_KEYS.agent);
  const sandbox = read(HOME_CHAT_SETTING_KEYS.sandbox);
  const wake = { ...DEFAULT_HOME_CHAT_SETTINGS.wake };
  const storedWake = read(HOME_CHAT_SETTING_KEYS.wake);
  if (storedWake) {
    try {
      const parsed = JSON.parse(storedWake) as Partial<Record<WakeEvent, unknown>>;
      for (const event of WAKE_EVENTS) if (typeof parsed[event] === 'boolean') wake[event] = parsed[event];
    } catch {
      /* the defaults */
    }
  }
  return {
    agent: isChatAgentId(agent) ? agent : DEFAULT_HOME_CHAT_SETTINGS.agent,
    sandbox: isSandboxProviderId(sandbox) ? sandbox : DEFAULT_HOME_CHAT_SETTINGS.sandbox,
    instructions: read(HOME_CHAT_SETTING_KEYS.instructions) ?? DEFAULT_HOME_CHAT_INSTRUCTIONS,
    wake,
  };
}
