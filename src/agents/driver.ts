import type {
  ChatAgentId,
  ChatAnswer,
  ChatAttachment,
  ChatCapabilities,
  ChatNode,
  ChatSessionInfo,
  ChatTextField,
  McpServerSpec,
  RequestNode,
} from './model';
import type { AgentProcess, AgentSpawn } from './process';

/** The client driving the agents, as they see it. */
export interface AgentClient {
  /** Lowercase, used in identifiers an agent sees: `clientInfo`, pi's gate, OpenCode's instructions entry. */
  name: string;
  title: string;
  /** The tag wrapping `instructions` for an ACP agent, which has no system prompt. */
  instructionsTag: string;
  /** A directory on PATH of wrappers named after the agents, skipped when finding their binaries. */
  wrapperBinDir?: () => string;
  /** Where the drivers may write files an agent loads, such as pi's approval gate. */
  dataDir: () => string;
}

export interface UserInput {
  /** The transcript node this message is, so an agent that keys messages by id can rewind to it. */
  id: string;
  text: string;
  attachments: ChatAttachment[];
}

export interface DriverContext {
  cwd: string;
  /** The project's own checkout, which `cwd` is, or a worktree of. Approving a project's MCP server covers both. */
  projectPath: string;
  sessionId: string;
  /** The agent conversation to resume — or to branch a new one from, with `fork` — or null for a new one. */
  resume: { agentSessionId: string; fork: boolean } | null;
  /** The mode picked in this chat before a relaunch, which the agent starts in rather than its configured default. */
  mode?: string;
  /** What this chat had before a relaunch, for an agent that does not keep them with its conversation. */
  model?: string;
  effort?: string;
  spawn: (spawn: AgentSpawn) => Promise<AgentProcess>;
  sink: DriverSink;
  /** Added to the agent's system prompt, or sent ahead of the first prompt where it has none. */
  instructions: string;
  preferences: ChatPreferences;
}

export interface ChatPreferences {
  /** Load the approval gate into pi, which otherwise runs every tool call without asking. */
  piApprovals: boolean;
  /** The ACP agent to run for the `acp` driver, as a command line. */
  acpCommand: string;
}

/**
 * How a driver reports. Node ids are the driver's to choose and must be stable
 * across a resume where the agent's history gives it ids, so an import does not
 * duplicate what the transcript already holds.
 */
export interface DriverSink {
  node(node: ChatNode): void;
  append(id: string, field: ChatTextField, delta: string): void;
  remove(ids: string[]): void;
  /** The agent has taken in a message sent while it was busy. Any id may come, of any message, more than once. */
  read(userMessageId: string): void;
  session(patch: Partial<ChatSessionInfo>): void;
  /** Block on a person. Resolves with the first client's answer, or `cancel` if the session ends first. */
  ask(request: Omit<RequestNode, 'kind' | 'status' | 'answer' | 'createdAt'>): Promise<ChatAnswer>;
  /** The agent's history, for a resume: replaces the transcript. An empty history is ignored. */
  history(nodes: ChatNode[]): void;
  /** The agent dropped its conversation and started another: the transcript starts over too. */
  reset(): void;
  log(message: string, data?: Record<string, unknown>): void;
  /** Start the agent again on this conversation once its turn is over, so it reads its config afresh. */
  relaunch(): void;
}

export interface DriverSession {
  readonly capabilities: ChatCapabilities;
  prompt(input: UserInput): Promise<void>;
  /** Deliver mid-turn. Only called where `steer` or `queue` is supported. */
  send(input: UserInput, delivery: 'steer' | 'queue'): Promise<void>;
  interrupt(): Promise<void>;
  setModel?(model: string): Promise<void>;
  setEffort?(effort: string): Promise<void>;
  setMode?(mode: string): Promise<void>;
  /** Takes a new mode during a turn; otherwise the turn has to end first. */
  readonly modeMidTurn?: boolean;
  /** Undo back to before a user message: the conversation, and the agent's edits where it tracks them. */
  rewind?(userMessageId: string): Promise<void>;
  /** `instructions` say what the summary keeps; a driver whose agent takes none refuses them. */
  compact?(instructions?: string): Promise<void>;
  stopBackground?(taskId: string): Promise<void>;
  /** The end of what a background task has printed so far. */
  backgroundOutput?(taskId: string): Promise<string>;
  /**
   * Start a fresh conversation, for an agent whose protocol does not take
   * `/clear` as a message. The driver calls `reset` once it has.
   */
  clear?(): Promise<void>;
  /** Stop the agent process. Safe to call twice. */
  close(): Promise<void>;
  mcp?: DriverMcp;
}

/**
 * The agent's MCP servers, kept in its own config: what is added here is what
 * the agent loads in a terminal too. Each change reaches this session before
 * the promise resolves, and the list arrives through `sink.session({ mcp })`.
 */
export interface DriverMcp {
  refresh(): Promise<void>;
  add(spec: McpServerSpec, scope: 'user' | 'project'): Promise<void>;
  remove(name: string, scope: 'user' | 'project'): Promise<void>;
  /** Let a project's server run, as the agent's own approval would. */
  approve(name: string): Promise<void>;
  /**
   * The page the user signs in on, or null where the agent opens it itself.
   * The driver reconnects the server once they have.
   */
  signIn(name: string): Promise<string | null>;
}

export interface DriverProbe {
  installed: boolean;
  version?: string;
  /** Why chat cannot run with what is installed, in words a person can act on. */
  problem?: string;
  /** From the agent's own status command; absent where it has none, or would not say. */
  loggedIn?: boolean;
  /** The agent's own login, to run in a terminal on the machine it is on. */
  login?: string;
  /** When this was checked, in ms since the epoch; a probe kept for a while is older than its answer. */
  checkedAt?: number;
}

export interface AgentDriver {
  readonly id: ChatAgentId;
  probe(): Promise<DriverProbe>;
  start(context: DriverContext): Promise<DriverSession>;
  /**
   * The agent answering one prompt on stdout and exiting, with no tools and
   * nothing saved. Null where it has no such mode.
   */
  oneShot?(prompt: string): AgentSpawn | null;
}
