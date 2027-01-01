// Import for local use within this file
import type {
  GitStatus,
  DiffDefaults,
  GitFileStatus,
  GitDropdownInfo,
  FileDiff,
  WorktreeDiffSummary,
  BranchInfo,
  DiffBases,
} from './git';
import type { SessionsEnded } from './endedScope';
import type { TaskWorktreeResult, WorktreeInfo, CheckWorktreeResult } from './worktree';
import type { AnalysisOverview, DiffSignals } from './analysis/types';
import type {
  ChatAgentId,
  ChatAnswer,
  ChatAttachment,
  ChatSessionInfo,
  ChatSnapshot,
  McpAction,
  SequencedChatEvent,
  CardChatSummary,
  CardSession,
} from './chat/model';
import type { DriverProbe } from './agents';
import type { ChatDelivery, ChatStartOptions } from './chat/startOptions';
import type { HomeChatState, TaskRef, WakeEvent } from './chat/preferences';
import type {
  RepoIdentity,
  GithubAvailability,
  PullRequestDetail,
  PullRequestFreshness,
  UserReposResult,
  ResolvedRepo,
  GithubIssueList,
  GithubIssueListGroup,
  GithubIssueRow,
  PullRequestSummary,
  IssueDetail,
  CommentKind,
  ReviewDraft,
  PrHead,
  ReviewEvent,
  MergeOptions,
  GithubDraftsChangedPayload,
  InboxResult,
  PullRequestFilesResult,
  SaveDraftInput,
  PromoteToTaskResult,
  PrFileVersions,
} from './github/types';
import type {
  LinearAvailability,
  LinearCommentDraft,
  LinearConnection,
  LinearDraftsChangedPayload,
  LinearGroupFilter,
  LinearIssueDetail,
  LinearIssueGroups,
  LinearIssueSummary,
  LinearScope,
} from './linear/types';
import type { DiffNote, SaveDiffNoteInput } from './diffNotes';
import type { AutomationSummary, AutomationView, RunView, SkippedView, TriggerResult } from './automations/types';
import type { TaskPurgeResult, TaskRestoreResult, TaskTrashResult, TaskTrashRisk, TrashContents } from './trashTypes';
import type { MarkdownFile } from './markdownFiles';
import type {
  OrchTaskGit,
  OrchestrationMessage,
  OrchestrationPatch,
  OrchestrationSnapshot,
} from './orchestration/types';
import type { DiffLensTarget } from './lens/worktreeSubject';
import type { LensChangedPayload } from './lens/subjectKeys';
import type { LensInput, LensSummary } from './lens/lensTypes';
import type { StoredLens } from './lens/readLens';
import type { TaskStatus } from './db/repos/taskRepo';
import type { TaskWithWorkspace } from './taskTypes';
import type { AskRun, AskRunEnd, Decision, DecisionChoice } from './ask';
import type {
  SandboxProviderId,
  SandboxPlacement,
  SandboxSpec,
  SandboxProviderStatus,
  NonoProfile,
  CustomSandboxConfig,
  SandboxLaunchFailedPayload,
  TerminalSandboxPayload,
} from './sandbox/types';
import type { HookType, ProjectSettings, ScriptHook } from './projectSettings';
import type { HookStatus, HookStatusEntry } from './hookStatus';
export type { AskAnswer, AskRun, AskRunEnd, AskState, Decision, DecisionChoice } from './ask';
export { askPlace, askVerb } from './ask';

export type {
  GitStatus,
  GitDropdownInfo,
  ExtendedGitStatus,
  RecentBranch,
  UncommittedChanges,
  ChangedFile,
  DiffLine,
  DiffHunk,
  FileDiff,
  BlobContent,
  DiffDefaults,
  GitFileStatus,
  WorktreeDiffSummary,
  BranchInfo,
  DiffBaseRef,
  DiffBases,
} from './git';
export type { TaskWorktreeResult, WorktreeInfo, CheckWorktreeResult } from './worktree';
export type { TaskStatus } from './db/repos/taskRepo';
export type { TaskMetadata, TaskWithWorkspace } from './taskTypes';
export type {
  SandboxProviderId,
  SandboxBackendId,
  SandboxPlacement,
  SandboxSpec,
  SandboxProviderStatus,
  NonoProfile,
  CustomSandboxConfig,
  SandboxLaunchFailedPayload,
  SandboxCliAccess,
  TerminalSandboxPayload,
} from './sandbox/types';
export {
  SANDBOX_BACKEND_IDS,
  SANDBOX_LABELS,
  SANDBOX_PROVIDER_IDS,
  SANDBOXABLE_HOOK_TYPES,
  isActiveSandbox,
  isSandboxProviderId,
  placementProvider,
  defaultSandboxSettingKey,
  runnerSandboxSettingKey,
  sandboxCliAccessSettingKey,
  isSandboxCliAccess,
} from './sandbox/types';
export type { CustomCommand, HookType, ProjectSettings, ScriptHook } from './projectSettings';
export type { HookStatus, HookStatusEntry } from './hookStatus';
export type {
  RepoIdentity,
  GithubAvailability,
  GithubRepoSummary,
  UserReposResult,
  ResolvedRepo,
  PullRequestSummary,
  PullRequestDetail,
  PullRequestFreshness,
  PullRequestInbox,
  PullRequestLabel,
  ReviewThread,
  ReviewComment,
  ReviewDraft,
  ReviewEvent,
  MergeMethod,
  MergeOptions,
  MergeStatus,
  GithubIssue,
  GithubIssueList,
  IssueDetail,
  CommentKind,
  GithubDraftsChangedPayload,
  CheckRun,
  InboxResult,
  PullRequestFilesResult,
  SaveDraftInput,
  PromoteToTaskResult,
  TaskFromGithubResult,
  SubmitReviewResult,
  PrFileVersions,
} from './github/types';

/** One of a card's tabs, as ouid keeps it between windows. */
export interface CardPanel {
  kind: 'runner' | 'browser' | 'plan' | 'overview';
  /** runner */
  scriptName?: string | null;
  scriptCommand?: string | null;
  source?: 'hook' | 'script';
  restartIfRunning?: boolean;
  /** A backend, or the spec the runner's session resolved to. */
  sandboxProvider?: SandboxPlacement;
  env?: Record<string, string>;
  private?: boolean;
  shell?: boolean;
  /** browser (only user-set URLs are persisted) */
  url?: string | null;
  /** plan */
  planPath?: string | null;
}

export interface CardLayout {
  panels?: CardPanel[];
  /** Index of the active panel within `panels`, or null when none was active. */
  activePanelIndex?: number | null;
  /** Whether the active panel was full-width. */
  panelFullWidth?: boolean;
  /** Automatic diff takeover state (separate from the panel tabs). */
  diffPanelOpen?: boolean;
  tags?: string[];
}

/**
 * Each open card's panels and layout, and when it was last brought forward,
 * kept by ouid so whichever window shows the card next puts it back the same.
 * A chat card is kept even while its agent is stopped, which is the only
 * record that the card is open.
 */
export interface CardState {
  ui?: CardLayout;
  focusedAt?: number;
  chat?: boolean;
}

/**
 * `idle`: on, and dialed only once something needs it. `needs_install`: no
 * Ouijit there, waiting for the user to agree to copy it. `needs_update`: its
 * ouid speaks another protocol generation. `rebuilt`: a different ouid answers
 * than the one first trusted there.
 */
export type MachineStatus =
  | 'idle'
  | 'connecting'
  | 'installing'
  | 'connected'
  | 'needs_install'
  | 'needs_update'
  | 'needs_login'
  | 'rebuilt'
  | 'unreachable'
  | 'unsupported';

/** `removed` false: the machine couldn't be reached, and nothing changed. */
/** When this launch's app process reached each step, in ms since the epoch. */
export interface LaunchTimes {
  processStartAt: number;
  appReadyAt: number;
  /** When the app had to start ouid; null when one was already running. */
  ouidStartAt: number | null;
  connectedAt: number;
}

/** ouid has not answered for a while, its output log saying why, or it is a newer Ouijit than the app. */
export type OuidFailure = { reason: 'unanswered'; logPath: string } | { reason: 'newer'; version: string };

