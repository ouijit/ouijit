// See the Electron documentation for details on how to use preload scripts:
// https://www.electronjs.org/docs/latest/tutorial/process-model#preload-scripts

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { HomeChatState, TaskRef, WakeEvent } from './chat/preferences';
import type { AskRunEnd, Decision, DecisionChoice } from './ask';
import type { IpcInvokeContract, IpcSendContract, IpcPushContract } from './ipc/contract';
import type { DiffDefaults } from './git';
import type { SessionsEnded } from './endedScope';
import type {
  PtyId,
  PtySpawnOptions,
  RepoIdentity,
  CloneProjectOptions,
  CloneJob,
  CreateProjectOptions,
  FolderPickerOptions,
  ProjectsFolderChangeAction,
  TaskStatus,
  ScriptHook,
  HookType,
  Script,
  CliHookControl,
  TaskWithWorkspace,
  CustomSandboxConfig,
  SandboxLaunchFailedPayload,
  TerminalSandboxPayload,
  CliPanelOp,
  CliPanelResponse,
  CliTagOp,
  CliTagResponse,
  CliTerminalOp,
  CliTerminalResponse,
  CliAskOp,
  CliAskResponse,
  DiffFoldChange,
} from './types';
import type { CaptureNavigatePayload } from './capture/types';
import type {
  CommentKind,
  ReviewEvent,
  MergeOptions,
  GithubDraftsChangedPayload,
  SaveDraftInput,
  PrHead,
  GithubIssueListGroup,
} from './github/types';
import type { LinearDraftsChangedPayload, LinearGroupFilter, LinearScope } from './linear/types';
import type { LensInput } from './lens/config';
import type { SaveDiffNoteInput } from './diffNotes';
import type { OrchestrationMessage, OrchestrationPatch } from './orchestration/types';
import type { DiffLensTarget } from './lens/worktreeSubject';
import type { LensChangedPayload } from './lens/subjectKeys';
import type { ChatAgentId, ChatAnswer, ChatAttachment, McpAction, SequencedChatEvent } from './chat/model';
import type { ChatDelivery, ChatStartOptions } from './chat/startOptions';

// ── Typed IPC helpers ───────────────────────────────────────────────────────
// These ensure channel names, argument types, and return types are all
// checked against the IPC contract at compile time.

// main binds ouid's channels once ouid answers, and the window opens before that: what is asked sooner waits, in order.
let ouidAnswered = false;
const ouidReady: Promise<import('./types').LaunchTimes> = ipcRenderer.invoke('app:ouid-ready').then((times) => {
  ouidAnswered = true;
  return times;
});

function typedInvoke<C extends keyof IpcInvokeContract>(
  channel: C,
  ...args: IpcInvokeContract[C]['args']
): Promise<IpcInvokeContract[C]['return']> {
  if (ouidAnswered) return ipcRenderer.invoke(channel, ...args);
  return ouidReady.then(() => ipcRenderer.invoke(channel, ...args));
}

function typedSend<C extends keyof IpcSendContract>(channel: C, ...args: IpcSendContract[C]['args']): void {
  if (ouidAnswered) ipcRenderer.send(channel, ...args);
  else void ouidReady.then(() => ipcRenderer.send(channel, ...args));
}

