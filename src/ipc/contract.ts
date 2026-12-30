/**
 * IPC Contract — single source of truth for all channel names, argument types, and return types.
 *
 * Both the main process (ipc/handlers/) and the preload script (preload.ts) import
 * from this file to ensure compile-time type safety across the Electron IPC boundary.
 */

import type { TaskPurgeResult, TaskRestoreResult, TaskTrashResult, TaskTrashRisk, TrashContents } from '../trashTypes';
import type {
  Project,
  ProjectIconResult,
  EditorOpenResult,
  PtySpawnOptions,
  PtySpawnResult,
  PtyReconnectResult,
  ActiveSession,
  CloneProjectOptions,
  CloneJob,
  StartCloneResult,
  CreateProjectOptions,
  CreateProjectResult,
  ProjectSettings,
  GitStatus,
  DiffDefaults,
  GitFileStatus,
  GitDropdownInfo,
  GitCheckoutResult,
  GitMergeResult,
  DiffBases,
  FileDiff,
  WorktreeDiffSummary,
  WorktreeInfo,
  TaskWorktreeResult,
  CheckWorktreeResult,
  TaskWithWorkspace,
  CliMove,
  TaskStatus,
  ScriptHook,
  HookType,
  BranchInfo,
  Script,
  ValidateFolderFailureReason,
  FolderPickerOptions,
  ProjectsFolderChangePlan,
  ProjectsFolderChangeAction,
  ApplyProjectsFolderChangeResult,
  CliPanelOp,
  CliPanelResponse,
  CliTagOp,
  CliTagResponse,
  CliTerminalOp,
  CliTerminalResponse,
  CliAskOp,
  CliAskResponse,
  DiffFoldChange,
} from '../types';
import type {
  RepoIdentity,
  GithubAvailability,
  UserReposResult,
  ResolvedRepo,
  PullRequestDetail,
  PullRequestFreshness,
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
} from '../github/types';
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
} from '../linear/types';
import type { LensInput, LensSummary } from '../lens/config';
import type { DiffNote, SaveDiffNoteInput } from '../diffNotes';
import type { MarkdownFile } from '../markdownFiles';
import type { AnalysisOverview, DiffSignals } from '../analysis/types';
import type { DiffLensTarget } from '../lens/worktreeSubject';
import type { StoredLens } from '../lens/readLens';
import type { LensChangedPayload } from '../lens/subjectKeys';
import type {
  SandboxProviderStatus,
  NonoProfile,
  CustomSandboxConfig,
  SandboxLaunchFailedPayload,
  TerminalSandboxPayload,
} from '../sandbox/types';
import type { HookStatusEntry } from '../hookStatus';
import type { HealthStatus } from '../healthCheck';
import type { CaptureNavigatePayload, CaptureShot, CaptureShotRequest } from '../capture/types';
import type {
  ChatAgentId,
  ChatAnswer,
  ChatAttachment,
  ChatSessionInfo,
  ChatSnapshot,
  McpAction,
  SequencedChatEvent,
  CardChatSummary,
} from '../chat/model';
import type { ChatDelivery, ChatStartOptions } from '../chat/startOptions';
import type { HomeChatState, TaskRef, WakeEvent } from '../chat/preferences';
import type { AskRunEnd, Decision, DecisionChoice } from '../ask';
import type { DriverProbe } from '../agents';

export type ProjectHooks = NonNullable<ProjectSettings['hooks']>;

/**
 * Invoke channels: renderer calls via ipcRenderer.invoke(), main responds via ipcMain.handle().
 * Each entry maps a channel name to its positional argument tuple and return type.
 */
export interface IpcInvokeContract {
  // ── Project ──────────────────────────────────────────────────────────
  'get-projects': { args: []; return: Project[] };
  'open-project': { args: [projectPath: string]; return: { success: boolean; error?: string } };
  'open-in-finder': { args: [projectPath: string]; return: { success: boolean; error?: string } };
  'open-file-in-editor': {
    args: [projectPath: string, workspaceRoot: string, filePath: string, line?: number];
    return: EditorOpenResult;
  };
  'open-external': { args: [url: string]; return: void };
  'refresh-projects': { args: []; return: Project[] };
  'create-project': { args: [options: CreateProjectOptions]; return: CreateProjectResult };
  'clone:start': { args: [options: CloneProjectOptions]; return: StartCloneResult };
  'clone:list': { args: []; return: CloneJob[] };
  'clone:cancel': { args: [projectPath: string]; return: void };
  'clone:retry': { args: [projectPath: string]; return: StartCloneResult };
  'show-folder-picker': { args: [options?: FolderPickerOptions]; return: { canceled: boolean; filePaths: string[] } };
  /** `on`, a path on another machine such as its `ssh://host/~`, routes the call there; this machine ignores it. */
  'projects:get-default-folder': { args: [on?: string]; return: string };
  'projects:prepare-folder-change': { args: [newFolder: string]; return: ProjectsFolderChangePlan };
  'projects:apply-folder-change': {
    args: [newFolder: string, action: ProjectsFolderChangeAction];
    return: ApplyProjectsFolderChangeResult;
  };
  'add-project': {
    args: [folderPath: string];
    return: { success: boolean; error?: string; reason?: ValidateFolderFailureReason };
  };
  'init-git-repo': {
    args: [folderPath: string, initialCommit?: boolean];
    return: { success: boolean; error?: string };
  };
  'remove-project': { args: [folderPath: string]; return: { success: boolean } };
  'reorder-projects': { args: [paths: string[]]; return: { success: boolean } };
  'project:set-icon': { args: [projectPath: string, image: Uint8Array]; return: ProjectIconResult };
  'project:clear-icon': { args: [projectPath: string]; return: ProjectIconResult };
  'settings:set-project-icon-color': {
    args: [projectPath: string, color: string | null];
    return: { success: boolean };
  };
  'get-home-path': { args: []; return: string };
  'get-hostname': { args: []; return: string };