export interface MachineRemoval {
  removed: boolean;
  /** What Ouijit installed there was deleted, as it is unless the machine was forgotten unreached. */
  uninstalled: boolean;
  machines: MachineInfo[];
}

export interface MachineInfo {
  /** An ~/.ssh/config Host, or a target typed in as `user@host:port`. */
  host: string;
  enabled: boolean;
  /** Typed in rather than found in ~/.ssh/config. */
  added: boolean;
  status: MachineStatus | null;
  detail?: string;
  /** The ouid running there. */
  version?: string;
  /** What installing would copy there, for the user to agree to. */
  installs?: string;
  /** Older than this computer's, and compatible: it runs on until the user updates it. */
  update?: { from: string; to: string };
  /** On Linux, where its ouid ends at logout: the command that keeps it running. */
  linger?: string;
  /** Why nothing sandboxed starts there: no nono could be verified for it. */
  noSandbox?: string;
  forwardAgent: boolean;
  startAtBoot: boolean;
  /** What it is called here: the name given when it was added, else its host. */
  name: string;
  /** Where ssh reaches it, `user@hostname[:port]`, as ~/.ssh/config resolves the host. */
  target: string;
  /** How many of its projects this computer lists. */
  projects: number;
  /** When it last answered, in ms since the epoch. */
  lastSeen?: number;
  /** When it will be dialed again by itself, in ms since the epoch. */
  retryAt?: number;
  /** Being added: not saved until its ouid answers. */
  adding?: MachineAdding;
  /** Its system as it reports it, e.g. `Ubuntu 24.04, x86_64`. */
  system?: string;
  /** The nono there, e.g. `0.9.2`, when one was verified and installed. */
  sandbox?: string;
  /** When rebuilt: short fingerprints of the ouid trusted before and the one answering now. */
  identity?: { was: string; now: string };
  /** Agent CLIs found there, as last checked. */
  agents?: { agent: string; version?: string; installed: boolean; loggedIn?: boolean }[];
  /** When `linger` was last checked, in ms since the epoch. */
  lingerChecked?: number;
  /** Updating to this release, once its chats finish their turns. */
  updatingTo?: string;
  /** Its home folder, as `ssh://host/...`, once connected. */
  home?: string;
}

/** A machine part way through being added, or failed at it. */
export interface MachineAdding {
  step: 'connecting' | 'installing' | 'starting';
  /** Why it failed, when it has; nothing was saved. */
  error?: { reason: string; hint: string; login: boolean };
  /** Reached, with nothing installed: what installing would copy there, for the user to agree to. */
  consent?: { what: string; where: string; size?: string }[];
}

/** A Host from ~/.ssh/config, offered as a machine to add. */
export interface SshHost {
  host: string;
  /** `user@hostname[:port]` as the config resolves it. */
  target: string;
}

/** What runs on one machine, for Stop All and the menu bar. */
export interface MachineSessions {
  /** null for this computer. */
  host: string | null;
  name: string;
  /** Terminals running an agent, and chats. */
  agents: number;
  /** Of those, how many have a turn running. */
  working: number;
  /** Terminals with no agent in them. */
  terminals: number;
  /** Agents that finished a turn or wait on an approval. */
  waiting: { label: string; projectPath: string; sessionId: string }[];
  /** Every terminal and chat there, labelled `<project> / <card>`. */
  sessions: { label: string; projectPath: string; sessionId: string; working: boolean }[];
}

/** A folder on some machine, listed for the folder browser. */
export interface FolderListing {
  /** The folder listed, `ssh://host/...` on another machine. */
  path: string;
  home: string;
  entries: { name: string; path: string; branch?: string }[];
  /** Git folders opened lately on the same machine, with their branches. */
  recent: { path: string; branch?: string }[];
}

export interface KeepAwakeStatus {
  on: boolean;
  /** Agents with a turn running on this computer. */
  here: number;
  /** Names of other machines where agents are working. */
  elsewhere: string[];
}

export type MachineOption = 'forwardAgent' | 'startAtBoot';

/** An API call one ouid hands another, about a session or project on that one's machine. */
export interface ForwardedCall {
  method: string;
  segments: string[];
  query: [string, string][];
  body: Record<string, unknown>;
  /** A sandboxed caller's, already allowed at its access by the machine it came from: what scope it had there. */
  fromSandbox?: { scope: 'host' | 'sandbox' };
}

/** Linear's response to a request another machine's ouid relayed here. */
export interface RelayAnswer {
  status: number;
  headers: [string, string][];
  body: string;
}

export interface ForwardedAnswer {
  status: number;
  data: unknown;
}

export interface RunConfig {
  /** Display name (e.g., "dev", "start", "run") */
  name: string;
  command: string;
  source: 'package.json' | 'Makefile' | 'Cargo.toml' | 'go.mod' | 'pyproject.toml' | 'docker-compose.yml' | 'custom';
  /** Optional description of the command */
  description?: string;
  /** Priority for sorting (lower = higher priority) */
  priority: number;
  isCustom?: boolean;
}

/**
 * Hook-control mode from the `ouijit task start` CLI flags. Threads from the
 * CLI through the task-start API into the renderer to bypass the start-hook
 * dialog so an agent can start a task headlessly.
 *  - `run`: run the configured hook for the transition (plain shell if none).
 *  - `skip`: spawn the terminal but run no hook.
 *  - `command`: run a one-off command instead of the configured hook.
 */
export type CliHookMode = 'run' | 'skip' | 'command';

/** What a CLI status change asks of the hook it fires; all absent shows the hook dialog. */
/** Which terminal ran a CLI task move. */
export interface CliCaller {
  fromPtyId?: PtyId;
  /** The caller runs in a sandbox, so a hook it starts must not run on the host unseen. */
  fromSandbox?: boolean;
}

export interface CliHookControl {
  hookMode?: CliHookMode;
  /** The one-off command when `hookMode` is `command`. */
  hookCommand?: string;
  /** Overrides the hook's own sandbox setting. */
  hookSandbox?: SandboxProviderId;
  /** What the task opens in, instead of the chat setting. */
  surface?: 'terminal' | 'chat';
  /** The chat's agent, instead of the one the project's tasks open with. */
  agent?: ChatAgentId;
  /** The chat's model, chosen before its first message. */
  model?: string;
}

/** A CLI move as the window runs it: absent `sandbox` runs the hook where it or the project says. */
export type CliMove = Omit<CliHookControl, 'hookSandbox'> & CliCaller & { sandbox?: SandboxPlacement };

/** A hook as a move runs it. A chat hook's command is its script, which may be empty where it has a message. */
export type MoveHook = ScriptHook & { message?: string };

/** How to run a lifecycle hook: as chosen in its dialog, or decided without one. */
export interface RunHookResult {
  command: string;
  foreground: boolean;
  sandbox: SandboxPlacement;
  /** A chat hook's, sent to the task's chat once its command, if any, succeeds. */
  message?: string;
}

export interface Script {
  id: string;
  name: string;
  command: string;
  sortOrder: number;
  /** Restart the command if an instance is already running in the same task. */
  restartIfRunning: boolean;
}

/** A script the runner can execute, with no persistence concern. */
export interface RunnerScript {
  name: string;
  command: string;
  /** Restart the command if an instance is already running in the same task. */
  restartIfRunning?: boolean;
  env?: Record<string, string>;
  /** Run privately: an agent reading it learns how it ended, never what it printed. */
  private?: boolean;
}

export type ProjectHooks = NonNullable<ProjectSettings['hooks']>;

export interface GitCheckoutResult {
  success: boolean;
  error?: string;
}

export interface GitMergeResult {
  success: boolean;
  error?: string;
  mergedBranch?: string;
}

export type PtyId = string;