function typedListen<C extends keyof IpcPushContract>(
  channel: C,
  callback: (...args: IpcPushContract[C]['args']) => void,
): () => void {
  const handler = (_event: Electron.IpcRendererEvent, ...args: unknown[]) =>
    (callback as (...a: unknown[]) => void)(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

// About can open a window from cold, and main's push then lands before React
// has subscribed, so the first subscriber is handed what arrived unclaimed.
type AboutInfo = IpcPushContract['show-about']['args'][0];
let unclaimedAbout: AboutInfo | undefined;
let aboutSubscribers = 0;
ipcRenderer.on('show-about', (_event, info: AboutInfo) => {
  if (aboutSubscribers === 0) unclaimedAbout = info;
});

// Stop All Sessions… can open a window from cold too.
let unclaimedStopAll = false;
let stopAllSubscribers = 0;
ipcRenderer.on('sessions:confirm-stop-all', () => {
  if (stopAllSubscribers === 0) unclaimedStopAll = true;
});

function listenConfirmStopAll(callback: () => void): () => void {
  stopAllSubscribers++;
  if (unclaimedStopAll) {
    unclaimedStopAll = false;
    callback();
  }
  const unsubscribe = typedListen('sessions:confirm-stop-all', callback);
  return () => {
    stopAllSubscribers--;
    unsubscribe();
  };
}

function listenShowAbout(callback: (info: AboutInfo) => void): () => void {
  aboutSubscribers++;
  if (unclaimedAbout) {
    callback(unclaimedAbout);
    unclaimedAbout = undefined;
  }
  const unsubscribe = typedListen('show-about', callback);
  return () => {
    aboutSubscribers--;
    unsubscribe();
  };
}

// ── Exposed API ─────────────────────────────────────────────────────────────
// Expose protected methods that allow the renderer process to use
// ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('api', {
  getProjects: () => typedInvoke('get-projects'),
  openProject: (path: string) => typedInvoke('open-project', path),
  openInFinder: (path: string) => typedInvoke('open-in-finder', path),
  fileAccess: {
    status: () => typedInvoke('file-access:status'),
    openSettings: () => typedInvoke('file-access:open-settings'),
  },
  openFileInEditor: (projectPath: string, workspaceRoot: string, filePath: string, line?: number) =>
    typedInvoke('open-file-in-editor', projectPath, workspaceRoot, filePath, line),
  openExternal: (url: string) => typedInvoke('open-external', url),
  refreshProjects: () => typedInvoke('refresh-projects'),
  createProject: (options: CreateProjectOptions) => typedInvoke('create-project', options),
  startClone: (options: CloneProjectOptions) => typedInvoke('clone:start', options),
  listClones: () => typedInvoke('clone:list'),
  cancelClone: (projectPath: string) => typedInvoke('clone:cancel', projectPath),
  retryClone: (projectPath: string) => typedInvoke('clone:retry', projectPath),
  onClonesChanged: (callback: (jobs: CloneJob[], home: string) => void) => typedListen('clone:changed', callback),
  onCloneLanded: (callback: (projectPath: string) => void) => typedListen('clone:landed', callback),
  rendererListening: () => typedSend('renderer:listening'),
  listGithubRepos: () => typedInvoke('github:user-repos'),
  resolveGithubRepo: (identity: RepoIdentity) => typedInvoke('github:resolve-repo', identity),
  showFolderPicker: (options?: FolderPickerOptions) => typedInvoke('show-folder-picker', options),
  getDefaultProjectsFolder: (on?: string) => typedInvoke('projects:get-default-folder', on),
  prepareProjectsFolderChange: (newFolder: string) => typedInvoke('projects:prepare-folder-change', newFolder),
  applyProjectsFolderChange: (newFolder: string, action: ProjectsFolderChangeAction) =>
    typedInvoke('projects:apply-folder-change', newFolder, action),
  addProject: (folderPath: string) => typedInvoke('add-project', folderPath),
  initGitRepo: (folderPath: string, initialCommit?: boolean) => typedInvoke('init-git-repo', folderPath, initialCommit),
  removeProject: (folderPath: string) => typedInvoke('remove-project', folderPath),
  reorderProjects: (paths: string[]) => typedInvoke('reorder-projects', paths),
  setProjectIconColor: (projectPath: string, color: string | null) =>
    typedInvoke('settings:set-project-icon-color', projectPath, color),
  setProjectIcon: (projectPath: string, image: Uint8Array) => typedInvoke('project:set-icon', projectPath, image),
  clearProjectIcon: (projectPath: string) => typedInvoke('project:clear-icon', projectPath),

  getGitStatus: (projectPath: string) => typedInvoke('get-git-status', projectPath),
  getGitFileStatus: (gitPath: string, diffBase?: string, defaults?: DiffDefaults) =>
    typedInvoke('get-git-file-status', gitPath, diffBase, defaults),
  getGitDropdownInfo: (projectPath: string) => typedInvoke('get-git-dropdown-info', projectPath),
  listDiffBases: (projectPath: string) => typedInvoke('git-diff-bases', projectPath),
  fetchDiffBase: (projectPath: string, ref: string) => typedInvoke('git-fetch-diff-base', projectPath, ref),
  gitCheckout: (projectPath: string, branchName: string) => typedInvoke('git-checkout', projectPath, branchName),
  gitCreateBranch: (projectPath: string, branchName: string) =>
    typedInvoke('git-create-branch', projectPath, branchName),
  gitMergeIntoMain: (projectPath: string) => typedInvoke('git-merge-into-main', projectPath),
  getFileDiff: (projectPath: string, filePath: string, contextLines: number | undefined, untracked: boolean) =>
    typedInvoke('get-file-diff', projectPath, filePath, contextLines, untracked),

  pty: {
    spawn: (options: PtySpawnOptions) => typedInvoke('pty:spawn', options),
    write: (ptyId: PtyId, data: string) => typedSend('pty:write', ptyId, data),
    resize: (ptyId: PtyId, cols: number, rows: number) => typedSend('pty:resize', ptyId, cols, rows),
    setLabel: (ptyId: PtyId, label: string) => typedSend('pty:set-label', ptyId, label),
    getActiveSessions: () => typedInvoke('pty:get-active-sessions'),
    reconnect: (ptyId: PtyId) => typedInvoke('pty:reconnect', ptyId),
    onRestarted: (callback: (ptyId: PtyId) => void) => typedListen('pty:restarted', callback),

    // Dynamic per-PTY channels — not in the contract since names are constructed at runtime
    onData: (ptyId: PtyId, callback: (data: string) => void): (() => void) => {
      const channel = `pty:data:${ptyId}`;
      const handler = (_event: Electron.IpcRendererEvent, data: string) => callback(data);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    onExit: (ptyId: PtyId, callback: (exitCode: number, killed: boolean) => void): (() => void) => {
      const channel = `pty:exit:${ptyId}`;
      const handler = (_event: Electron.IpcRendererEvent, exitCode: number, how?: { killed?: boolean }) =>
        callback(exitCode, how?.killed === true);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
  },

  chat: {
    probe: (agent: ChatAgentId, projectPath?: string, fresh?: boolean) =>
      typedInvoke('chat:probe', agent, projectPath, fresh),
    start: (options: ChatStartOptions) => typedInvoke('chat:start', options),
    snapshot: (id: string) => typedInvoke('chat:snapshot', id),
    listLive: () => typedInvoke('chat:list-live'),
    listCards: () => typedInvoke('chat:list-cards'),
    since: (id: string, seq: number) => typedInvoke('chat:since', id, seq),
    latestForTask: (projectPath: string, taskId: number) => typedInvoke('chat:latest-for-task', projectPath, taskId),
    emptyForTask: (projectPath: string, taskId: number) => typedInvoke('chat:empty-for-task', projectPath, taskId),
    cardChats: (projectPath: string) => typedInvoke('chat:card-chats', projectPath),
    prompt: (
      id: string,
      input: { text: string; attachments?: ChatAttachment[]; typed?: boolean },
      delivery: ChatDelivery = 'auto',
    ) => typedInvoke('chat:prompt', id, input, delivery),
    answer: (id: string, requestId: string, answer: ChatAnswer) => typedInvoke('chat:answer', id, requestId, answer),
    interrupt: (id: string) => typedInvoke('chat:interrupt', id),
    attachmentPreview: (path: string) => typedInvoke('chat:attachment-preview', path),
    keptImage: (id: string, name: string) => typedInvoke('chat:kept-image', id, name),
    localImage: (id: string, href: string) => typedInvoke('chat:local-image', id, href),
    attachmentSize: (path: string) => typedInvoke('chat:attachment-size', path),
    setModel: (id: string, model: string) => typedInvoke('chat:set-model', id, model),
    setEffort: (id: string, effort: string) => typedInvoke('chat:set-effort', id, effort),
    mcp: (id: string, action: McpAction) => typedInvoke('chat:mcp', id, action),
    setMode: (id: string, mode: string) => typedInvoke('chat:set-mode', id, mode),
    rewind: (id: string, userMessageId: string) => typedInvoke('chat:rewind', id, userMessageId),
    compact: (id: string) => typedInvoke('chat:compact', id),
    runUnsandboxed: (id: string) => typedInvoke('chat:run-unsandboxed', id),
    stopBackground: (id: string, taskId: string) => typedInvoke('chat:stopBackground', id, taskId),
    backgroundOutput: (id: string, taskId: string) => typedInvoke('chat:backgroundOutput', id, taskId),
    fork: (id: string) => typedInvoke('chat:fork', id),
    stop: (id: string) => typedInvoke('chat:stop', id),
    unfollow: (subject: string) => typedInvoke('chat:unfollow', subject),
    trash: (id: string) => typedInvoke('chat:trash', id),
    restore: (id: string) => typedInvoke('chat:restore', id),
    onEvent: (callback: (sessionId: string, event: SequencedChatEvent) => void) => typedListen('chat:event', callback),
    onWanted: (callback: (sessionId: string) => void) => typedListen('chat:wanted', callback),
  },

  orchestration: {
    watch: (lease: string) => typedInvoke('orchestration:watch', lease),
    renew: (lease: string) => typedInvoke('orchestration:renew', lease),
    unwatch: (lease: string) => typedInvoke('orchestration:unwatch', lease),
    taskGit: (projectPath: string, taskNumber: number) =>
      typedInvoke('orchestration:task-git', projectPath, taskNumber),
    onPatch: (callback: (patch: OrchestrationPatch) => void) => typedListen('orchestration:patch', callback),
    onMessage: (callback: (message: OrchestrationMessage) => void) => typedListen('orchestration:message', callback),
  },

  automations: {
    list: () => typedInvoke('automations:list'),
    get: (folder: string) => typedInvoke('automations:get', folder),
    runs: (folder: string, limit?: number, before?: string) => typedInvoke('automations:runs', folder, limit, before),
    skipped: (folder: string, since?: number) => typedInvoke('automations:skipped', folder, since),
    seen: (folder: string) => typedInvoke('automations:seen', folder),
    create: (body: Record<string, unknown>, at?: string) => typedInvoke('automations:create', body, at),
    edit: (folder: string, body: Record<string, unknown>) => typedInvoke('automations:edit', folder, body),
    confirm: (folder: string) => typedInvoke('automations:confirm', folder),
    pause: (folder: string) => typedInvoke('automations:pause', folder),
    resume: (folder: string) => typedInvoke('automations:resume', folder),
    run: (folder: string) => typedInvoke('automations:run', folder),
    delete: (folder: string) => typedInvoke('automations:delete', folder),
    rotateSecret: (folder: string) => typedInvoke('automations:rotate-secret', folder),
    setNotes: (folder: string, notes: string) => typedInvoke('automations:set-notes', folder, notes),
    restoreNotes: (folder: string, runId: string) => typedInvoke('automations:restore-notes', folder, runId),
    hookFailed: (projectPath: string, taskNumber: number | null, hook: string, label: string, exitCode?: number) =>
      typedInvoke('automations:hook-failed', projectPath, taskNumber, hook, label, exitCode),
    onChanged: (callback: () => void) => typedListen('automations:changed', callback),
  },

  homeChat: {
    start: () => typedInvoke('homeChat:start'),
    restart: () => typedInvoke('homeChat:restart'),
    reconfigure: () => typedInvoke('homeChat:reconfigure'),
    wake: (event: WakeEvent | null, text: string, note: string, about?: TaskRef | null) =>
      typedInvoke('homeChat:wake', event, text, note, about ?? null),
    create: (id?: string) => typedInvoke('homeChat:new', id),
    switch: (id: string) => typedInvoke('homeChat:switch', id),
    list: () => typedInvoke('homeChat:list'),
    dir: () => typedInvoke('homeChat:dir'),
    rename: (id: string, title: string) => typedInvoke('homeChat:rename', id, title),
    delete: (id: string) => typedInvoke('homeChat:delete', id),
    restore: (id: string) => typedInvoke('homeChat:restore', id),
    pin: (id: string) => typedInvoke('homeChat:pin', id),
    unpin: (id: string) => typedInvoke('homeChat:unpin', id),
    setPinned: (ids: string[]) => typedInvoke('homeChat:setPinned', ids),
    onChanged: (callback: (state: HomeChatState) => void) => typedListen('homeChat:changed', callback),
  },

  trash: {
    list: () => typedInvoke('trash:list'),
    purgeTask: (projectPath: string, taskNumber: number) => typedInvoke('trash:purge-task', projectPath, taskNumber),
    purgeChat: (id: string) => typedInvoke('trash:purge-chat', id),
    empty: () => typedInvoke('trash:empty'),
  },

  worktree: {
    validateBranchName: (projectPath: string, branchName: string) =>
      typedInvoke('worktree:validate-branch-name', projectPath, branchName),
    generateBranchName: (projectPath: string, name: string) =>
      typedInvoke('worktree:generate-branch-name', projectPath, name),
    list: (projectPath: string) => typedInvoke('worktree:list', projectPath),
    getDiff: (projectPath: string, worktreeBranch: string, targetBranch?: string) =>
      typedInvoke('worktree:get-diff', projectPath, worktreeBranch, targetBranch),
    getFileDiff: (gitPath: string, base: string, filePath: string, oldPath?: string, contextLines?: number) =>
      typedInvoke('worktree:get-file-diff', gitPath, base, filePath, oldPath, contextLines),
    merge: (projectPath: string, worktreeBranch: string) => typedInvoke('worktree:merge', projectPath, worktreeBranch),
    ship: (projectPath: string, worktreeBranch: string, commitMessage?: string) =>
      typedInvoke('worktree:ship', projectPath, worktreeBranch, commitMessage),
    listBranches: (projectPath: string) => typedInvoke('worktree:list-branches', projectPath),
    getMainBranch: (projectPath: string) => typedInvoke('worktree:get-main-branch', projectPath),
  },

  task: {
    create: (projectPath: string, name?: string, prompt?: string) =>
      typedInvoke('task:create', projectPath, name, prompt),
    createAndStart: (projectPath: string, name?: string, prompt?: string, branchName?: string) =>
      typedInvoke('task:create-and-start', projectPath, name, prompt, branchName),
    start: (projectPath: string, taskNumber: number, branchName?: string) =>
      typedInvoke('task:start', projectPath, taskNumber, branchName),
    getAll: (projectPath: string) => typedInvoke('task:get-all', projectPath),
    getByNumber: (projectPath: string, taskNumber: number) =>
      typedInvoke('task:get-by-number', projectPath, taskNumber),
    setStatus: (projectPath: string, taskNumber: number, status: TaskStatus, keep?: string[]) =>
      typedInvoke('task:set-status', projectPath, taskNumber, status, keep),
    trash: (projectPath: string, taskNumber: number) => typedInvoke('task:trash', projectPath, taskNumber),
    trashRisk: (projectPath: string, taskNumber: number) => typedInvoke('task:trash-risk', projectPath, taskNumber),
    restore: (projectPath: string, taskNumber: number) => typedInvoke('task:restore', projectPath, taskNumber),
    setMergeTarget: (projectPath: string, taskNumber: number, mergeTarget: string) =>
      typedInvoke('task:set-merge-target', projectPath, taskNumber, mergeTarget),
    setSurface: (projectPath: string, taskNumber: number, surface: 'terminal' | 'chat') =>
      typedInvoke('task:set-surface', projectPath, taskNumber, surface),
    setName: (projectPath: string, taskNumber: number, name: string) =>
      typedInvoke('task:set-name', projectPath, taskNumber, name),
    setDescription: (projectPath: string, taskNumber: number, description: string) =>
      typedInvoke('task:set-description', projectPath, taskNumber, description),
    reorder: (projectPath: string, taskNumber: number, newStatus: TaskStatus, targetIndex: number, keep?: string[]) =>
      typedInvoke('task:reorder', projectPath, taskNumber, newStatus, targetIndex, keep),
    checkWorktree: (projectPath: string, taskNumber: number) =>
      typedInvoke('task:check-worktree', projectPath, taskNumber),
    recover: (projectPath: string, taskNumber: number) => typedInvoke('task:recover', projectPath, taskNumber),
    createFromTask: (projectPath: string, parentTaskNumber: number, name?: string) =>
      typedInvoke('task:create-from-task', projectPath, parentTaskNumber, name),
    setParent: (projectPath: string, taskNumber: number, parentTaskNumber: number | null, mergeTarget?: string) =>
      typedInvoke('task:set-parent', projectPath, taskNumber, parentTaskNumber, mergeTarget),
    saveAttachment: (data: Uint8Array, name: string) => typedInvoke('task:save-attachment', data, name),
  },

  hooks: {
    get: (projectPath: string) => typedInvoke('hooks:get', projectPath),
    save: (projectPath: string, hook: ScriptHook) => typedInvoke('hooks:save', projectPath, hook),
    delete: (projectPath: string, hookType: HookType) => typedInvoke('hooks:delete', projectPath, hookType),
  },

  scripts: {
    getAll: (projectPath: string) => typedInvoke('scripts:get-all', projectPath),
    save: (projectPath: string, script: Script) => typedInvoke('scripts:save', projectPath, script),
    delete: (projectPath: string, scriptId: string) => typedInvoke('scripts:delete', projectPath, scriptId),
    reorder: (projectPath: string, scriptIds: string[]) => typedInvoke('scripts:reorder', projectPath, scriptIds),
  },

  onFullscreenChange: (callback: (isFullscreen: boolean) => void) => typedListen('fullscreen-change', callback),
  onNavigate: (callback: (direction: 'back' | 'forward') => void) => typedListen('navigate', callback),
  onZoom: (callback: (direction: import('./types').ZoomDirection, windowLevel: number) => void) =>
    typedListen('zoom', callback),
  zoomWindow: (direction: import('./types').ZoomDirection) => typedInvoke('window:zoom', direction),
  isFullscreen: () => typedInvoke('window:is-fullscreen'),
  whenOuidReady: () => ouidReady,

  agentHooks: {
    onStatus: (callback: (ptyId: string, status: string) => void) => typedListen('agent-hook-status', callback),
    getStatus: (ptyId: string) => typedInvoke('hooks:get-status', ptyId),
  },

  plan: {
    read: (planPath: string) => typedInvoke('plan:read', planPath),
    readImage: (planPath: string, src: string) => typedInvoke('plan:read-image', planPath, src),
    watch: (planPath: string) => typedInvoke('plan:watch', planPath),
    unwatch: (planPath: string) => typedInvoke('plan:unwatch', planPath),
    onContentChanged: (callback: (planPath: string, content: string) => void) =>
      typedListen('plan:content-changed', callback),
    checkFilesExist: (workspaceRoot: string, filePaths: string[]) =>
      typedInvoke('plan:check-files-exist', workspaceRoot, filePaths),
    pickFile: (defaultPath?: string) => typedInvoke('plan:pick-file', defaultPath),
    listFiles: (dir: string) => typedInvoke('plan:list-files', dir),
  },

  cliPanels: {
    onOp: (callback: (op: CliPanelOp) => void) => typedListen('cli:panel-op', callback),
    respond: (requestId: number, response: CliPanelResponse) => typedInvoke('cli-panels:respond', requestId, response),
  },

  cliTags: {
    onOp: (callback: (op: CliTagOp) => void) => typedListen('cli:tag-op', callback),
    respond: (requestId: number, response: CliTagResponse) => typedInvoke('cli-tags:respond', requestId, response),
  },

  cliTerminals: {
    onOp: (callback: (op: CliTerminalOp) => void) => typedListen('cli:terminal-op', callback),
    respond: (requestId: number, response: CliTerminalResponse) =>
      typedInvoke('cli-terminals:respond', requestId, response),
  },

  cliAsks: {
    onOp: (callback: (op: CliAskOp) => void) => typedListen('cli:ask-op', callback),
    respond: (requestId: number, response: CliAskResponse) => typedInvoke('cli-asks:respond', requestId, response),
    ended: (askId: string, run: AskRunEnd) => typedInvoke('cli-asks:ended', askId, run),
  },

  decisions: {
    list: () => typedInvoke('decisions:list'),
    decide: (id: string, choice: DecisionChoice) => typedInvoke('decisions:decide', id, choice),
    onChange: (callback: (decisions: Decision[]) => void) => typedListen('decisions:changed', callback),
  },

  globalSettings: {
    get: (key: string) => typedInvoke('settings:get-global', key),
    set: (key: string, value: string) => typedInvoke('settings:set-global', key, value),
  },

  onboarding: {
    seedTask: (projectPath: string) => typedInvoke('onboarding:seed-task', projectPath),
  },

  health: {
    check: () => typedInvoke('health:check'),
    onUpdate: (callback: (status: import('./healthCheck').HealthStatus) => void) => typedListen('health', callback),
  },

  onUpdateAvailable: (callback: (info: { version: string; url: string }) => void) =>
    typedListen('update-available', callback),
  onUpdateStatus: (callback: (status: import('./types').UpdateStatus) => void) =>
    typedListen('update-status', callback),
  checkForUpdates: () => typedInvoke('update:check'),
  cancelUpdate: () => typedInvoke('update:cancel'),

  onShellUnsupported: (callback: (info: { shell: string }) => void) => typedListen('shell-unsupported', callback),

  onSandboxLaunchFailed: (callback: (info: SandboxLaunchFailedPayload) => void) =>
    typedListen('sandbox-launch-failed', callback),
  onTerminalSandbox: (callback: (info: TerminalSandboxPayload) => void) => typedListen('terminal-sandbox', callback),

  onWhatsNew: (callback: (info: { version: string; notes: string }) => void) => typedListen('whats-new', callback),

  onShowAbout: listenShowAbout,
  onOpenSettings: (callback: () => void) => typedListen('open-settings', callback),
  onOuidReconnected: (callback: () => void) => typedListen('ouid:reconnected', callback),
  onOuidFailed: (callback: (failure: import('./types').OuidFailure | null) => void) =>
    typedListen('ouid:failed', callback),
  machines: {
    list: () => typedInvoke('machines:list'),
    refreshAgents: () => typedInvoke('machines:refresh-agents'),
    setEnabled: (host: string, enabled: boolean) => typedInvoke('machines:set-enabled', host, enabled),
    add: (target: string, name?: string) => typedInvoke('machines:add', target, name),
    cancelAdd: (host: string) => typedInvoke('machines:cancel-add', host),
    remove: (host: string, forget?: boolean) => typedInvoke('machines:remove', host, forget),
    sshHosts: () => typedInvoke('machines:ssh-hosts'),
    cancelUpdate: (host: string) => typedInvoke('machines:cancel-update', host),
    retrySandbox: (host: string) => typedInvoke('machines:retry-sandbox', host),
    install: (host: string) => typedInvoke('machines:install', host),
    trust: (host: string) => typedInvoke('machines:trust', host),
    connect: (host: string) => typedInvoke('machines:connect', host),
    loginCommand: (host: string) => typedInvoke('machines:login-command', host),
    setOption: (host: string, option: import('./types').MachineOption, on: boolean) =>
      typedInvoke('machines:set-option', host, option, on),
    onChanged: (callback: (machines: import('./types').MachineInfo[]) => void) =>
      typedListen('machines:changed', callback),
    listFolder: (path: string) => typedInvoke('fs:list-folder', path),
  },
  sessions: {
    summary: () => typedInvoke('sessions:summary'),
    stopAll: (host?: string | null) => typedInvoke('sessions:stop-all', host),
    end: (sessionId: string) => typedInvoke('sessions:end', sessionId),
    endTask: (projectPath: string, taskNumber: number, keep: string[]) =>
      typedInvoke('sessions:end-task', projectPath, taskNumber, keep),
    onEnded: (callback: (ended: SessionsEnded) => void) => typedListen('sessions:ended', callback),
    onConfirmStopAll: listenConfirmStopAll,
    onFocus: (callback: (sessionId: string, projectPath: string) => void) => typedListen('sessions:focus', callback),
  },
  power: {
    status: () => typedInvoke('power:status'),
    onChanged: (callback: (status: import('./types').KeepAwakeStatus) => void) =>
      typedListen('power:changed', callback),
  },
  cards: {
    states: () => typedInvoke('card:states'),
    setState: (id: string, state: import('./types').CardState | null) => typedSend('card:set-state', id, state),
  },

  onCliChange: (
    callback: (payload: { project: string; action: string; resource: string; message?: string; ts: number }) => void,
  ) => typedListen('cli-change', callback),

  onCliThemeChanged: (callback: () => void) => typedListen('cli:theme-changed', callback),
  onCliChatSettingsChanged: (callback: () => void) => typedListen('cli:chat-settings-changed', callback),

  onCliTaskStarted: (
    callback: (
      payload: {
        project: string;
        taskNumber: number;
        worktreePath: string;
        branch: string;
        createdAt: string;
      } & CliHookControl,
    ) => void,
  ) => typedListen('cli:task-started', callback),

  takeCliTaskCompleted: (requestId: number) => typedInvoke('cli-task-completed:taken', requestId),
  onCliTaskCompleted: (
    callback: (
      payload: {
        project: string;
        taskNumber: number;
        requestId?: number;
        task: TaskWithWorkspace;
      } & CliHookControl,
    ) => void,
  ) => typedListen('cli:task-completed', callback),

  onCliTaskTransitioned: (
    callback: (
      payload: {
        project: string;
        taskNumber: number;
        origStatus: TaskStatus;
        newStatus: TaskStatus;
        task: TaskWithWorkspace;
      } & CliHookControl,
    ) => void,
  ) => typedListen('cli:task-transitioned', callback),

  capture: {
    onNavigate: (callback: (payload: CaptureNavigatePayload) => void) => typedListen('capture:navigate', callback),
  },

  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  homePath: (): Promise<string> => typedInvoke('get-home-path'),
  hostname: (): Promise<string> => typedInvoke('get-hostname'),

  sandbox: {
    status: (projectPath: string) => typedInvoke('sandbox:status', projectPath),
    nonoProfile: (projectPath: string) => typedInvoke('sandbox:nono-profile', projectPath),
    chooseNonoProfile: (projectPath: string) => typedInvoke('sandbox:choose-nono-profile', projectPath),
    resetNonoProfile: (projectPath: string) => typedInvoke('sandbox:reset-nono-profile', projectPath),
    openNonoProfile: (projectPath: string) => typedInvoke('sandbox:open-nono-profile', projectPath),
    customConfig: (projectPath: string) => typedInvoke('sandbox:custom-config', projectPath),
    setCustomConfig: (projectPath: string, config: CustomSandboxConfig) =>
      typedInvoke('sandbox:set-custom-config', projectPath, config),
  },

  github: {
    availability: (projectPath: string, recheck?: boolean) => typedInvoke('github:availability', projectPath, recheck),
    inbox: (projectPath: string, after?: string) => typedInvoke('github:inbox', projectPath, after),
    searchPullRequests: (projectPath: string, query: string) =>
      typedInvoke('github:search-pull-requests', projectPath, query),
    pullRequest: (projectPath: string, number: number) => typedInvoke('github:pull-request', projectPath, number),
    pullRequestFreshness: (projectPath: string, number: number) =>
      typedInvoke('github:pull-request-freshness', projectPath, number),
    pullRequestFiles: (projectPath: string, number: number, baseSha: string, headSha: string) =>
      typedInvoke('github:pull-request-files', projectPath, number, baseSha, headSha),
    pullRequestFileDiff: (
      projectPath: string,
      number: number,
      baseSha: string,
      headSha: string,
      filePath: string,
      contextLines?: number,
      oldPath?: string,
    ) =>
      typedInvoke(
        'github:pull-request-file-diff',
        projectPath,
        number,
        baseSha,
        headSha,
        filePath,
        contextLines,
        oldPath,
      ),
    pullRequestFileVersions: (
      projectPath: string,
      number: number,
      baseSha: string,
      headSha: string,
      filePath: string,
      oldPath?: string,
    ) => typedInvoke('github:pull-request-file-versions', projectPath, number, baseSha, headSha, filePath, oldPath),
    lens: (projectPath: string, prNumber: number, headSha: string) =>
      typedInvoke('github:lens', projectPath, prNumber, headSha),
    runLens: (projectPath: string, prNumber: number, lensId: string) =>
      typedInvoke('github:run-lens', projectPath, prNumber, lensId),
    viewedFiles: (projectPath: string, prNumber: number, headSha: string) =>
      typedInvoke('github:viewed-files', projectPath, prNumber, headSha),
    setFileViewed: (projectPath: string, prNumber: number, headSha: string, path: string, viewed: boolean) =>
      typedInvoke('github:set-file-viewed', projectPath, prNumber, headSha, path, viewed),
    issues: (projectPath: string, page?: { group: GithubIssueListGroup; after: string }) =>
      typedInvoke('github:issues', projectPath, page),
    searchIssues: (projectPath: string, query: string) => typedInvoke('github:search-issues', projectPath, query),
    issue: (projectPath: string, number: number) => typedInvoke('github:issue', projectPath, number),

    linkTaskIssue: (projectPath: string, taskNumber: number, issueNumber: number | null) =>
      typedInvoke('github:link-task-issue', projectPath, taskNumber, issueNumber),
    detectTaskPr: (projectPath: string, taskNumber: number) =>
      typedInvoke('github:detect-task-pr', projectPath, taskNumber),
    detectProjectPrs: (projectPath: string) => typedInvoke('github:detect-project-prs', projectPath),

    drafts: (projectPath: string, prNumber: number, head?: PrHead) =>
      typedInvoke('github:drafts', projectPath, prNumber, head),
    saveDraft: (projectPath: string, input: SaveDraftInput) => typedInvoke('github:save-draft', projectPath, input),
    discardDraft: (projectPath: string, draftId: string) => typedInvoke('github:discard-draft', projectPath, draftId),
    submitReview: (projectPath: string, prNumber: number, event: ReviewEvent, body: string) =>
      typedInvoke('github:submit-review', projectPath, prNumber, event, body),
    comment: (projectPath: string, prNumber: number, body: string) =>
      typedInvoke('github:comment', projectPath, prNumber, body),
    replyToThread: (projectPath: string, prNumber: number, commentId: number, body: string) =>
      typedInvoke('github:reply-to-thread', projectPath, prNumber, commentId, body),
    deleteComment: (projectPath: string, kind: CommentKind, commentId: number) =>
      typedInvoke('github:delete-comment', projectPath, kind, commentId),
    resolveThread: (projectPath: string, threadId: string, resolved: boolean) =>
      typedInvoke('github:resolve-thread', projectPath, threadId, resolved),
    createPr: (
      projectPath: string,
      taskNumber: number,
      options: { title?: string; body?: string; base?: string; draft?: boolean },
    ) => typedInvoke('github:create-pr', projectPath, taskNumber, options),
    mergePr: (projectPath: string, prNumber: number, options: MergeOptions) =>
      typedInvoke('github:merge-pr', projectPath, prNumber, options),
    closePr: (projectPath: string, prNumber: number, comment: string) =>
      typedInvoke('github:close-pr', projectPath, prNumber, comment),
    leaveMergeQueue: (projectPath: string, prNumber: number) =>
      typedInvoke('github:leave-merge-queue', projectPath, prNumber),
    taskFromIssue: (projectPath: string, issueNumber: number) =>
      typedInvoke('github:task-from-issue', projectPath, issueNumber),
    taskFromPr: (projectPath: string, prNumber: number) => typedInvoke('github:task-from-pr', projectPath, prNumber),

    onDraftsChanged: (callback: (payload: GithubDraftsChangedPayload) => void) =>
      typedListen('github:drafts-changed', callback),
  },

  linear: {
    connection: (projectPath?: string, recheck?: boolean) => typedInvoke('linear:connection', projectPath, recheck),
    setCredential: (apiKey: string, projectPath?: string) => typedInvoke('linear:set-credential', apiKey, projectPath),
    availability: (projectPath: string, recheck?: boolean) => typedInvoke('linear:availability', projectPath, recheck),
    setScope: (projectPath: string, scope: LinearScope | null) => typedInvoke('linear:set-scope', projectPath, scope),

    issues: (projectPath: string) => typedInvoke('linear:issues', projectPath),
    issuePage: (projectPath: string, group: LinearGroupFilter, after: string) =>
      typedInvoke('linear:issue-page', projectPath, group, after),
    search: (projectPath: string, term: string) => typedInvoke('linear:search', projectPath, term),
    issue: (projectPath: string, id: string) => typedInvoke('linear:issue', projectPath, id),

    comment: (projectPath: string, issueId: string, body: string) =>
      typedInvoke('linear:comment', projectPath, issueId, body),
    moveIssue: (projectPath: string, issueId: string, stateId: string) =>
      typedInvoke('linear:move-issue', projectPath, issueId, stateId),

    drafts: (projectPath: string, issueId: string) => typedInvoke('linear:drafts', projectPath, issueId),
    discardDraft: (projectPath: string, draftId: string) => typedInvoke('linear:discard-draft', projectPath, draftId),
    sendDraft: (projectPath: string, draftId: string) => typedInvoke('linear:send-draft', projectPath, draftId),

    linkTask: (projectPath: string, taskNumber: number, identifier: string | null) =>
      typedInvoke('linear:link-task', projectPath, taskNumber, identifier),
    taskFromIssue: (projectPath: string, identifier: string) =>
      typedInvoke('linear:task-from-issue', projectPath, identifier),

    onDraftsChanged: (callback: (payload: LinearDraftsChangedPayload) => void) =>
      typedListen('linear:drafts-changed', callback),
  },

  diffNotes: {
    list: (worktreePath: string, keep?: string[]) => typedInvoke('diff-notes:list', worktreePath, keep),
    save: (input: SaveDiffNoteInput) => typedInvoke('diff-notes:save', input),
    discard: (id: string) => typedInvoke('diff-notes:discard', id),
    clear: (worktreePath: string) => typedInvoke('diff-notes:clear', worktreePath),
  },

  diffFolds: {
    list: (worktreePath: string) => typedInvoke('diff-folds:list', worktreePath),
    set: (worktreePath: string, changes: DiffFoldChange[]) => typedInvoke('diff-folds:set', worktreePath, changes),
  },

  analysis: {
    refresh: (projectPath: string, force?: boolean) => typedInvoke('analysis:refresh', projectPath, force),
    diffSignals: (projectPath: string, paths: string[]) => typedInvoke('analysis:diff-signals', projectPath, paths),
    overview: (projectPath: string) => typedInvoke('analysis:overview', projectPath),
  },

  diffLens: {
    get: (target: DiffLensTarget) => typedInvoke('diff-lens:get', target),
    run: (target: DiffLensTarget, lensId: string) => typedInvoke('diff-lens:run', target, lensId),
  },

  lens: {
    list: (projectPath: string) => typedInvoke('lens:list', projectPath),
    save: (projectPath: string, lens: LensInput) => typedInvoke('lens:save', projectPath, lens),
    delete: (projectPath: string, lensId: string) => typedInvoke('lens:delete', projectPath, lensId),
    agent: (projectPath: string) => typedInvoke('lens:agent', projectPath),
    setAgent: (projectPath: string, chosenId: string | null) => typedInvoke('lens:set-agent', projectPath, chosenId),
    onListChanged: (callback: (projectPath: string) => void) => typedListen('lens:list-changed', callback),
    onChanged: (callback: (payload: LensChangedPayload) => void) => typedListen('lens:changed', callback),
  },
});