  // ── Git ──────────────────────────────────────────────────────────────
  'get-git-status': { args: [projectPath: string]; return: GitStatus | null };
  'get-git-file-status': {
    args: [gitPath: string, diffBase?: string, defaults?: DiffDefaults];
    return: GitFileStatus | null;
  };
  'get-git-dropdown-info': { args: [projectPath: string]; return: GitDropdownInfo | null };
  'git-diff-bases': { args: [projectPath: string]; return: DiffBases };
  'git-fetch-diff-base': {
    args: [projectPath: string, ref: string];
    return: { success: boolean; error?: string };
  };
  'git-checkout': { args: [projectPath: string, branchName: string]; return: GitCheckoutResult };
  'git-create-branch': { args: [projectPath: string, branchName: string]; return: GitCheckoutResult };
  'git-merge-into-main': { args: [projectPath: string]; return: GitMergeResult };
  'get-file-diff': {
    args: [projectPath: string, filePath: string, contextLines: number | undefined, untracked: boolean];
    return: FileDiff | null;
  };

  // ── PTY ──────────────────────────────────────────────────────────────
  'pty:spawn': { args: [options: PtySpawnOptions]; return: PtySpawnResult };
  'pty:get-active-sessions': { args: []; return: ActiveSession[] };
  'pty:reconnect': { args: [ptyId: string]; return: PtyReconnectResult };

  // ── Task ─────────────────────────────────────────────────────────────
  'task:create': { args: [projectPath: string, name?: string, prompt?: string]; return: TaskWorktreeResult };
  'task:create-and-start': {
    args: [projectPath: string, name?: string, prompt?: string, branchName?: string];
    return: TaskWorktreeResult;
  };
  'task:start': { args: [projectPath: string, taskNumber: number, branchName?: string]; return: TaskWorktreeResult };
  'task:get-all': { args: [projectPath: string]; return: TaskWithWorkspace[] };
  'task:get-by-number': { args: [projectPath: string, taskNumber: number]; return: TaskWithWorkspace | null };
  /** A move to Done ends what runs on the task, but not the sessions in `keep`. */
  'task:set-status': {
    args: [projectPath: string, taskNumber: number, status: TaskStatus, keep?: string[]];
    return: { success: boolean; error?: string; hookWarning?: string };
  };
  'task:trash': { args: [projectPath: string, taskNumber: number]; return: TaskTrashResult };
  'task:trash-risk': { args: [projectPath: string, taskNumber: number]; return: TaskTrashRisk | null };
  'task:restore': { args: [projectPath: string, taskNumber: number]; return: TaskRestoreResult };
  'task:set-merge-target': {
    args: [projectPath: string, taskNumber: number, mergeTarget: string];
    return: { success: boolean; error?: string };
  };
  'task:set-surface': {
    args: [projectPath: string, taskNumber: number, surface: 'terminal' | 'chat'];
    return: { success: boolean; error?: string };
  };
  'task:set-name': {
    args: [projectPath: string, taskNumber: number, name: string];
    return: { success: boolean; error?: string };
  };
  'task:set-description': {
    args: [projectPath: string, taskNumber: number, description: string];
    return: { success: boolean; error?: string };
  };
  'task:reorder': {
    args: [projectPath: string, taskNumber: number, newStatus: TaskStatus, targetIndex: number, keep?: string[]];
    return: { success: boolean; error?: string; hookWarning?: string };
  };
  'task:check-worktree': { args: [projectPath: string, taskNumber: number]; return: CheckWorktreeResult };
  'task:recover': { args: [projectPath: string, taskNumber: number]; return: TaskWorktreeResult };
  'task:create-from-task': {
    args: [projectPath: string, parentTaskNumber: number, name?: string];
    return: TaskWorktreeResult;
  };
  'task:set-parent': {
    args: [projectPath: string, taskNumber: number, parentTaskNumber: number | null, mergeTarget?: string];
    return: { success: boolean; error?: string };
  };
  'task:save-attachment': {
    args: [data: Uint8Array, name: string];
    return: { success: boolean; path?: string; error?: string };
  };

  // ── Worktree ─────────────────────────────────────────────────────────
  'worktree:validate-branch-name': {
    args: [projectPath: string, branchName: string];
    return: { valid: boolean; error?: string };
  };
  'worktree:generate-branch-name': { args: [projectPath: string, name: string]; return: string };
  'worktree:list': { args: [projectPath: string]; return: WorktreeInfo[] };
  'worktree:get-diff': {
    args: [projectPath: string, worktreeBranch: string, targetBranch?: string];
    return: WorktreeDiffSummary | null;
  };
  'worktree:get-file-diff': {
    args: [gitPath: string, base: string, filePath: string, oldPath?: string, contextLines?: number];
    return: FileDiff | null;
  };
  'worktree:merge': { args: [projectPath: string, worktreeBranch: string]; return: GitMergeResult };
  'worktree:ship': {
    args: [projectPath: string, worktreeBranch: string, commitMessage?: string];
    return: { success: boolean; error?: string; conflictFiles?: string[]; mergedBranch?: string };
  };
  'worktree:list-branches': { args: [projectPath: string]; return: BranchInfo[] };
  'worktree:get-main-branch': { args: [projectPath: string]; return: string };