export interface PtySpawnOptions {
  cwd: string;
  /** The project this terminal belongs to (for session restoration). Defaults to cwd if not specified. */
  projectPath?: string;
  /** Command to run. If not provided, spawns an interactive shell */
  command?: string;
  cols?: number;
  rows?: number;
  label?: string;
  taskId?: number;
  worktreePath?: string;
  /** Whether this is a runner PTY (secondary terminal for running commands) */
  isRunner?: boolean;
  /** Parent PTY ID if this is a runner (for session restoration) */
  parentPtyId?: PtyId;
  /** The ask a runner runs, which no panel holds. */
  askId?: string;
  env?: Record<string, string>;
  /** Omitted is a host shell. */
  sandbox?: SandboxPlacement;
  /** Reuse a card's id instead of minting one, so a chat card that switches to
   *  its terminal keeps its tags, panels and CLI identity. The id must not be live. */
  ptyId?: PtyId;
}

export interface PtySpawnResult {
  success: boolean;
  ptyId?: PtyId;
  error?: string;
}

export interface PtyReconnectResult {
  success: boolean;
  bufferedOutput?: string;
  /** Whether the PTY is currently in alternate screen mode (TUI) */
  isAltScreen?: boolean;
  /** Terminal cols at time of last resize (for accurate buffer replay) */
  lastCols?: number;
  lastRows?: number;
  /** Set when the terminal had already ended: its exit was pushed before this answer, and may have reached the window first. */
  exitCode?: number;
  error?: string;
}

export interface ActiveSession {
  ptyId: PtyId;
  projectPath: string;
  command: string;
  label: string;
  taskId?: number;
  worktreePath?: string;
  isRunner?: boolean;
  parentPtyId?: PtyId;
  askId?: string;
  sandbox?: SandboxSpec;
}

export interface PtyAPI {
  spawn(options: PtySpawnOptions): Promise<PtySpawnResult>;
  write(ptyId: PtyId, data: string): void;
  resize(ptyId: PtyId, cols: number, rows: number): void;
  setLabel(ptyId: PtyId, label: string): void;
  onData(ptyId: PtyId, callback: (data: string) => void): () => void;
  onExit(ptyId: PtyId, callback: (exitCode: number, killed: boolean) => void): () => void;
  getActiveSessions(): Promise<ActiveSession[]>;
  reconnect(ptyId: PtyId): Promise<PtyReconnectResult>;
  /** ouid started this terminal again after losing it; its card redraws. */
  onRestarted(callback: (ptyId: PtyId) => void): () => void;
}

export interface ChatAPI {
  probe(agent: ChatAgentId, projectPath?: string, fresh?: boolean): Promise<DriverProbe>;
  start(options: ChatStartOptions): Promise<ChatSnapshot>;
  snapshot(id: string): Promise<ChatSnapshot | null>;
  listLive(): Promise<ChatSessionInfo[]>;
  listCards(): Promise<CardSession[]>;
  since(id: string, seq: number): Promise<SequencedChatEvent[] | null>;
  latestForTask(projectPath: string, taskId: number): Promise<ChatSnapshot | null>;
  emptyForTask(projectPath: string, taskId: number): Promise<ChatSessionInfo | null>;
  cardChats(projectPath: string): Promise<CardChatSummary[]>;
  prompt(
    id: string,
    input: { text: string; attachments?: ChatAttachment[]; typed?: boolean },
    delivery?: ChatDelivery,
  ): Promise<string>;
  answer(id: string, requestId: string, answer: ChatAnswer): Promise<boolean>;
  interrupt(id: string): Promise<void>;
  /** An image attachment as a data URL, or null for anything else. */
  attachmentPreview(path: string): Promise<string | null>;
  /** A copy a finished reply kept of an image it showed, by its name in the reply's `images`. */
  keptImage(id: string, name: string): Promise<string | null>;
  /** An image a reply shows, read from the chat's machine as the file is now. */
  localImage(id: string, href: string): Promise<string | null>;
  /** Bytes, or null for a file that is gone. */
  attachmentSize(path: string): Promise<number | null>;
  setModel(id: string, model: string): Promise<void>;
  setEffort(id: string, effort: string): Promise<void>;
  setMode(id: string, mode: string): Promise<void>;
  rewind(id: string, userMessageId: string): Promise<void>;
  compact(id: string): Promise<void>;
  runUnsandboxed(id: string): Promise<void>;
  mcp(id: string, action: McpAction): Promise<void>;
  stopBackground(id: string, taskId: string): Promise<void>;
  backgroundOutput(id: string, taskId: string): Promise<string | null>;
  fork(id: string): Promise<ChatSnapshot>;
  stop(id: string): Promise<void>;
  unfollow(subject: string): Promise<void>;
  trash(id: string): Promise<void>;
  restore(id: string): Promise<void>;
  onEvent(callback: (sessionId: string, event: SequencedChatEvent) => void): () => void;
  /** A card's chat not running has a message waiting for it. */
  onWanted(callback: (sessionId: string) => void): () => void;
}

/** Automations, addressed by folder: an ssh:// one is on that machine. */
export interface OrchestrationAPI {
  /** Null while the background server predates the Overview. */
  watch(lease: string): Promise<OrchestrationSnapshot | null>;
  /** False when the lease had lapsed, so the caller watches again. */
  renew(lease: string): Promise<boolean>;
  unwatch(lease: string): Promise<void>;
  taskGit(projectPath: string, taskNumber: number): Promise<OrchTaskGit | null>;
  onPatch(callback: (patch: OrchestrationPatch) => void): () => void;
  onMessage(callback: (message: OrchestrationMessage) => void): () => void;
}

export interface AutomationsAPI {
  list(): Promise<AutomationSummary[]>;
  get(folder: string): Promise<AutomationView>;
  /** Newest first; `before` a run's id, for the page after it. */
  runs(folder: string, limit?: number, before?: string): Promise<RunView[]>;
  /** Calls that started no run, newest first; with `since`, only those at or after it. */
  skipped(folder: string, since?: number): Promise<SkippedView[]>;
  seen(folder: string): Promise<void>;
  /** With `at`, an ssh:// path on another machine, it is made there. */
  create(body: Record<string, unknown>, at?: string): Promise<AutomationView & { secret?: string }>;
  edit(folder: string, body: Record<string, unknown>): Promise<AutomationView & { secret?: string }>;
  confirm(folder: string): Promise<AutomationView>;
  pause(folder: string): Promise<AutomationView>;
  resume(folder: string): Promise<AutomationView>;
  run(folder: string): Promise<TriggerResult>;
  delete(folder: string): Promise<void>;
  rotateSecret(folder: string): Promise<{ secret: string }>;
  setNotes(folder: string, notes: string): Promise<void>;
  restoreNotes(folder: string, runId: string): Promise<void>;
  hookFailed(
    projectPath: string,
    taskNumber: number | null,
    hook: string,
    label: string,
    exitCode?: number,
  ): Promise<void>;
  onChanged(callback: () => void): () => void;
}

/** The app-wide chat: its conversations, each running under its settings, that steer the rest. */
export interface HomeChatAPI {
  start(): Promise<ChatSnapshot>;
  restart(): Promise<ChatSnapshot>;
  /** After a settings change: every running conversation restarts once it is free. */
  reconfigure(): Promise<ChatSnapshot>;
  /** Null for something the user did, which Chat always hears about. News of a task goes to the chat that follows it. */
  wake(event: WakeEvent | null, text: string, note: string, about?: TaskRef | null): Promise<void>;
  create(id?: string): Promise<ChatSnapshot>;
  switch(id: string): Promise<ChatSnapshot>;
  list(): Promise<HomeChatState>;
  /** Chat's own folder, which stands in for a project wherever a setting is per project, such as its sandbox profile. */
  dir(): Promise<string>;
  rename(id: string, title: string): Promise<void>;
  /** To the trash. */
  delete(id: string): Promise<HomeChatState>;
  restore(id: string): Promise<HomeChatState>;
  /** Appended to the pins. */
  pin(id: string): Promise<HomeChatState>;
  unpin(id: string): Promise<HomeChatState>;
  setPinned(ids: string[]): Promise<HomeChatState>;
  onChanged(callback: (state: HomeChatState) => void): () => void;
}