  // ── Hooks ────────────────────────────────────────────────────────────
  'hooks:get': { args: [projectPath: string]; return: ProjectHooks };
  'hooks:get-status': { args: [ptyId: string]; return: HookStatusEntry | null };
  'hooks:save': { args: [projectPath: string, hook: ScriptHook]; return: { success: boolean } };
  'hooks:delete': { args: [projectPath: string, hookType: HookType]; return: { success: boolean } };

  // ── Plan ─────────────────────────────────────────────────────────────
  'plan:read': { args: [planPath: string]; return: string | null };
  'plan:read-image': { args: [planPath: string, src: string]; return: string | null };
  'plan:watch': { args: [planPath: string]; return: { success: boolean } };
  'plan:unwatch': { args: [planPath: string]; return: void };
  'plan:check-files-exist': { args: [workspaceRoot: string, filePaths: string[]]; return: Record<string, boolean> };
  'plan:pick-file': { args: [defaultPath?: string]; return: { canceled: boolean; filePath: string | null } };
  'plan:list-files': { args: [dir: string]; return: MarkdownFile[] };

  // ── CLI panel ops (renderer → main reply for a cli:panel-op push) ─────
  'cli-panels:respond': { args: [requestId: number, response: CliPanelResponse]; return: void };
  'cli-tags:respond': { args: [requestId: number, response: CliTagResponse]; return: void };
  'cli-terminals:respond': { args: [requestId: number, response: CliTerminalResponse]; return: void };
  /** A window has a move to Done, and ends the task's sessions once its hook has started. */
  'cli-task-completed:taken': { args: [requestId: number]; return: void };
  'cli-asks:respond': { args: [requestId: number, response: CliAskResponse]; return: void };
  'cli-asks:ended': { args: [askId: string, run: AskRunEnd]; return: void };
  'capture:shot': { args: [requestId: number, shot: CaptureShot]; return: void };

  // ── Scripts ──────────────────────────────────────────────────────────
  'scripts:get-all': { args: [projectPath: string]; return: Script[] };
  'scripts:save': { args: [projectPath: string, script: Script]; return: { success: boolean; script?: Script } };
  'scripts:delete': { args: [projectPath: string, scriptId: string]; return: { success: boolean } };
  'scripts:reorder': { args: [projectPath: string, scriptIds: string[]]; return: { success: boolean } };

  // ── Global Settings ──────────────────────────────────────────────────
  'settings:get-global': { args: [key: string]; return: string | undefined };
  'settings:set-global': { args: [key: string, value: string]; return: { success: boolean } };

  // ── Onboarding ───────────────────────────────────────────────────────
  'onboarding:seed-task': { args: [projectPath: string]; return: { success: boolean } };

  // ── Health ───────────────────────────────────────────────────────────
  'health:check': { args: []; return: HealthStatus };
  'window:zoom': { args: [direction: import('../types').ZoomDirection]; return: void };
  'window:is-fullscreen': { args: []; return: boolean };
  'update:check': { args: []; return: void };
  'update:cancel': { args: []; return: void };
  'app:ouid-ready': { args: []; return: import('../types').LaunchTimes };
  'file-access:status': { args: []; return: { app: boolean; server: boolean } };
  'file-access:open-settings': { args: []; return: void };

  // ── Sandbox (cross-provider) ─────────────────────────────────────────
  'sandbox:status': { args: [projectPath: string]; return: SandboxProviderStatus[] };
  'sandbox:nono-profile': { args: [projectPath: string]; return: NonoProfile };
  'sandbox:choose-nono-profile': { args: [projectPath: string]; return: NonoProfile | null };
  'sandbox:set-nono-profile': { args: [projectPath: string, file: string]; return: NonoProfile };
  'sandbox:reset-nono-profile': { args: [projectPath: string]; return: NonoProfile };
  'sandbox:open-nono-profile': { args: [projectPath: string]; return: { success: boolean; error?: string } };
  'sandbox:custom-config': { args: [projectPath: string]; return: CustomSandboxConfig };
  'sandbox:set-custom-config': {
    args: [projectPath: string, config: CustomSandboxConfig];
    return: { success: boolean; error?: string };
  };

  // ── GitHub ───────────────────────────────────────────────────────────
  // Every one of these runs `gh` on the host from the main process. No token
  // is ever read, stored, or handed to a renderer or a sandbox guest.
  'github:availability': { args: [projectPath: string, recheck?: boolean]; return: GithubAvailability };
  'github:inbox': { args: [projectPath: string, after?: string]; return: InboxResult };
  'github:search-pull-requests': { args: [projectPath: string, query: string]; return: PullRequestSummary[] };
  'github:pull-request': { args: [projectPath: string, number: number]; return: PullRequestDetail };
  'github:pull-request-files': {
    args: [projectPath: string, number: number, baseSha: string, headSha: string];
    return: PullRequestFilesResult;
  };
  'github:pull-request-file-diff': {
    args: [
      projectPath: string,
      number: number,
      baseSha: string,
      headSha: string,
      filePath: string,
      contextLines?: number,
      oldPath?: string,
    ];
    return: FileDiff | null;
  };
  'github:pull-request-freshness': { args: [projectPath: string, number: number]; return: PullRequestFreshness };
  'github:pull-request-file-versions': {
    args: [projectPath: string, number: number, baseSha: string, headSha: string, filePath: string, oldPath?: string];
    return: PrFileVersions;
  };
  'github:lens': { args: [projectPath: string, prNumber: number, headSha: string]; return: StoredLens | null };
  'github:run-lens': {
    args: [projectPath: string, prNumber: number, lensId: string];
    return: { success: boolean; error?: string };
  };
  'github:viewed-files': { args: [projectPath: string, prNumber: number, headSha: string]; return: string[] };
  'github:set-file-viewed': {
    args: [projectPath: string, prNumber: number, headSha: string, path: string, viewed: boolean];
    return: string[];
  };
  'github:user-repos': { args: []; return: UserReposResult };
  'github:resolve-repo': { args: [identity: RepoIdentity]; return: ResolvedRepo };
  'github:issues': {
    args: [projectPath: string, page?: { group: GithubIssueListGroup; after: string }];
    return: GithubIssueList;
  };
  'github:search-issues': { args: [projectPath: string, query: string]; return: GithubIssueRow[] };
  'github:issue': { args: [projectPath: string, number: number]; return: IssueDetail };

  'github:link-task-issue': {
    args: [projectPath: string, taskNumber: number, issueNumber: number | null];
    return: { success: boolean; error?: string };
  };
  'github:detect-task-pr': { args: [projectPath: string, taskNumber: number]; return: { prNumber: number | null } };
  'github:detect-project-prs': { args: [projectPath: string]; return: { linked: number } };

  // ── Linear ───────────────────────────────────────────────────────────
  // The API key stays in the main process. These return who it belongs to and
  // what it can see; none of them returns the key.
  'linear:connection': { args: [projectPath?: string, recheck?: boolean]; return: LinearConnection };
  'linear:set-credential': {
    args: [apiKey: string, projectPath?: string];
    return: { success: boolean; error?: string };
  };
  'linear:availability': { args: [projectPath: string, recheck?: boolean]; return: LinearAvailability };
  'linear:set-scope': {
    args: [projectPath: string, scope: LinearScope | null];
    return: { success: boolean; error?: string };
  };
  'linear:issues': { args: [projectPath: string]; return: LinearIssueGroups | null };
  'linear:issue-page': {
    args: [projectPath: string, group: LinearGroupFilter, after: string];
    return: { issues: LinearIssueSummary[]; next: string | null };
  };
  'linear:search': { args: [projectPath: string, term: string]; return: LinearIssueSummary[] };
  'linear:issue': { args: [projectPath: string, id: string]; return: LinearIssueDetail };
  'linear:comment': {
    args: [projectPath: string, issueId: string, body: string];
    return: { success: boolean; error?: string };
  };
  'linear:move-issue': {
    args: [projectPath: string, issueId: string, stateId: string];
    return: { success: boolean; error?: string };
  };
  'linear:drafts': { args: [projectPath: string, issueId: string]; return: LinearCommentDraft[] };
  'linear:discard-draft': {
    args: [projectPath: string, draftId: string];
    return: { success: boolean; issueId?: string };
  };
  'linear:send-draft': { args: [projectPath: string, draftId: string]; return: { success: boolean; error?: string } };
  'linear:link-task': {
    args: [projectPath: string, taskNumber: number, identifier: string | null];
    return: { success: boolean; error?: string };
  };
  'linear:task-from-issue': {
    args: [projectPath: string, identifier: string];
    return: { success: boolean; error?: string; taskNumber?: number };
  };

  // ── Lenses ─────────────────────────────────────────────────────────
  // The project's named instructions and the agent that runs them.
  'lens:list': { args: [projectPath: string]; return: LensSummary[] };
  'lens:save': { args: [projectPath: string, lens: LensInput]; return: LensSummary };
  'lens:delete': { args: [projectPath: string, lensId: string]; return: { success: boolean } };
  'lens:agent': { args: [projectPath: string]; return: string | null };
  'lens:set-agent': { args: [projectPath: string, chosenId: string | null]; return: { success: boolean } };

  // A lens over a worktree's own diff, from the same lenses as a pull request's.
  'diff-lens:get': { args: [target: DiffLensTarget]; return: StoredLens | null };
  'diff-lens:run': { args: [target: DiffLensTarget, lensId: string]; return: { success: boolean; error?: string } };

  // ── Diff notes ─────────────────────────────────────────────────────
  // Notes on a worktree's own diff, keyed by the worktree rather than by a pull
  // request, since they are handed to the agent working in it rather than sent.
  'diff-notes:list': { args: [worktreePath: string, keep?: string[]]; return: DiffNote[] };
  'diff-notes:save': { args: [input: SaveDiffNoteInput]; return: { success: boolean } };
  'diff-notes:discard': { args: [id: string]; return: { success: boolean } };
  'diff-notes:clear': { args: [worktreePath: string]; return: { success: boolean } };
  'diff-folds:list': { args: [worktreePath: string]; return: string[] };
  'diff-folds:set': { args: [worktreePath: string, changes: DiffFoldChange[]]; return: string[] };

  // ── Analysis ───────────────────────────────────────────────────────
  'analysis:refresh': { args: [projectPath: string, force?: boolean]; return: void };
  'analysis:diff-signals': { args: [projectPath: string, paths: string[]]; return: DiffSignals | null };
  'analysis:overview': { args: [projectPath: string]; return: AnalysisOverview | null };