export interface HooksAPI {
  get(projectPath: string): Promise<{
    start?: ScriptHook;
    continue?: ScriptHook;
    run?: ScriptHook;
    review?: ScriptHook;
    done?: ScriptHook;
    editor?: ScriptHook;
  }>;
  save(projectPath: string, hook: ScriptHook): Promise<{ success: boolean }>;
  delete(projectPath: string, hookType: HookType): Promise<{ success: boolean }>;
}

export interface ScriptsAPI {
  /** Get all scripts for a project, ordered by sort_order */
  getAll(projectPath: string): Promise<Script[]>;
  /** Save (create or update) a script */
  save(projectPath: string, script: Script): Promise<{ success: boolean; script?: Script }>;
  delete(projectPath: string, scriptId: string): Promise<{ success: boolean }>;
  /** Reorder scripts by setting sort_order from array position */
  reorder(projectPath: string, scriptIds: string[]): Promise<{ success: boolean }>;
}

export interface TaskAPI {
  create(projectPath: string, name?: string, prompt?: string): Promise<TaskWorktreeResult>;
  createAndStart(projectPath: string, name?: string, prompt?: string, branchName?: string): Promise<TaskWorktreeResult>;
  start(projectPath: string, taskNumber: number, branchName?: string): Promise<TaskWorktreeResult>;
  getAll(projectPath: string): Promise<TaskWithWorkspace[]>;
  getByNumber(projectPath: string, taskNumber: number): Promise<TaskWithWorkspace | null>;
  setStatus(
    projectPath: string,
    taskNumber: number,
    status: TaskStatus,
    keep?: string[],
  ): Promise<{ success: boolean; error?: string; hookWarning?: string }>;
  trash(projectPath: string, taskNumber: number): Promise<TaskTrashResult>;
  trashRisk(projectPath: string, taskNumber: number): Promise<TaskTrashRisk | null>;
  restore(projectPath: string, taskNumber: number): Promise<TaskRestoreResult>;
  setMergeTarget(
    projectPath: string,
    taskNumber: number,
    mergeTarget: string,
  ): Promise<{ success: boolean; error?: string }>;
  setSurface(
    projectPath: string,
    taskNumber: number,
    surface: 'terminal' | 'chat',
  ): Promise<{ success: boolean; error?: string }>;
  setName(projectPath: string, taskNumber: number, name: string): Promise<{ success: boolean; error?: string }>;
  setDescription(
    projectPath: string,
    taskNumber: number,
    description: string,
  ): Promise<{ success: boolean; error?: string }>;
  reorder(
    projectPath: string,
    taskNumber: number,
    newStatus: TaskStatus,
    targetIndex: number,
    keep?: string[],
  ): Promise<{ success: boolean; error?: string; hookWarning?: string }>;
  checkWorktree(projectPath: string, taskNumber: number): Promise<CheckWorktreeResult>;
  recover(projectPath: string, taskNumber: number): Promise<TaskWorktreeResult>;
  createFromTask(projectPath: string, parentTaskNumber: number, name?: string): Promise<TaskWorktreeResult>;
  setParent(
    projectPath: string,
    taskNumber: number,
    parentTaskNumber: number | null,
    mergeTarget?: string,
  ): Promise<{ success: boolean; error?: string }>;
  saveAttachment(data: Uint8Array, name: string): Promise<{ success: boolean; path?: string; error?: string }>;
}

/** Git plumbing only; task operations live on TaskAPI. */
export interface WorktreeAPI {
  validateBranchName(projectPath: string, branchName: string): Promise<{ valid: boolean; error?: string }>;
  generateBranchName(projectPath: string, name: string): Promise<string>;
  list(projectPath: string): Promise<WorktreeInfo[]>;
  getDiff(projectPath: string, worktreeBranch: string, targetBranch?: string): Promise<WorktreeDiffSummary | null>;
  /** One file, as it differs between `base` and the working tree at `gitPath`. */
  getFileDiff(
    gitPath: string,
    base: string,
    filePath: string,
    oldPath?: string,
    contextLines?: number,
  ): Promise<FileDiff | null>;
  merge(projectPath: string, worktreeBranch: string): Promise<GitMergeResult>;
  ship(
    projectPath: string,
    worktreeBranch: string,
    commitMessage?: string,
  ): Promise<{ success: boolean; error?: string; conflictFiles?: string[]; mergedBranch?: string }>;
  listBranches(projectPath: string): Promise<BranchInfo[]>;
  getMainBranch(projectPath: string): Promise<string>;
}

export type ProjectIconProblem = 'format' | 'size' | 'pixels' | 'project' | 'machine';

export type ProjectIconResult = { success: true } | { success: false; problem: ProjectIconProblem; error: string };

export interface Project {
  name: string;
  path: string;
  /** Custom icon color override; when unset the color is generated from the name. */
  iconColor?: string;
  iconUrl?: string;
  iconTransparent?: boolean;
}

/**
 * The result of "open in editor". `no-editor` is the setup case — nothing is
 * registered yet — and `launch-failed` carries the editor that was tried, so
 * the caller can offer to change it.
 *
 * The `undefined` members are what let a caller reach `reason` before it has
 * narrowed: this project does not run strictNullChecks, so a union discriminated
 * on `success` alone does not narrow at all.
 */
export type EditorOpenResult =
  | { success: true; reason?: undefined; editor?: undefined }
  | { success: false; reason: 'no-editor' | 'missing-file'; editor?: undefined }
  | { success: false; reason: 'launch-failed'; editor: string };

/** Trashed tasks and Chat's trashed conversations, across projects. */
export interface TrashAPI {
  list(): Promise<TrashContents>;
  /** Its branch goes too, unmerged commits and all. */
  purgeTask(projectPath: string, taskNumber: number): Promise<TaskPurgeResult>;
  purgeChat(id: string): Promise<void>;
  /** Everything in it, for good. */
  empty(): Promise<void>;
}

export interface ElectronAPI {
  getProjects(): Promise<Project[]>;
  openProject(path: string): Promise<{ success: boolean; error?: string }>;
  /** Reveal a directory in the OS file manager (Finder, Explorer, ...) */
  openInFinder(path: string): Promise<{ success: boolean; error?: string }>;
  /** macOS: whether the app and its background server have Full Disk Access, and the pane that grants it. */
  fileAccess: {
    status(): Promise<{ app: boolean; server: boolean }>;
    openSettings(): Promise<void>;
  };
  /** Open a file at a specific line in the user's editor (auto-detects, falls back to hook) */
  openFileInEditor(
    projectPath: string,
    workspaceRoot: string,
    filePath: string,
    line?: number,
  ): Promise<EditorOpenResult>;
  openExternal(url: string): Promise<void>;
  pty: PtyAPI;
  chat: ChatAPI;
  automations: AutomationsAPI;
  orchestration: OrchestrationAPI;
  homeChat: HomeChatAPI;
  trash: TrashAPI;
  worktree: WorktreeAPI;
  task: TaskAPI;
  refreshProjects(): Promise<Project[]>;
  /** Get git status (branch and dirty state) for a project */
  getGitStatus(projectPath: string): Promise<GitStatus | null>;
  getGitFileStatus(gitPath: string, diffBase?: string, defaults?: DiffDefaults): Promise<GitFileStatus | null>;
  getGitDropdownInfo(projectPath: string): Promise<GitDropdownInfo | null>;
  /** The refs a branch diff can be taken against, and when the repo last fetched. */
  listDiffBases(projectPath: string): Promise<DiffBases>;
  /** Update one remote-tracking ref, so a comparison against it is current. */
  fetchDiffBase(projectPath: string, ref: string): Promise<{ success: boolean; error?: string }>;
  gitCheckout(projectPath: string, branchName: string): Promise<GitCheckoutResult>;
  gitCreateBranch(projectPath: string, branchName: string): Promise<GitCheckoutResult>;
  gitMergeIntoMain(projectPath: string): Promise<GitMergeResult>;
  /**
   * Get diff for a specific file. `untracked` is required: working it out in
   * main would mean listing every untracked path in the repo, once per file.
   */
  getFileDiff(
    projectPath: string,
    filePath: string,
    contextLines: number | undefined,
    untracked: boolean,
  ): Promise<FileDiff | null>;
  createProject(options: CreateProjectOptions): Promise<CreateProjectResult>;
  /** Start cloning a GitHub repo; resolves once it is under way, not once it lands */
  startClone(options: CloneProjectOptions): Promise<StartCloneResult>;
  listClones(): Promise<CloneJob[]>;
  /** Stop a clone and drop what it had written, or clear one that failed */
  cancelClone(projectPath: string): Promise<void>;
  retryClone(projectPath: string): Promise<StartCloneResult>;
  /** `home` is the home of the machine whose clones `jobs` are, named as paths on it are. */
  onClonesChanged(callback: (jobs: CloneJob[], home: string) => void): () => void;
  onCloneLanded(callback: (projectPath: string) => void): () => void;
  rendererListening(): void;
  /** Repos the signed-in `gh` user can clone */
  listGithubRepos(): Promise<UserReposResult>;
  /** Whether a named repo exists */
  resolveGithubRepo(identity: RepoIdentity): Promise<ResolvedRepo>;
  showFolderPicker(options?: FolderPickerOptions): Promise<{ canceled: boolean; filePaths: string[] }>;
  /** Get the folder new projects are created in (setting or built-in default), on the machine `on` names */
  getDefaultProjectsFolder(on?: string): Promise<string>;
  /** Ask to change the projects folder; returns whether affected projects need a user decision */
  prepareProjectsFolderChange(newFolder: string): Promise<ProjectsFolderChangePlan>;
  /** Apply a projects folder change with the user's chosen action for affected projects */
  applyProjectsFolderChange(
    newFolder: string,
    action: ProjectsFolderChangeAction,
  ): Promise<ApplyProjectsFolderChangeResult>;
  addProject(folderPath: string): Promise<{ success: boolean; error?: string; reason?: ValidateFolderFailureReason }>;
  /** Initialize a git repository in an existing folder (recovers a non-git folder) */
  initGitRepo(folderPath: string, initialCommit?: boolean): Promise<{ success: boolean; error?: string }>;
  removeProject(folderPath: string): Promise<{ success: boolean }>;
  reorderProjects(paths: string[]): Promise<{ success: boolean }>;
  /** Set a custom icon color for a project, or null to revert to the generated color */
  setProjectIconColor(projectPath: string, color: string | null): Promise<{ success: boolean }>;
  setProjectIcon(projectPath: string, image: Uint8Array): Promise<ProjectIconResult>;
  clearProjectIcon(projectPath: string): Promise<ProjectIconResult>;
  onFullscreenChange(callback: (isFullscreen: boolean) => void): () => void;
  isFullscreen(): Promise<boolean>;
  onNavigate(callback: (direction: 'back' | 'forward') => void): () => void;
  /** Zoom pressed, with the window's zoom level for a browser tab's Actual Size. */
  onZoom(callback: (direction: ZoomDirection, windowLevel: number) => void): () => void;
  /** Zoom the window, keeping each browser tab's own zoom on top of it. */
  zoomWindow(direction: ZoomDirection): Promise<void>;
  /** Resolves once ouid answers and every other call can be made, however long that takes. */
  whenOuidReady(): Promise<LaunchTimes>;
  /** Listen for a version this copy of the app does not install itself (Linux packages and copies unzipped by hand) */
  onUpdateAvailable(callback: (notice: UpdateNotice) => void): () => void;
  /** Listen for the user choosing, in Check for Updates…, to run a command that installs one */
  onUpdateRun(callback: (command: { run: string; cwd: string }) => void): () => void;
  /** Listen for what a check for updates is doing, and a restart waiting on chats */
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void;
  /** Check for Updates…, as the app's menu does */
  checkForUpdates(): Promise<void>;
  /** Stop a restart waiting on chats to finish. */
  cancelUpdate(): Promise<void>;
  /** Listen for a spawned shell that has no integration provider (fish/zsh/bash are integrated) */
  onShellUnsupported(callback: (info: { shell: string }) => void): () => void;
  /** Listen for a sandbox launcher that exited non-zero before starting the shell */
  onSandboxLaunchFailed(callback: (info: SandboxLaunchFailedPayload) => void): () => void;
  onTerminalSandbox(callback: (info: TerminalSandboxPayload) => void): () => void;
  /** Listen for "What's New" on first launch after update */
  onWhatsNew(callback: (info: { version: string; notes: string }) => void): () => void;
  onShowAbout(callback: (info: { version: string }) => void): () => void;
  onOpenSettings(callback: () => void): () => void;
  /** The app found ouid again after losing it. */
  onOuidReconnected(callback: () => void): () => void;
  onOuidFailed(callback: (failure: OuidFailure | null) => void): () => void;
  machines: {
    list(): Promise<MachineInfo[]>;
    refreshAgents(): Promise<void>;
    setEnabled(host: string, enabled: boolean): Promise<MachineInfo[]>;
    /** Connects, installs and starts it; saved only once its ouid answers. Progress comes as `adding`. */
    add(target: string, name?: string): Promise<MachineInfo[]>;
    cancelAdd(host: string): Promise<MachineInfo[]>;
    remove(host: string, forget?: boolean): Promise<MachineRemoval>;
    sshHosts(): Promise<SshHost[]>;
    cancelUpdate(host: string): Promise<MachineInfo[]>;
    retrySandbox(host: string): Promise<MachineInfo[]>;
    install(host: string): Promise<MachineInfo[]>;
    trust(host: string): Promise<MachineInfo[]>;
    connect(host: string): Promise<MachineInfo[]>;
    loginCommand(host: string): Promise<{ command: string; cwd: string }>;
    setOption(host: string, option: MachineOption, on: boolean): Promise<MachineInfo[]>;
    onChanged(callback: (machines: MachineInfo[]) => void): () => void;
    /** Folders on a machine, `~` for its home; `ssh://host/...` for another machine. */
    listFolder(path: string): Promise<FolderListing>;
  };
  sessions: {
    summary(): Promise<MachineSessions[]>;
    /** Stops every terminal and chat on one machine, or on all with no host; resolves with how many are left. */
    stopAll(host?: string | null): Promise<{ left: number }>;
    /** Ends a terminal or chat, with what runs beside it. */
    end(sessionId: string): Promise<void>;
    onEnded(callback: (ended: SessionsEnded) => void): () => void;
    onConfirmStopAll(callback: () => void): () => void;
    onFocus(callback: (sessionId: string, projectPath: string) => void): () => void;
  };
  power: {
    status(): Promise<KeepAwakeStatus>;
    onChanged(callback: (status: KeepAwakeStatus) => void): () => void;
  };
  cards: {
    states(): Promise<Record<string, CardState>>;
    setState(id: string, state: CardState | null): void;
  };
  /** Listen for CLI changes (sentinel file written by ouijit CLI) */
  onCliChange(
    callback: (payload: { project: string; action: string; resource: string; message?: string; ts: number }) => void,
  ): () => void;
  /** Listen for a CLI theme mutation — re-read and re-apply theme settings */
  onCliThemeChanged(callback: () => void): () => void;
  onCliChatSettingsChanged(callback: () => void): () => void;
  /** Listen for a CLI-initiated task start that requires spawning a terminal */
  onCliTaskStarted(
    callback: (
      payload: {
        project: string;
        taskNumber: number;
        worktreePath: string;
        branch: string;
        createdAt: string;
      } & CliHookControl,
    ) => void,
  ): () => void;
  /** Listen for a CLI-initiated done transition that needs terminal cleanup + hook spawn */
  onCliTaskCompleted(
    callback: (
      payload: {
        project: string;
        taskNumber: number;
        task: TaskWithWorkspace;
      } & CliHookControl,
    ) => void,
  ): () => void;
  /** Listen for a CLI-initiated in_progress/in_review transition that needs a hook spawn */
  onCliTaskTransitioned(
    callback: (
      payload: {
        project: string;
        taskNumber: number;
        origStatus: TaskStatus;
        newStatus: TaskStatus;
        task: TaskWithWorkspace;
      } & CliHookControl,
    ) => void,
  ): () => void;
  hooks: HooksAPI;
  scripts: ScriptsAPI;
  /** CLI agent hook events */
  agentHooks: AgentHooksAPI;
  plan: PlanAPI;
  /** CLI-driven terminal panel ops (markdown, browser, runner) */
  cliPanels: CliPanelsAPI;
  /** CLI-driven terminal tag ops */
  cliTags: CliTagsAPI;
  cliTerminals: CliTerminalsAPI;
  cliAsks: CliAsksAPI;
  decisions: DecisionsAPI;
  /** Get file path from a dropped File object */
  getPathForFile(file: File): string;
  homePath(): Promise<string>;
  hostname(): Promise<string>;
  sandbox: SandboxAPI;
  globalSettings: GlobalSettingsAPI;
  onboarding: OnboardingAPI;
  /** Health probe API (git / agent CLI / sandbox detection) */
  health: HealthAPI;
  /** Capture-mode API (only populated when OUIJIT_CAPTURE_MODE=1) */
  capture: CaptureAPI;
  /** GitHub pull requests and issues, via the `gh` CLI on the host */
  github: GithubAPI;
  linear: LinearAPI;
  /** Notes written on a worktree's own diff */
  diffNotes: DiffNotesAPI;
  /** Viewed marks, lens parts and folders folded away in a worktree's diff */
  diffFolds: DiffFoldsAPI;
  /** Hotspot, coupling, and ownership signals mined from git history */
  analysis: AnalysisAPI;
  /** Agent-written grouping over a worktree's own diff */
  diffLens: DiffLensAPI;
  /** The project's named lenses and the agent that runs them */
  lens: LensAPI;
}