  'github:drafts': { args: [projectPath: string, prNumber: number, head?: PrHead]; return: ReviewDraft[] };
  'github:save-draft': { args: [projectPath: string, input: SaveDraftInput]; return: ReviewDraft };
  'github:discard-draft': { args: [projectPath: string, draftId: string]; return: { success: boolean } };
  'github:submit-review': {
    args: [projectPath: string, prNumber: number, event: ReviewEvent, body: string];
    return: { success: boolean; error?: string; url?: string };
  };
  'github:comment': {
    args: [projectPath: string, prNumber: number, body: string];
    return: { success: boolean; error?: string };
  };
  'github:reply-to-thread': {
    args: [projectPath: string, prNumber: number, commentId: number, body: string];
    return: { success: boolean; error?: string };
  };
  'github:delete-comment': {
    args: [projectPath: string, kind: CommentKind, commentId: number];
    return: { success: boolean; error?: string };
  };
  'github:resolve-thread': {
    args: [projectPath: string, threadId: string, resolved: boolean];
    return: { success: boolean; error?: string };
  };
  'github:create-pr': {
    args: [
      projectPath: string,
      taskNumber: number,
      options: { title?: string; body?: string; base?: string; draft?: boolean },
    ];
    return: { success: boolean; error?: string; url?: string; prNumber?: number };
  };
  'github:merge-pr': {
    args: [projectPath: string, prNumber: number, options: MergeOptions];
    return: { success: boolean; error?: string };
  };
  'github:close-pr': {
    args: [projectPath: string, prNumber: number, comment: string];
    return: { success: boolean; error?: string };
  };
  'github:leave-merge-queue': {
    args: [projectPath: string, prNumber: number];
    return: { success: boolean; error?: string };
  };
  'github:task-from-issue': {
    args: [projectPath: string, issueNumber: number];
    return: { success: boolean; error?: string; taskNumber?: number };
  };
  'github:task-from-pr': { args: [projectPath: string, prNumber: number]; return: PromoteToTaskResult };

  // ── Chat ─────────────────────────────────────────────────────────────
  /** On the machine `projectPath` is on; `fresh` skips the answer kept from the last minute. */
  'chat:probe': { args: [agent: ChatAgentId, projectPath?: string, fresh?: boolean]; return: DriverProbe };
  'chat:start': { args: [options: ChatStartOptions]; return: ChatSnapshot };
  'chat:news-since': { args: [seq: number]; return: import('../chat/preferences').FollowerNews[] };
  'chat:snapshot': { args: [id: string]; return: ChatSnapshot | null };
  /** Sessions running in the main process, for a reloaded window to put their cards back. */
  'chat:list-live': { args: []; return: ChatSessionInfo[] };
  /** Every running chat but Chat's, and the stored ones of chat cards; no transcripts. */
  'chat:list-cards': { args: []; return: import('../chat/model').CardSession[] };
  'chat:since': { args: [id: string, seq: number]; return: SequencedChatEvent[] | null };
  'chat:latest-for-task': { args: [projectPath: string, taskId: number]; return: ChatSnapshot | null };
  'chat:empty-for-task': { args: [projectPath: string, taskId: number]; return: ChatSessionInfo | null };
  'chat:card-chats': { args: [projectPath: string]; return: CardChatSummary[] };
  'chat:prompt': {
    args: [
      id: string,
      /** `typed` marks a message a person wrote in the composer, as opposed to one the app sent for them. */
      input: { text: string; attachments?: ChatAttachment[]; typed?: boolean },
      delivery: ChatDelivery,
    ];
    return: string;
  };
  'chat:answer': { args: [id: string, requestId: string, answer: ChatAnswer]; return: boolean };
  'chat:interrupt': { args: [id: string]; return: void };
  'chat:attachment-preview': { args: [path: string]; return: string | null };
  'chat:kept-image': { args: [sessionId: string, name: string]; return: string | null };
  'chat:local-image': { args: [sessionId: string, href: string]; return: string | null };
  /** Bytes, or null for a file that is gone or is not a file. */
  'chat:attachment-size': { args: [path: string]; return: number | null };
  'chat:set-model': { args: [id: string, model: string]; return: void };
  'chat:set-effort': { args: [id: string, effort: string]; return: void };
  'chat:set-mode': { args: [id: string, mode: string]; return: void };
  'chat:rewind': { args: [id: string, userMessageId: string]; return: void };
  'chat:compact': { args: [id: string]; return: void };
  /** Start a chat refused for want of a sandbox without one, on the user's say-so, for that chat alone. */
  'chat:run-unsandboxed': { args: [id: string]; return: void };
  /** A sign-in answers with the page to open in the browser. */
  'chat:mcp': { args: [id: string, action: McpAction]; return: string | null };
  'chat:stopBackground': { args: [id: string, taskId: string]; return: void };
  'chat:backgroundOutput': { args: [id: string, taskId: string]; return: string | null };
  'chat:fork': { args: [id: string]; return: ChatSnapshot };
  /** Stop the agent and keep the transcript; resolves once it has exited. */
  'chat:stop': { args: [id: string]; return: void };
  /** Stop whoever follows a task, by its `taskKey`, or a chat, by its id, hearing about it. */
  'chat:unfollow': { args: [subject: string]; return: void };
  /** A project's own chat, not a task's: those go with their task. */
  'chat:trash': { args: [id: string]; return: void };
  'chat:restore': { args: [id: string]; return: void };
  /** The app-wide chat, started or resumed under its settings. */
  'homeChat:start': { args: []; return: ChatSnapshot };
  /** Restart its agent on the same conversation, after its settings changed. */
  'homeChat:restart': { args: []; return: ChatSnapshot };
  'homeChat:reconfigure': { args: []; return: ChatSnapshot };
  /** Something the renderer saw that Chat should hear about, under one of its wake settings. */
  'homeChat:wake': {
    args: [event: WakeEvent | null, text: string, note: string, about: TaskRef | null];
    return: void;
  };
  /** A fresh conversation, which becomes the current one. */
  'homeChat:new': { args: [id?: string]; return: ChatSnapshot };
  /** Another of Chat's conversations, resumed as the current one. */
  'homeChat:switch': { args: [id: string]; return: ChatSnapshot };
  'homeChat:list': { args: []; return: HomeChatState };
  'homeChat:dir': { args: []; return: string };
  'homeChat:rename': { args: [id: string, title: string]; return: void };
  /** To the trash; the state after, with the open conversation moved on if it was the one. */
  'homeChat:delete': { args: [id: string]; return: HomeChatState };
  'homeChat:restore': { args: [id: string]; return: HomeChatState };
  'homeChat:pin': { args: [id: string]; return: HomeChatState };
  'homeChat:unpin': { args: [id: string]; return: HomeChatState };
  'homeChat:setPinned': { args: [ids: string[]]; return: HomeChatState };