/**
 * Not part of `github`: a worktree diff reads through these with no remote in
 * sight, and nothing behind them touches GitHub.
 */
export interface LensAPI {
  list(projectPath: string): Promise<LensSummary[]>;
  save(projectPath: string, lens: LensInput): Promise<LensSummary>;
  delete(projectPath: string, lensId: string): Promise<{ success: boolean }>;
  agent(projectPath: string): Promise<string | null>;
  setAgent(projectPath: string, chosenId: string | null): Promise<{ success: boolean }>;
  onListChanged(callback: (projectPath: string) => void): () => void;
  /** A run over one diff ended somewhere this pane cannot see, whichever kind it was. */
  onChanged(callback: (payload: LensChangedPayload) => void): () => void;
}

/** The pull request equivalent is `github.lens` / `runLens`. */
export interface DiffLensAPI {
  get(target: DiffLensTarget): Promise<StoredLens | null>;
  run(target: DiffLensTarget, lensId: string): Promise<{ success: boolean; error?: string }>;
}

/**
 * The reads answer null while the analysis flag is off, so callers
 * need no gate of their own. The underlying model is a per-project in-memory
 * cache in the main process, rebuilt from `git log` on demand.
 */
export interface AnalysisAPI {
  refresh(projectPath: string, force?: boolean): Promise<void>;
  diffSignals(projectPath: string, paths: string[]): Promise<DiffSignals | null>;
  overview(projectPath: string): Promise<AnalysisOverview | null>;
}

/** A Viewed mark names `file`, whose content it holds to. */
export interface DiffFoldChange {
  id: string;
  folded: boolean;
  file?: string;
}

export interface DiffFoldsAPI {
  list(worktreePath: string): Promise<string[]>;
  /** Answers with every fold still held. */
  set(worktreePath: string, changes: DiffFoldChange[]): Promise<string[]>;
}

/**
 * Notes on a worktree diff. Unlike `github.drafts` there is no submit step: a
 * note ends when the code it was written about does.
 */
export interface DiffNotesAPI {
  /**
   * Sweeps before it answers, so a note whose code has gone is never handed
   * back. `keep` holds one back regardless — the note open for editing, which
   * would take what is being typed with it.
   */
  list(worktreePath: string, keep?: string[]): Promise<DiffNote[]>;
  save(input: SaveDiffNoteInput): Promise<{ success: boolean }>;
  discard(id: string): Promise<{ success: boolean }>;
  clear(worktreePath: string): Promise<{ success: boolean }>;
}

/**
 * Every call crosses into the main process and shells out to `gh`. No token
 * exists to expose: auth lives entirely in the user's `gh` installation.
 */
export interface GithubAPI {
  availability(projectPath: string, recheck?: boolean): Promise<GithubAvailability>;
  /** With `after`, the page of open pull requests following that cursor. */
  inbox(projectPath: string, after?: string): Promise<InboxResult>;
  searchPullRequests(projectPath: string, query: string): Promise<PullRequestSummary[]>;
  pullRequest(projectPath: string, number: number): Promise<PullRequestDetail>;
  pullRequestFreshness(projectPath: string, number: number): Promise<PullRequestFreshness>;
  pullRequestFiles(
    projectPath: string,
    number: number,
    baseSha: string,
    headSha: string,
  ): Promise<PullRequestFilesResult>;
  pullRequestFileDiff(
    projectPath: string,
    number: number,
    baseSha: string,
    headSha: string,
    filePath: string,
    contextLines?: number,
    oldPath?: string,
  ): Promise<FileDiff | null>;
  pullRequestFileVersions(
    projectPath: string,
    number: number,
    baseSha: string,
    headSha: string,
    filePath: string,
    oldPath?: string,
  ): Promise<PrFileVersions>;
  issues(projectPath: string, page?: { group: GithubIssueListGroup; after: string }): Promise<GithubIssueList>;
  searchIssues(projectPath: string, query: string): Promise<GithubIssueRow[]>;
  issue(projectPath: string, number: number): Promise<IssueDetail>;

  linkTaskIssue(projectPath: string, taskNumber: number, issueNumber: number | null): Promise<GithubActionResult>;
  detectTaskPr(projectPath: string, taskNumber: number): Promise<{ prNumber: number | null }>;
  detectProjectPrs(projectPath: string): Promise<{ linked: number }>;

  /**
   * Given the head being viewed, drafts written against an earlier one are
   * followed into it first, and the ones that could not be placed come back
   * marked.
   */
  drafts(projectPath: string, prNumber: number, head?: PrHead): Promise<ReviewDraft[]>;
  saveDraft(projectPath: string, input: SaveDraftInput): Promise<ReviewDraft>;
  discardDraft(projectPath: string, draftId: string): Promise<{ success: boolean }>;
  submitReview(
    projectPath: string,
    prNumber: number,
    event: ReviewEvent,
    body: string,
  ): Promise<GithubActionResult & { url?: string }>;
  comment(projectPath: string, prNumber: number, body: string): Promise<GithubActionResult>;
  replyToThread(projectPath: string, prNumber: number, commentId: number, body: string): Promise<GithubActionResult>;
  deleteComment(projectPath: string, kind: CommentKind, commentId: number): Promise<GithubActionResult>;
  resolveThread(projectPath: string, threadId: string, resolved: boolean): Promise<GithubActionResult>;
  createPr(
    projectPath: string,
    taskNumber: number,
    options: { title?: string; body?: string; base?: string; draft?: boolean },
  ): Promise<GithubActionResult & { url?: string; prNumber?: number }>;
  mergePr(projectPath: string, prNumber: number, options: MergeOptions): Promise<GithubActionResult>;
  closePr(projectPath: string, prNumber: number, comment: string): Promise<GithubActionResult>;
  leaveMergeQueue(projectPath: string, prNumber: number): Promise<GithubActionResult>;
  taskFromIssue(projectPath: string, issueNumber: number): Promise<GithubActionResult & { taskNumber?: number }>;
  taskFromPr(projectPath: string, prNumber: number): Promise<PromoteToTaskResult>;

  lens(projectPath: string, prNumber: number, headSha: string): Promise<StoredLens | null>;
  runLens(projectPath: string, prNumber: number, lensId: string): Promise<{ success: boolean; error?: string }>;
  viewedFiles(projectPath: string, prNumber: number, headSha: string): Promise<string[]>;
  setFileViewed(
    projectPath: string,
    prNumber: number,
    headSha: string,
    path: string,
    viewed: boolean,
  ): Promise<string[]>;

  onDraftsChanged(callback: (payload: GithubDraftsChangedPayload) => void): () => void;
}

export interface GithubActionResult {
  success: boolean;
  error?: string;
}

/**
 * Linear, as the renderer sees it. The API key is not in here and never will
 * be: what comes back is who it belongs to and what it can see.
 */
export interface LinearAPI {
  connection(projectPath?: string, recheck?: boolean): Promise<LinearConnection>;
  setCredential(apiKey: string, projectPath?: string): Promise<GithubActionResult>;
  availability(projectPath: string, recheck?: boolean): Promise<LinearAvailability>;
  setScope(projectPath: string, scope: LinearScope | null): Promise<GithubActionResult>;

  issues(projectPath: string): Promise<LinearIssueGroups | null>;
  issuePage(
    projectPath: string,
    group: LinearGroupFilter,
    after: string,
  ): Promise<{ issues: LinearIssueSummary[]; next: string | null }>;
  search(projectPath: string, term: string): Promise<LinearIssueSummary[]>;
  issue(projectPath: string, id: string): Promise<LinearIssueDetail>;

  comment(projectPath: string, issueId: string, body: string): Promise<GithubActionResult>;
  moveIssue(projectPath: string, issueId: string, stateId: string): Promise<GithubActionResult>;

  drafts(projectPath: string, issueId: string): Promise<LinearCommentDraft[]>;
  discardDraft(projectPath: string, draftId: string): Promise<{ success: boolean; issueId?: string }>;
  sendDraft(projectPath: string, draftId: string): Promise<GithubActionResult>;

  linkTask(projectPath: string, taskNumber: number, identifier: string | null): Promise<GithubActionResult>;
  taskFromIssue(projectPath: string, identifier: string): Promise<GithubActionResult & { taskNumber?: number }>;

  onDraftsChanged(callback: (payload: LinearDraftsChangedPayload) => void): () => void;
}

export interface OnboardingAPI {
  seedTask(projectPath: string): Promise<{ success: boolean }>;
}

/**
 * How the user's first project arrived — created fresh, added from an existing
 * folder, or cloned from GitHub. Used to vary the intro stage lead.
 *
 * An array because the value is persisted, so what comes back has to be
 * checked against the list at runtime.
 */
export const FIRST_PROJECT_SOURCES = ['created', 'added', 'cloned'] as const;
export type FirstProjectSource = (typeof FIRST_PROJECT_SOURCES)[number];

/**
 * All first-run onboarding state, stored as a single JSON blob under the
 * `onboarding:state` global setting. Single read on mount, single write per
 * transition. The seeded task itself lives in the task table — only the
 * task number is kept here so the panel can resolve it.
 *
 * `version` exists for schema evolution: bump the constant in
 * `src/onboardingState.ts` and add migration logic to `normalizeOnboardingState`
 * when the shape changes.
 */
export interface OnboardingState {
  version: number;
  firstProjectPath: string;
  source: FirstProjectSource;
  seededTaskNumber: number | null;
  dismissed: boolean;
}

export interface HealthAPI {
  check(): Promise<import('./healthCheck').HealthStatus>;
  onUpdate(callback: (status: import('./healthCheck').HealthStatus) => void): () => void;
}

export interface CaptureAPI {
  onNavigate(callback: (payload: import('./capture/types').CaptureNavigatePayload) => void): () => void;
}

/** CLI agent hook events, whichever agent they come from. */
export interface AgentHooksAPI {
  onStatus(callback: (ptyId: PtyId, status: HookStatus) => void): () => void;
  getStatus(ptyId: PtyId): Promise<HookStatusEntry | null>;
}

/** Backs the "Markdown File" panel. */
export interface PlanAPI {
  read(planPath: string): Promise<string | null>;
  readImage(planPath: string, src: string): Promise<string | null>;
  watch(planPath: string): Promise<{ success: boolean }>;
  unwatch(planPath: string): Promise<void>;
  onContentChanged(callback: (planPath: string, content: string) => void): () => void;
  checkFilesExist(workspaceRoot: string, filePaths: string[]): Promise<Record<string, boolean>>;
  pickFile(defaultPath?: string): Promise<{ canceled: boolean; filePath: string | null }>;
  listFiles(dir: string): Promise<MarkdownFile[]>;
}

/**
 * CLI-driven terminal panel operations. The CLI (and agents) can add, list, and
 * remove the two user-addressable panel kinds — markdown files and browser tabs
 * — on a given terminal. The renderer owns the live panel list, so these ops are
 * a request/response bridge: the main process forwards the op to the renderer,
 * which mutates the terminal and replies with the resulting panel set.
 *
 * A terminal's panel kind is `'plan'` internally; the CLI surfaces it as
 * `'markdown'` to match the UI's "Markdown File" tab.
 */
export type CliPanelKind = 'markdown' | 'browser' | 'runner' | 'overview';

/** What `panel list` and `panel read` call a panel: a runner is a script or a shell, as `panel open` names them. */
export type CliPanelShownKind = 'markdown' | 'browser' | 'script' | 'shell' | 'overview';

/** A single panel as reported back to the CLI. */
export interface CliPanelInfo {
  /** What `ouijit panel focus` takes. */
  id: string;
  kind: CliPanelShownKind;
  /** Tab label shown in the UI. */
  label: string;
  /** Absolute file path — markdown panels only. */
  path?: string;
  /** URL — browser panels only. */
  url?: string;
  /** Script name — script panels only. */
  script?: string;
  /** Whether this panel is the terminal's active (foreground) panel. */
  active: boolean;
}

/** Op forwarded from the main process to the renderer over IPC. */
export interface CliPanelOp {
  /** Correlates the renderer's reply with the awaiting main-process request. */
  requestId: number;
  ptyId: PtyId;
  /**
   * `list`, `add` and `remove` act on one kind. `list-all` and `focus` span
   * every kind, `focus` taking a panel id or `terminal`. `diff-open` and
   * `diff-close` toggle the diff, which is not a panel.
   */
  action: 'add' | 'list-all' | 'focus' | 'close' | 'hide' | 'diff-open' | 'diff-close' | 'read';
  kind?: CliPanelKind;
  /** Absolute path (markdown), URL (browser) or script id or name (runner) for add/remove; a panel id for focus and read. */
  value?: string;
  /** read: how many lines of a runner's screen. */
  lines?: number;
  /** add runner: where its script runs, `none` for the host. Absent is the project's default. */
  sandbox?: SandboxSpec | 'none';
  /** add runner: a shell to type in, in place of a script. */
  shell?: boolean;
  /** read: the sandbox of a sandboxed caller, which reads a shell only inside it; null for one with no spec. */
  readerSandbox?: SandboxSpec | null;
  /** read: the sandboxed caller, which also reads a shell the user opened for it. */
  readerPtyId?: string;
}

/**
 * How long a per-terminal push waits for a terminal that is still reconnecting
 * before giving up on it. The CLI panel bridge allows more than this for its
 * whole round trip, so a wait that runs out still reports its own reason
 * rather than the bridge's generic timeout.
 */
export const TERMINAL_READY_WAIT_MS = 3000;

/** What a shell's runner tab is called, and the name the CLI removes it by. */
export const SHELL_LABEL = 'Shell';

/** Renderer's reply for a {@link CliPanelOp}. */
export interface CliPanelResponse {
  ok: boolean;
  /** Present when ok=false — a human-readable reason (e.g. terminal not found). */
  error?: string;
  /** The terminal's panels after the op ran: of the op's kind, or all of them. */
  panels?: CliPanelInfo[];
  diffOpen?: boolean;
  /** read: a runner's screen, or where a markdown or browser panel points. */
  read?: CliPanelRead;
}

export interface CliPanelsAPI {
  onOp(callback: (op: CliPanelOp) => void): () => void;
  respond(requestId: number, response: CliPanelResponse): Promise<void>;
}

/**
 * Op forwarded from the main process to the renderer for `ouijit tag`. Tags
 * live on the renderer's terminals, so these cross the same request/response
 * bridge as panel ops.
 */
export interface CliTagOp {
  requestId: number;
  action: 'list' | 'get' | 'add' | 'remove' | 'clear';
  /** Every action but list. */
  ptyId?: PtyId;
  /** add and remove */
  tag?: string;
}