  'trash:list': { args: []; return: TrashContents };
  /** Its branch goes too, unmerged commits and all. */
  'trash:purge-task': { args: [projectPath: string, taskNumber: number]; return: TaskPurgeResult };
  'trash:purge-chat': { args: [id: string]; return: void };
  'trash:empty': { args: []; return: void };

  'decisions:list': { args: []; return: Decision[] };

  // ── Overview: what every chat, task and automation is doing, kept current while a lease is held ──
  /**
   * Takes or renews a lease and answers the whole picture; `own` keeps it to this machine's part. Null from an
   * ouid that predates the Overview, which main stands in for.
   */
  'orchestration:watch': {
    args: [lease: string, own?: boolean];
    return: import('../orchestration/types').OrchestrationSnapshot | null;
  };
  /** False when the lease had lapsed, so the caller watches again. */
  'orchestration:renew': { args: [lease: string]; return: boolean };
  'orchestration:unwatch': { args: [lease: string]; return: void };
  'orchestration:task-git': {
    args: [projectPath: string, taskNumber: number];
    return: import('../orchestration/types').OrchTaskGit | null;
  };

  // ── Automations: each named by its folder, which an ssh:// path sends to its machine ──
  'automations:list': { args: []; return: import('../automations/types').AutomationSummary[] };
  'automations:get': { args: [folder: string]; return: import('../automations/types').AutomationView };
  'automations:runs': {
    args: [folder: string, limit?: number, before?: string];
    return: import('../automations/types').RunView[];
  };
  'automations:skipped': {
    args: [folder: string, since?: number];
    return: import('../automations/types').SkippedView[];
  };
  /** A run's row opened: it no longer needs the user. */
  /** Its page seen: a failing automation leaves Inbox until its state next changes. */
  'automations:seen': { args: [folder: string]; return: void };
  /** On this machine, or with `at`, an ssh:// path on another, the one it runs on. */
  'automations:create': {
    args: [body: Record<string, unknown>, at?: string];
    return: import('../automations/types').AutomationView & { secret?: string };
  };
  'automations:edit': {
    args: [folder: string, body: Record<string, unknown>];
    return: import('../automations/types').AutomationView & { secret?: string };
  };
  'automations:confirm': { args: [folder: string]; return: import('../automations/types').AutomationView };
  'automations:pause': { args: [folder: string]; return: import('../automations/types').AutomationView };
  'automations:resume': { args: [folder: string]; return: import('../automations/types').AutomationView };
  'automations:run': { args: [folder: string]; return: import('../automations/types').TriggerResult };
  'automations:delete': { args: [folder: string]; return: void };
  'automations:rotate-secret': { args: [folder: string]; return: { secret: string } };
  'automations:set-notes': { args: [folder: string, notes: string]; return: void };
  'automations:restore-notes': { args: [folder: string, runId: string]; return: void };
  /** From the window running a card's hook: it failed. */
  'automations:hook-failed': {
    args: [projectPath: string, taskNumber: number | null, hook: string, label: string, exitCode?: number];
    return: void;
  };

  // ── ouid ─────────────────────────────────────────────────────────────
  'ouid:status': { args: []; return: { version: string; pid: number; apiPort: number; draining: boolean } };
  'ouid:full-disk-access': { args: []; return: boolean };
  /** For the app: where it runs from now, which may have moved since it started this ouid. */
  'ouid:owner': { args: [resources: string]; return: void };
  /** Restart once no chat has a turn running; terminals carry on in their holders. */
  'ouid:restart': { args: []; return: void };
  /** Resolves once no chat has a turn running, then ouid exits without being started again. */
  'ouid:stop-for-update': { args: []; return: void };
  'e2e:api': { args: []; return: { url: string; token: string } };
  /** A sandboxed command's token in that terminal, or with `host`, the token a host chat or terminal is given. */
  'e2e:token-for': { args: [ptyId: string, host?: boolean]; return: string };
  'ouid:shutdown': { args: []; return: void };
  /** Where this machine's paths live, so another machine's ouid can tell them in what it relays. */
  'ouid:roots': { args: []; return: string[] };
  /** For the app: keys an Electron ouid left under `safeStorage`, which only the app can still decrypt. */
  'linear:legacy-keys': { args: []; return: Array<{ key: string; ciphertext: string }> };
  /** For the app: one of those keys, decrypted, for ouid to keep; its row goes once it is kept. */
  'linear:adopt-key': { args: [key: string, apiKey: string]; return: { adopted: boolean } };
  /** For the app: a project image squared for ouid, or null when it could not be decoded. */
  'project-icon:squared': { args: [id: number, png: Uint8Array | null]; return: void };
  'linear:relay-answer': {
    args: [id: number, answer: import('../types').RelayAnswer];
    return: void;
  };
  /** An API call another machine's ouid forwards here, answered with this machine's own authority. */
  'ouid:api': { args: [call: import('../types').ForwardedCall]; return: import('../types').ForwardedAnswer };
  'machines:list': { args: []; return: import('../types').MachineInfo[] };
  'machines:set-enabled': { args: [host: string, enabled: boolean]; return: import('../types').MachineInfo[] };
  /** A host or `user@host:port`, connected, installed and started; saved only once its ouid answers. */
  'machines:add': { args: [target: string, name?: string]; return: import('../types').MachineInfo[] };
  'machines:cancel-add': { args: [host: string]; return: import('../types').MachineInfo[] };
  'machines:remove': { args: [host: string, forget?: boolean]; return: import('../types').MachineRemoval };
  'machines:ssh-hosts': { args: []; return: import('../types').SshHost[] };
  /** Leave the ouid there running as it is, rather than restart it onto what was installed. */
  'machines:cancel-update': { args: [host: string]; return: import('../types').MachineInfo[] };
  /** Verify a nono for it again, and install it with this computer's ouid if that works. */
  'machines:retry-sandbox': { args: [host: string]; return: import('../types').MachineInfo[] };
  /** On a machine's own ouid: stop waiting to restart. */
  'ouid:cancel-restart': { args: []; return: boolean };
  /** Folders at a path on whichever machine it names, `~` for this one's home. */
  'fs:list-folder': { args: [path: string]; return: import('../types').FolderListing };
  /** Every machine's sessions, counted. */
  'sessions:summary': { args: []; return: import('../types').MachineSessions[] };
  /** This machine's sessions, counted; a remote ouid answers it for its own. */
  'sessions:local': { args: []; return: import('../types').MachineSessions };
  /** End a terminal or chat, with what runs beside it. */
  'sessions:end': { args: [sessionId: string]; return: void };
  /** End what runs on a task but the sessions in `keep`, for a move to Done that waited on its hook. */
  'sessions:end-task': { args: [projectPath: string, taskNumber: number, keep: string[]]; return: void };
  /** Kill every terminal and chat on one machine, or all, and count what is left. */
  /** `''` is this computer alone. */
  'sessions:stop-all': { args: [host?: string | null]; return: { left: number } };
  /** Kill this machine's own terminals and chats; a remote ouid answers it for its own. */
  'sessions:stop-local': { args: []; return: { left: number } };
  'power:status': { args: []; return: import('../types').KeepAwakeStatus };
  /** Copy this computer's ouid there: the first time, or an update of an older one, drained. */
  'machines:install': { args: [host: string]; return: import('../types').MachineInfo[] };
  /** Trust the ouid that now answers there in place of the one trusted before. */
  'machines:trust': { args: [host: string]; return: import('../types').MachineInfo[] };
  'machines:connect': { args: [host: string]; return: import('../types').MachineInfo[] };
  /** Asks each connected machine again which agents it has and whether they are signed in. */
  'machines:refresh-agents': { args: []; return: void };
  /** The ssh command that logs in once for every connection to it, run in a terminal here. */
  'machines:login-command': { args: [host: string]; return: { command: string; cwd: string } };
  'machines:set-option': {
    args: [host: string, option: import('../types').MachineOption, on: boolean];
    return: import('../types').MachineInfo[];
  };
  /** On a machine's own ouid: whether it keeps running after logout, and the command that would make it. */
  'ouid:linger': { args: []; return: { keeps: boolean; command?: string } };
  /** On a machine's own ouid: start it when the machine boots, or stop doing so. */
  'ouid:start-at-boot': { args: [on: boolean]; return: void };
  /** On a machine's own ouid: an SSH agent a connection brought, for its terminals and chats to use. */
  'ouid:agent-socket': { args: [socket: string]; return: void };
  'card:states': { args: []; return: Record<string, import('../types').CardState> };
  'decisions:decide': { args: [id: string, choice: DecisionChoice]; return: boolean };
}

/**
 * Send channels: renderer fires via ipcRenderer.send(), main receives via ipcMain.on().
 * Fire-and-forget — no response.
 */
export interface IpcSendContract {
  'pty:write': { args: [ptyId: string, data: string] };
  'pty:resize': { args: [ptyId: string, cols: number, rows: number] };
  /** Asked by an app from before `sessions:end`. */
  'pty:kill': { args: [ptyId: string] };
  'pty:set-label': { args: [ptyId: string, label: string] };
  /** A card's panels and layout, and when it was last in front, kept with its terminal. */
  /** A card's layout and when it was last in front, or null once the card is closed. */
  'card:set-state': { args: [id: string, state: import('../types').CardState | null] };
  'renderer:listening': { args: [] };
  /** From the app: its window closed or is loading again, and with it went whatever waited there on the user. */
  'sessions:window-gone': { args: [] };
}

/**
 * Push channels: main fires via webContents.send(), renderer receives via ipcRenderer.on().
 *
 * Note: Dynamic per-PTY channels (pty:data:${ptyId}, pty:exit:${ptyId}) are not
 * included here because their channel names are constructed at runtime. They are
 * handled directly in preload.ts and ptyManager.ts.
 */