export interface CliTagListing {
  name: string;
  sessions: { sessionId: PtyId; label: string; projectPath: string }[];
}

/** Renderer's reply for a {@link CliTagOp}. */
export interface CliTagResponse {
  ok: boolean;
  error?: string;
  /** The terminal's tags after every action but list. */
  tags?: string[];
  /** list */
  listing?: CliTagListing[];
}

export interface CliTagsAPI {
  onOp(callback: (op: CliTagOp) => void): () => void;
  respond(requestId: number, response: CliTagResponse): Promise<void>;
}

/**
 * Op forwarded from the main process to the renderer for `ouijit terminal`:
 * reading and pasting go through the terminal's xterm, opening and closing
 * through the app's own terminal actions.
 */
export interface CliTerminalOp {
  requestId: number;
  action: 'read' | 'paste' | 'open' | 'close';
  /** read, paste and close. */
  ptyId?: PtyId;
  /** read: how many lines from the bottom. */
  lines?: number;
  /** paste. */
  text?: string;
  /** open. Without a task, a shell in the project. */
  projectPath?: string;
  taskNumber?: number;
  resume?: boolean;
  /** open. Absent opens where the project's own would. */
  sandbox?: SandboxPlacement;
  /** open: a new chat, on the task as its menu's New chat opens or on the project as the sidebar's does, rather than a terminal. */
  chat?: { id?: PtyId; agent?: ChatAgentId; prompt?: string; model?: string };
}

/** Renderer's reply for a {@link CliTerminalOp}. */
export interface CliTerminalResponse {
  ok: boolean;
  error?: string;
  /** read */
  text?: string;
  alternateScreen?: boolean;
  /** open */
  ptyId?: PtyId;
}

export interface CliPanelRead {
  kind: CliPanelShownKind;
  text?: string;
  status?: 'running' | 'success' | 'error' | 'idle';
  exitCode?: number | null;
  path?: string;
  url?: string;
  /** A script or shell the user ran privately: `text` is withheld. */
  private?: true;
}

/** An ask the user approved, for the renderer to run on the card that asked. */
export interface CliAskOp {
  requestId: number;
  askId: string;
  fromPtyId: PtyId;
  ask: AskRun;
  privately: boolean;
}

/** What the window made of an approved ask: a run it reports the end of with `ended`, or a tab it opened. */
export interface CliAskResponse {
  ok: boolean;
  error?: string;
  started?: 'running' | 'opened';
}

export interface DecisionsAPI {
  list(): Promise<Decision[]>;
  /** False when it was already decided. */
  decide(id: string, choice: DecisionChoice): Promise<boolean>;
  onChange(callback: (decisions: Decision[]) => void): () => void;
}

export interface CliAsksAPI {
  onOp(callback: (op: CliAskOp) => void): () => void;
  respond(requestId: number, response: CliAskResponse): Promise<void>;
  ended(askId: string, run: AskRunEnd): Promise<void>;
}

export interface CliTerminalsAPI {
  onOp(callback: (op: CliTerminalOp) => void): () => void;
  respond(requestId: number, response: CliTerminalResponse): Promise<void>;
}

/**
 * Cross-provider sandbox API exposed to the renderer. Provider-neutral: it
 * reports availability for every registered backend, alongside each backend's
 * own config surface.
 */
export interface SandboxAPI {
  /** Availability of every registered sandbox backend. */
  status(projectPath: string): Promise<SandboxProviderStatus[]>;
  nonoProfile(projectPath: string): Promise<NonoProfile>;
  /** Asks for a profile file; null when the dialog is cancelled. */
  chooseNonoProfile(projectPath: string): Promise<NonoProfile | null>;
  resetNonoProfile(projectPath: string): Promise<NonoProfile>;
  openNonoProfile(projectPath: string): Promise<{ success: boolean; error?: string }>;
  customConfig(projectPath: string): Promise<CustomSandboxConfig>;
  setCustomConfig(projectPath: string, config: CustomSandboxConfig): Promise<{ success: boolean; error?: string }>;
}

export interface GlobalSettingsAPI {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<{ success: boolean }>;
}

export interface CreateProjectOptions {
  name: string;
  /** Directory the project folder is created in. Defaults to the projects folder setting. */
  parentDir?: string;
}

export interface CloneProjectOptions {
  repo: RepoIdentity;
  /** Directory the clone is created in. Defaults to the projects folder setting. */
  parentDir?: string;
}

export interface CloneProgress {
  /** git's own name for the step — "Receiving objects", "Resolving deltas". */
  phase: string;
  /** Null while the step has no total to measure against. */
  percent: number | null;
  /** Whatever git appends past the counts — "178.22 MiB | 11.40 MiB/s". */
  detail: string | null;
}

/**
 * A clone in flight. It occupies the path its project will have, so it can
 * stand in that project's place before the project exists.
 */
interface CloneJobBase extends CloneProgress {
  projectPath: string;
  name: string;
  identity: RepoIdentity;
  /** Epoch ms, so the view can count elapsed time without a ticking push. */
  startedAt: number;
}

export interface FailedCloneJob extends CloneJobBase {
  status: 'failed';
  error: string;
  /** git's stderr, for a failure the message alone does not explain. */
  output?: string;
  /** On another machine: gh is not signed in there, and GitHub accepted no SSH key from it. */
  noAccess?: boolean;
}

export type CloneJob = (CloneJobBase & { status: 'cloning' }) | FailedCloneJob;

/**
 * Whether the clone got under way — not whether it finished.
 */
export type StartCloneResult = { success: true; projectPath: string } | { success: false; error: string };

export interface FolderPickerOptions {
  title?: string;
  buttonLabel?: string;
  defaultPath?: string;
}

/** What happens to projects living in the old folder when the projects folder setting changes */
export type ProjectsFolderChangeAction = 'move' | 'forget' | 'keep';

/** A registered project living in the current projects folder, affected by changing it */
export interface AffectedProject {
  path: string;
  name: string;
  /** Project has running terminal sessions and can't be moved until they're closed */
  hasActiveSessions: boolean;
}

/**
 * Result of asking the main process to change the projects folder setting.
 *
 * committed: no projects were affected, the setting changed immediately.
 * needs-decision: projects live in the current folder; ask the user what
 * happens to them, then call applyProjectsFolderChange.
 * unchanged: the chosen folder is already the setting.
 * invalid: the folder can't be used; `error` says why.
 */
export interface ProjectsFolderChangePlan {
  status: 'committed' | 'needs-decision' | 'unchanged' | 'invalid';
  error?: string;
  affected: AffectedProject[];
}

export interface ApplyProjectsFolderChangeResult {
  /** Whether the setting now points at the new folder */
  committed: boolean;
  moved: { from: string; to: string }[];
  failed: { path: string; error: string }[];
}

export interface CreateProjectResult {
  success: boolean;
  projectPath?: string;
  error?: string;
}

/** Why a picked folder failed project validation. `not-a-git-repo` is recoverable via `initGitRepo`. */
export type ValidateFolderFailureReason = 'not-found' | 'not-a-directory' | 'not-a-git-repo';

declare global {
  interface Window {
    api: ElectronAPI;
  }
}

/** Zoom In, Zoom Out or Actual Size, from the View menu or its keys. */
export type ZoomDirection = 'in' | 'out' | 'reset';

export type UpdateAction =
  | { label: string; url: string }
  | { label: string; copy: string }
  /** `run`: a shell command to run in a terminal the user can answer it in. */
  | { label: string; run: string; cwd: string };

/** A newer version the user has to install, and how. */
export interface UpdateNotice {
  version: string;
  how: string;
  action: UpdateAction;
}

export type UpdateStatus =
  | { kind: 'checking' }
  | { kind: 'downloading'; version: string | null }
  | { kind: 'up-to-date' }
  /** `reason`: why, where an update was found and could not be installed. */
  | { kind: 'failed'; reason?: string }
  | { kind: 'install-failed' }
  | { kind: 'restart-waiting'; chats: number }
  | { kind: 'done' };