export interface IpcPushContract {
  'chat:event': { args: [sessionId: string, event: SequencedChatEvent] };
  /** Something a chat that follows the subject hears about, on whichever machine that chat runs. */
  'chat:news': { args: [news: import('../chat/preferences').FollowerNews] };
  /** A task changed column, for a machine whose Chat may follow it. */
  'task:status': { args: [change: import('../taskEvents').TaskStatusChange] };
  /** A task, or with no number a whole project, went away: every window closes its cards and drops its rows. */
  'sessions:ended': { args: [ended: import('../endedScope').SessionsEnded] };
  /** A card's chat not running has a message waiting for it. */
  'chat:wanted': { args: [sessionId: string] };
  /** Chat's conversations or the current one changed. */
  'homeChat:changed': { args: [state: HomeChatState] };
  'decisions:changed': { args: [decisions: Decision[]] };
  /** Something about an automation changed, on the machine that sent it. */
  'automations:changed': { args: [] };
  'orchestration:patch': { args: [patch: import('../orchestration/types').OrchestrationPatch] };
  'orchestration:message': { args: [message: import('../orchestration/types').OrchestrationMessage] };
  /** A terminal whose holder was lost started again under the same id; its card reattaches. */
  'pty:restarted': { args: [ptyId: string] };
  /** The app lost ouid and found it again: every card reattaches to its terminal or chat. */
  'ouid:reconnected': { args: [] };
  /** From the app: ouid is failing, or no longer is. */
  'ouid:failed': { args: [failure: import('../types').OuidFailure | null] };
  'machines:changed': { args: [machines: import('../types').MachineInfo[]] };
  'power:changed': { args: [status: import('../types').KeepAwakeStatus] };
  /** From the app, Dock or menu bar menu: ask, in the window, before stopping everything. */
  'sessions:confirm-stop-all': { args: [] };
  /** From the menu bar menu: bring a terminal or chat to the front. */
  'sessions:focus': { args: [sessionId: string, projectPath: string] };
  /** Settings… in the app menu. */
  'open-settings': { args: [] };
  'fullscreen-change': { args: [isFullscreen: boolean] };
  /** A swipe across the trackpad, or the back or forward key a Windows mouse sends as an app command. */
  navigate: { args: [direction: 'back' | 'forward'] };
  /** Zoom pressed, for whatever has focus: a browser tab, a terminal, or else the window. */
  zoom: { args: [direction: import('../types').ZoomDirection, windowLevel: number] };
  'agent-hook-status': { args: [ptyId: string, status: import('../hookStatus').HookStatus] };
  'cli:panel-op': { args: [op: CliPanelOp] };
  'cli:tag-op': { args: [op: CliTagOp] };
  'cli:terminal-op': { args: [op: CliTerminalOp] };
  'cli:ask-op': { args: [op: CliAskOp] };
  'plan:content-changed': { args: [planPath: string, content: string] };
  health: { args: [status: HealthStatus] };
  'update-available': { args: [info: { version: string; url: string }] };
  'update-status': { args: [status: import('../types').UpdateStatus] };
  'shell-unsupported': { args: [info: { shell: string }] };
  'sandbox-launch-failed': { args: [info: SandboxLaunchFailedPayload] };
  'terminal-sandbox': { args: [info: TerminalSandboxPayload] };
  /** Every clone on the machine whose `home` it is; other machines' clones are pushed by them. */
  'clone:changed': { args: [jobs: CloneJob[], home: string] };
  'clone:landed': { args: [projectPath: string] };
  'whats-new': { args: [info: { version: string; notes: string }] };
  'show-about': { args: [info: { version: string }] };
  'cli-change': {
    args: [
      payload: {
        project: string;
        action: string;
        /** First path segment of the mutated route ('tasks', 'scripts', 'hooks', …). */
        resource: string;
        message?: string;
        ts: number;
      },
    ];
  };
  /** A CLI theme mutation wrote global settings — re-read and re-apply. */
  'cli:theme-changed': { args: [] };
  /** The CLI changed Chat's settings, after restarting Chat where the change needed it. */
  'cli:chat-settings-changed': { args: [] };
  'cli:task-started': {
    args: [
      payload: {
        project: string;
        taskNumber: number;
        worktreePath: string;
        branch: string;
        createdAt: string;
      } & CliMove,
    ];
  };
  'cli:task-completed': {
    args: [
      payload: {
        project: string;
        taskNumber: number;
        /** Set where the task's sessions wait on this: answered with `cli-task-completed:taken`. */
        requestId?: number;
        /** Full task record fetched server-side, so the renderer doesn't need to
         *  look it up in projectStore.tasks (which only holds the *active*
         *  project's tasks — would miss when the user is viewing a different project). */
        task: TaskWithWorkspace;
      } & CliMove,
    ];
  };
  'cli:task-transitioned': {
    args: [
      payload: {
        project: string;
        taskNumber: number;
        /** Status before the CLI write — disambiguates start vs continue. */
        origStatus: TaskStatus;
        /** Status the CLI just wrote (in_progress or in_review). */
        newStatus: TaskStatus;
        /** Full task record fetched server-side (same rationale as cli:task-completed). */
        task: TaskWithWorkspace;
      } & CliMove,
    ];
  };
  'capture:navigate': { args: [payload: CaptureNavigatePayload] };
  /** For the app, which holds the window: take a screenshot of it and answer on `capture:shot`. */
  'capture:shoot': { args: [request: CaptureShotRequest] };
  /** A review draft was written or discarded outside the renderer (the CLI). */
  'github:drafts-changed': { args: [payload: GithubDraftsChangedPayload] };
  /** The same, for a comment staged against a Linear issue. */
  'linear:drafts-changed': { args: [payload: LinearDraftsChangedPayload] };
  /** Every picker and list holds its own copy of `lens:list`, so each reads again. */
  'lens:list-changed': { args: [projectPath: string] };
  /**
   * A run over one diff ended, for a pane that did not start it: a renderer
   * reloaded mid-run, or an agent writing over the CLI. One channel for every
   * kind of diff, the payload's key naming which.
   */
  'lens:changed': { args: [payload: LensChangedPayload] };
}
