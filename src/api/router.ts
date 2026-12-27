/**
 * REST API router for the CLI.
 *
 * Dispatches HTTP requests to the same business logic used by Electron IPC handlers.
 * Runs inside the hook server on localhost — only reachable from Ouijit terminal sessions.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { createTodoTask, createTaskWorktree, branchNamedBy } from '../worktree';
import {
  setTaskMergeTarget,
  setTaskName,
  setTaskDescription,
  getHooks,
  saveHook,
  deleteHook,
  getScripts,
  saveScript,
  deleteScript,
  addTaskGithubPr,
  getTaskByNumber,
  setTaskRun,
  getGlobalSetting,
  getReviewDraft,
  findLinearDraft,
  setGlobalSetting,
} from '../db';
import {
  THEME_PREFERENCE_KEY,
  CUSTOM_THEMES_KEY,
  isThemePreference,
  parseCustomTheme,
  parseCustomThemes,
  upsertCustomTheme,
  type CustomTheme,
} from '../theme/themes';
import { PRESET_THEMES, withPresets, selectionOrphanedByDelete } from '../theme/presets';
import {
  CHAT_SETTING_KEYS,
  HOME_CHAT_SETTING_KEYS,
  WAKE_EVENTS,
  CHAT_HOOK_TYPES,
  isChatHookType,
  taskOpeningKey,
  automationKey,
  parseTaskOpening,
  parseChatSettings,
  taskChatAgent,
  type ChatHook,
  type ChatHookType,
  type TaskOpening,
  type TaskRef,
  type WakeEvent,
  type TaskSurface,
} from '../chat/preferences';
import {
  WORKTREE_MODES,
  isWorktreeMode,
  parseWorktreeSettings,
  serializeWorktreeSettings,
  worktreeSettingsKey,
  type WorktreeMode,
  type WorktreeSettings,
} from '../worktreeSettings';
import {
  listLenses,
  saveLens,
  deleteLens,
  getLensAgentChoice,
  setLensAgentChoice,
  type LensSummary,
} from '../lens/config';
import { LENS_AGENTS } from '../lens/lensAgents';
import { getNonoProfile, setNonoProfile } from '../sandbox/nono/config';
import { beginTask, setTaskStatusWithHooks, getTasksWithWorkspaces, getTaskWithWorkspace } from '../taskLifecycle';
import {
  getAvailability as getGithubAvailability,
  getInbox as getGithubInbox,
  getIssue as getGithubIssue,
  listIssues as listGithubIssues,
  getPullRequest as getGithubPullRequest,
  unlinkTaskFromPr,
  linkTaskToIssue as linkGithubTaskToIssue,
  listDrafts,
  saveDraft,
  discardDraft,
  getPullRequestLens,
  setPullRequestLens,
  clearPullRequestLens,
} from '../github/service';
import { ISSUE_STATES, PR_LIST_LIMIT, PR_STATES } from '../github/api';
import {
  getIssues as getLinearIssues,
  getIssue as getLinearIssue,
  listDrafts as listLinearDrafts,
  saveDraft as saveLinearDraft,
  discardDraft as discardLinearDraft,
  linkTaskToIssue as linkTaskToLinearIssue,
  resolveIssueId as resolveLinearIssueId,
} from '../linear/service';
import { getProjectList } from '../projectList';
import { generateId } from '../utils/ids';
import { shellJoin } from '../utils/shellQuote';
import { relativeWithin } from '../utils/pathSafety';
import { fileItRuns } from '../askFile';
import { getCustomSandboxConfig, setCustomSandboxConfig } from '../sandbox/custom/config';
import { releaseCommand, wrapCommand } from '../sandbox/commandWrap';
import { cliPanelRequest, cliTagRequest, cliTerminalRequest } from '../cliPanels';
import { callerTerminal } from '../ptyManager';
import { liveNotes } from '../diffNotesService';
import {
  isSessionLive,
  getSessionSpawnContext,
  getSessionTaskContext,
  listSessions,
  type SessionListing,
} from '../sessions';
import { chatHost, ChatSessionNotFound } from '../chat/host';
import { continuationPrompt } from '../chat/continuation';
import { findTask } from '../chat/lookup';
import {
  CHAT_AGENT_IDS,
  isChatAgentId,
  transcriptText,
  pendingRequests,
  type ChatAgentId,
  type ChatAnswer,
} from '../chat/model';
import {
  callerIsHomeChat,
  homeChatDir,
  loadHomeChatSettings,
  isPinnable,
  pinnedHomeChatIds,
  reconfigureHomeChats,
  restoreHomeChat,
  setPinnedHomeChats,
} from '../chat/homeChat';
import { purgeTask, restoreTask, trashTask } from '../taskTrash';
import { listTrash } from '../trash';
import {
  answered,
  carryOnHint,
  chatSubject,
  follow,
  followSubject,
  following,
  quietMove,
  reportsTo,
  taskSubject,
  unfollow,
} from '../chat/wake';
import { sentElsewhere } from '../orchestration/service';
import { addExistingProject, createAndRegisterProject } from '../services/projectRegistration';
import { MAX_ICON_REQUEST_BYTES, clearProjectIcon, setProjectIcon } from '../projectIcons';
import { tellAsker } from '../chat/decisions';
import { answerFor, holdCardAsk, holdOpen } from '../cardAsks';
import { askRecord } from '../decisions';
import { typedPush } from '../ipc/helpers';
import { getLogger } from '../logger';
import { authenticateRequest, type AuthContext } from '../apiAuth';
import type {
  AskRun,
  CliHookControl,
  CliPanelKind,
  CliTagOp,
  CliTagResponse,
  CliTerminalOp,
  CliTerminalResponse,
  CliCaller,
  CliMove,
  ForwardedCall,
  MachineInfo,
  SandboxCliAccess,
  SandboxProviderId,
  ProjectIconResult,
  TaskMetadata,
} from '../types';
import { SHELL_LABEL } from '../types';
import {
  SANDBOXABLE_HOOK_TYPES,
  SANDBOX_CLI_ACCESS,
  SANDBOX_BACKEND_IDS,
  defaultSandboxSettingKey,
  isActiveSandbox,
  sandboxCliAccessSettingKey,
  isSandboxBackendId,
  isSandboxProviderId,
  type SandboxPlacement,
  type SandboxSpec,
} from '../sandbox/types';
import * as automationApi from '../automations/api';
import { callerOf } from '../automations/caller';
import { apiCaller } from '../apiCaller';
import {
  AutomationError,
  deleteAutomation,
  listAutomations,
  requireDefinition,
  rotateSecret,
  seeAutomation,
  viewOf,
} from '../automations/service';
import { sandboxForAgent, settled, withinAccess, withinSandbox } from '../sandbox/agentAccess';
import { resolveSandbox } from '../sandbox/resolve';
import { sandboxCliAccessFor } from '../sandbox/cliAccess';
import { isCaptureMode } from '../capture/captureMode';
import {
  addMachine,
  cancelAddMachine,
  cancelMachineUpdate,
  connectMachine,
  forwardApi,
  installMachine,
  listAcrossMachines,
  machineList,
  machineLoginCommand,
  machineNamed,
  MACHINE_PROJECT_ICON,
  machineSshHosts,
  parseMachineTarget,
  remotePath,
  removeMachine,
  retryMachineSandbox,
  setMachineEnabled,
  setMachineOption,
  trustMachine,
} from '../ouid/machines';
import { handleCaptureNavigate, handleCaptureSnapshot } from '../capture/captureRoutes';

const apiLog = getLogger().scope('api');

const MAX_BODY = 65_536; // 64KB

// ── Helpers ──────────────────────────────────────────────────────────

interface ParsedRequest {
  method: string;
  segments: string[]; // URL path segments after /api/
  query: URLSearchParams;
  body: Record<string, unknown>;
  auth: SandboxCaller;
}

function readBody(req: IncomingMessage, maxBody = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString();
      if (raw.length > maxBody) {
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(body);
}

async function projectIconChange(change: Promise<ProjectIconResult>): Promise<ProjectIconResult> {
  const result = await change;
  if (!result.success) throw new HttpError(result.problem === 'project' ? 404 : 400, result.error);
  return result;
}

function requireProject(query: URLSearchParams): string {
  const project = query.get('project');
  if (!project) throw new HttpError(400, 'Missing ?project= query parameter');
  return project;
}

/** The Chat conversation making a request; only Chat follows work. */
function chatCaller(r: Pick<ParsedRequest, 'auth'>): string {
  if (!r.auth.ptyId || !chatHost.isLive(r.auth.ptyId)) throw new HttpError(403, 'Only a chat follows tasks and chats');
  return r.auth.ptyId;
}

function requireInt(value: string | undefined, label: string): number {
  const n = parseInt(value ?? '', 10);
  if (isNaN(n)) throw new HttpError(400, `${label} must be an integer`);
  return n;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

interface TaskStartResult {
  success: boolean;
  worktreePath?: string;
  task?: { taskNumber: number; branch?: string; createdAt: string };
}

function isSuccessfulStart(result: unknown): result is TaskStartResult {
  return (
    typeof result === 'object' &&
    result !== null &&
    (result as { success?: unknown }).success === true &&
    typeof (result as { worktreePath?: unknown }).worktreePath === 'string'
  );
}

/**
 * Validate the optional hook-control fields on a task-start request body.
 * Throws HttpError on a bad request; returns the fields to forward to the
 * renderer via the `cli:task-started` push so it can bypass the start-hook
 * dialog. An empty result means "use the default dialog behavior".
 */
function parseHookControl(body: Record<string, unknown>): CliHookControl {
  const hookSandbox = parseSandbox(body.hookSandbox, 'hookSandbox');
  const { agent } = body;
  if (agent !== undefined && !isChatAgentId(agent)) {
    throw new HttpError(400, `Invalid agent: ${String(agent)}. Must be one of: ${CHAT_AGENT_IDS.join(', ')}`);
  }
  const model = parseModel(body.model);
  const surface = body.surface ?? (agent !== undefined || model !== undefined ? 'chat' : undefined);
  if (surface !== undefined && surface !== 'terminal' && surface !== 'chat') {
    throw new HttpError(400, `Invalid surface: ${String(surface)}. Must be terminal or chat`);
  }
  if (agent !== undefined && surface !== 'chat') throw new HttpError(400, 'An agent opens the task as a chat');
  if (model !== undefined && surface !== 'chat') throw new HttpError(400, 'A model opens the task as a chat');
  return {
    ...parseHookMode(body),
    ...(hookSandbox && { hookSandbox }),
    ...(surface && { surface }),
    ...(agent !== undefined && { agent }),
    ...(model !== undefined && { model }),
  } as CliHookControl;
}

function parseModel(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'model must be a model id or name');
  return value.trim();
}

/** The API says `host` where a placement is stored as `none`. */
const HOST_WORDS = ['host', ...SANDBOX_BACKEND_IDS].join(', ');

/** The API names CLI access as Settings does; the stored levels are read, task and all. */
const CLI_ACCESS_WORDS: Record<SandboxCliAccess, string> = { read: 'view', task: 'own-task', all: 'board' };

function parseCliAccess(value: unknown): SandboxCliAccess | undefined {
  if (value === undefined) return undefined;
  const level = SANDBOX_CLI_ACCESS.find((access) => CLI_ACCESS_WORDS[access] === value);
  if (level) return level;
  throw new HttpError(
    400,
    `Invalid cliAccess: ${String(value)}. Must be one of: ${Object.values(CLI_ACCESS_WORDS).join(', ')}`,
  );
}

function outwardSandbox(id: SandboxProviderId): string {
  return id === 'none' ? 'host' : id;
}

function outwardChatHook(hook: ChatHook) {
  return hook.sandbox ? { ...hook, sandbox: outwardSandbox(hook.sandbox) } : hook;
}

function parseSandbox(value: unknown, field: string): SandboxProviderId | undefined {
  if (value === undefined) return undefined;
  if (value === 'host') return 'none';
  if (isSandboxProviderId(value)) return value;
  throw new HttpError(400, `Invalid ${field}: ${String(value)}. Must be one of: ${HOST_WORDS}`);
}

function parseHookMode(body: Record<string, unknown>): Omit<CliHookControl, 'hookSandbox'> {
  const mode = body.hookMode;
  if (mode === undefined) return {};
  if (mode !== 'run' && mode !== 'skip' && mode !== 'command') {
    throw new HttpError(400, `Invalid hookMode: ${String(mode)}. Must be run, skip, or command`);
  }
  if (mode === 'command') {
    const command = body.hookCommand;
    if (typeof command !== 'string' || !command.trim()) {
      throw new HttpError(400, 'hookMode "command" requires a non-empty hookCommand');
    }
    return { hookMode: mode, hookCommand: command };
  }
  return { hookMode: mode };
}

// ── Settings route helpers ───────────────────────────────────────────

function describeWorktreeSettings({ mode, base }: WorktreeSettings): { mode: WorktreeMode; branchFrom: string | null } {
  return { mode, branchFrom: base };
}

function findLens(lenses: LensSummary[], segment: string): LensSummary {
  const wanted = decodeURIComponent(segment);
  const lens = lenses.find((l) => l.id === wanted) ?? lenses.find((l) => l.name === wanted);
  if (!lens) throw new HttpError(404, `No lens ${wanted}`);
  return lens;
}

function lensInput(body: Record<string, unknown>, current: { name: string; instruction: string }) {
  const read = (key: 'name' | 'instruction') => {
    const value = body[key] ?? current[key];
    if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `Missing ${key}`);
    return value.trim();
  };
  return { name: read('name'), instruction: read('instruction') };
}

function refuseLensNameTaken(lenses: LensSummary[], name: string): void {
  if (lenses.some((lens) => lens.name === name)) throw new HttpError(409, `A lens called "${name}" already exists`);
}

async function describeSandboxSettings(project: string) {
  const [place, profile, cliAccess, custom] = await Promise.all([
    getGlobalSetting(defaultSandboxSettingKey(project)),
    getNonoProfile(project),
    sandboxCliAccessFor(project),
    getCustomSandboxConfig(project),
  ]);
  return {
    default: outwardSandbox(isSandboxProviderId(place) ? place : 'none'),
    profile,
    cliAccess: CLI_ACCESS_WORDS[cliAccess],
    launcher: custom.command ?? null,
  };
}

async function requireProfileFile(profile: string): Promise<void> {
  if (!path.isAbsolute(profile)) throw new HttpError(400, 'profile must be an absolute path');
  const stat = await fs.stat(profile).catch((): null => null);
  if (!stat?.isFile()) throw new HttpError(400, `No profile file at ${profile}`);
}

async function loadChatSettings() {
  const values = new Map<string, string | undefined>();
  for (const key of Object.values(CHAT_SETTING_KEYS)) values.set(key, await getGlobalSetting(key));
  return parseChatSettings((key) => values.get(key));
}

async function describeChatSettings() {
  const { enabled, taskAgent } = await loadChatSettings();
  const launcher = (await getCustomSandboxConfig(homeChatDir())).command ?? null;
  const settings = await loadHomeChatSettings();
  const pinned = await pinnedHomeChatIds();
  return { enabled, ...settings, sandbox: outwardSandbox(settings.sandbox), launcher, taskAgent, pinned };
}

function parsePinned(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
    throw new HttpError(400, 'pinned must be an array of chat ids');
  }
  const unknown = value.find((id: string) => !isPinnable(id));
  if (unknown) throw new HttpError(400, `Not a chat that can be pinned: ${unknown}`);
  return value;
}

async function loadTaskOpening(project: string): Promise<TaskOpening> {
  return parseTaskOpening(await getGlobalSetting(taskOpeningKey(project)));
}

async function describeTaskOpening(project: string) {
  const opening = await loadTaskOpening(project);
  return {
    surface: opening.surface,
    agent: opening.agent ?? 'default',
    effectiveAgent: taskChatAgent(opening, await loadChatSettings()),
  };
}

function requireChatHookType(segment: string | undefined): ChatHookType {
  if (!isChatHookType(segment)) {
    throw new HttpError(400, `Invalid chat hook: ${String(segment)}. Must be one of: ${CHAT_HOOK_TYPES.join(', ')}`);
  }
  return segment;
}

function parseWakes(value: unknown): Partial<Record<WakeEvent, boolean>> | undefined {
  if (value === undefined) return undefined;
  const entries = value && typeof value === 'object' ? Object.entries(value) : null;
  if (!entries || entries.some(([event, on]) => !WAKE_EVENTS.includes(event as WakeEvent) || typeof on !== 'boolean')) {
    throw new HttpError(400, `wake must map events (${WAKE_EVENTS.join(', ')}) to true or false`);
  }
  return Object.fromEntries(entries);
}

/**
 * For what decides where things run and what a sandbox may do. A sandbox at
 * "Whole board" is otherwise served as the host, and these would let it widen
 * its own walls.
 */
function hostOnly(r: Pick<ParsedRequest, 'auth'>): void {
  if (r.auth.sandboxed) throw new HttpError(403, 'Forbidden');
}

/** A body only the host may send. */
function hostOwned(r: Pick<ParsedRequest, 'auth' | 'body'>): Record<string, unknown> {
  hostOnly(r);
  return r.body;
}

/** A payload of 256 KB, escaped into JSON, with room for the rest of the body. */
const MAX_TRIGGER_BYTES = 2 * 1024 * 1024;

async function automationCall<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AutomationError) throw new HttpError(error.status, error.message);
    throw error;
  }
}

/** Why an agent asks, in a line or two: anything longer is cut. */
const MAX_ASK_MESSAGE = 200;

/** A sandboxed caller's own sandbox, which everything it starts runs in. */
function callerSandbox(auth: SandboxCaller): SandboxSpec | null {
  if (!auth.sandboxed) return null;
  const sandbox = auth.sandbox ?? getSessionSpawnContext(auth.ptyId)?.sandbox;
  return sandbox ? settled(sandbox) : null;
}

function cliCaller(auth: SandboxCaller): CliCaller {
  return { fromPtyId: callerTerminal(auth.ptyId), ...(auth.sandboxed && { fromSandbox: true }) };
}

/**
 * What a CLI move asks of the hook it fires, with where the hook runs resolved
 * here when the request or a sandboxed caller decides it; otherwise the window
 * runs it where the hook or the project says.
 */
async function cliMove(r: Pick<ParsedRequest, 'auth' | 'body'>, project: string, hookType: string): Promise<CliMove> {
  const { hookSandbox, ...control } = parseHookControl(r.body);
  const caller = callerSandbox(r.auth);
  const decided =
    (caller || hookSandbox) &&
    ((await resolveSandbox({ projectPath: project, placement: hookSandbox, caller, hookType })) ?? 'none');
  return { ...control, ...cliCaller(r.auth), ...(decided && { sandbox: decided }) };
}

function refuseAgentOutsideSandbox(auth: SandboxCaller, agent: ChatAgentId): void {
  const caller = callerSandbox(auth);
  if (!caller) return;
  try {
    sandboxForAgent(caller, agent);
  } catch (error) {
    throw new HttpError(403, (error as Error).message);
  }
}

/** Said here, as the window that opens the chat only finds that it did not start. */
async function refuseChatOutsideSandbox({ auth, body }: ParsedRequest, projectPath: string): Promise<void> {
  if (!auth.sandboxed) return;
  const agent = isChatAgentId(body.agent) ? body.agent : (await describeTaskOpening(projectPath)).effectiveAgent;
  refuseAgentOutsideSandbox(auth, agent);
}

/**
 * The same, for a move, wherever the window would open a new chat for it: not
 * for a terminal, for a chat the task already has in the caller's reach, or
 * where there is no hook to run.
 */
async function refuseMoveOutsideSandbox(
  r: ParsedRequest,
  projectPath: string,
  move: 'start' | 'continue' | 'review',
  task: TaskMetadata | null,
  opensAs?: TaskSurface,
): Promise<void> {
  const caller = callerSandbox(r.auth);
  if (!caller) return;
  const { hookMode, agent, model, ...asked } = parseHookControl(r.body);
  if (agent) return refuseAgentOutsideSandbox(r.auth, agent);
  const [settings, opening] = await Promise.all([loadChatSettings(), loadTaskOpening(projectPath)]);
  const surface = asked.surface ?? opensAs ?? (move === 'start' ? undefined : task?.surface) ?? opening.surface;
  // Reopened with no chat to go back to, a task runs its start hook.
  const { script, message } = opening.chatHooks[move === 'review' ? 'review' : 'start'];
  const hookRuns = hookMode !== 'skip' && (hookMode === 'command' || !!script.trim() || !!message.trim());
  if (!settings.enabled || surface !== 'chat' || (!hookRuns && !model)) return;
  const existing =
    task &&
    (move === 'start'
      ? chatHost.emptyTaskChat(projectPath, task.taskNumber)
      : chatHost.latestForTask(projectPath, task.taskNumber)?.info);
  // A review goes to the task's latest chat wherever that runs.
  if (existing && (move === 'review' ? withinAccess : withinSandbox)(existing.sandbox, caller)) return;
  refuseAgentOutsideSandbox(r.auth, taskChatAgent(opening, settings));
}

/** Where a session the caller opens runs: as asked, unless the caller is sandboxed. */
async function openedSandbox(r: ParsedRequest, projectPath: string): Promise<{ sandbox?: SandboxPlacement }> {
  // What a sandboxed caller opens runs in its sandbox, which is on the machine it called from.
  if (r.auth.sandboxed && r.auth.forwarded) throw new HttpError(403, 'Forbidden');
  const caller = callerSandbox(r.auth);
  const asked = parseSandbox(r.body.sandbox, 'sandbox');
  if (!caller && !asked) return {};
  return { sandbox: (await resolveSandbox({ projectPath, placement: asked, caller })) ?? 'none' };
}

/** The task's chat with nothing sent to it yet, when one opened as asked would be just like it. */
function emptyChatToReuse(r: ParsedRequest, projectPath: string, taskNumber: number): string | null {
  const empty = chatHost.emptyTaskChat(projectPath, taskNumber);
  if (!empty || empty.status === 'exited' || empty.status === 'error') return null;
  if (r.auth.sandboxed && r.auth.forwarded) return null;
  if (r.body.agent !== undefined && r.body.agent !== empty.agent) return null;
  if (r.body.sandbox !== undefined) return null;
  const caller = callerSandbox(r.auth);
  if (caller && !withinSandbox(empty.sandbox, caller)) return null;
  return empty.id;
}

/**
 * A chat whose agent has stopped picks up where it left off, as the same chat
 * on the same conversation, before it is sent anything: in its card where that
 * is still open, else in its card opened again. One whose task is done stays ended.
 */
async function revive(id: string): Promise<void> {
  const info = chatHost.snapshot(id)?.info;
  if (info?.role !== 'card') return;
  const live = chatHost.isLive(id);
  if (live && info.status !== 'exited' && info.status !== 'error') return;
  if (live) {
    await chatHost.stop(id);
    await chatHost.start({
      id,
      agent: info.agent,
      projectPath: info.projectPath,
      cwd: info.cwd,
      taskId: info.taskId,
      eager: true,
    });
    return;
  }
  if (info.taskId != null) {
    const task = await getTaskByNumber(info.projectPath, info.taskId);
    if (!task || task.status === 'done') throw new HttpError(409, 'This chat ended with its task.');
  }
  await runTerminalOp({
    action: 'open',
    projectPath: info.projectPath,
    ...(info.taskId != null && { taskNumber: info.taskId }),
    chat: { id, agent: info.agent },
  });
  // The window starts a card's agent once the card is up, after the open has answered.
  for (const started = Date.now(); !chatHost.isLive(id);) {
    if (Date.now() - started > REVIVE_WAIT_MS) throw new HttpError(409, 'This chat did not start again.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const REVIVE_WAIT_MS = 15_000;

/** A chat on a card whose agent is gone has nothing running to answer or stop. */
async function refuseEnded(id: string): Promise<void> {
  const info = chatHost.snapshot(id)?.info;
  if (info?.role !== 'card') return;
  if (chatHost.isLive(id) && info.status !== 'exited' && info.status !== 'error') return;
  throw new HttpError(409, `This chat has ended, and what it asked or was running with it. ${await carryOnHint(info)}`);
}

/** The chats on a task that moving it to done closes with its card. */
function chatsOnTask(projectPath: string, taskNumber: number): string[] {
  return chatHost
    .list()
    .filter((info) => info.projectPath === projectPath && info.taskId === taskNumber)
    .map((info) => info.id);
}

/**
 * A sandboxed caller steers only the sessions in its own sandbox: one outside
 * it could act where the sandbox would not let the caller.
 */
function refuseOutsideOwnSandbox(r: ParsedRequest, id: string): void {
  const caller = callerSandbox(r.auth);
  const info = (caller || (r.auth.sandboxed && r.auth.forwarded)) && chatHost.snapshot(id)?.info;
  if (!info) return;
  if (caller && withinSandbox(info.sandbox, caller)) return;
  const instead =
    info.taskId != null
      ? ` To work on its task, open a chat of your own: ouijit chat open --task ${info.taskId} --project ${info.projectPath}`
      : '';
  throw new HttpError(
    403,
    `Chat ${id} runs outside your sandbox, so you cannot message, answer or interrupt it.${instead}`,
  );
}

/**
 * Chat follows the tasks it starts, and is not told of a move it made itself.
 */
async function quietForChat<T>(
  r: Pick<ParsedRequest, 'auth'>,
  project: string,
  taskNumber: number,
  act: () => Promise<T>,
): Promise<T> {
  if (!callerIsHomeChat(r.auth.ptyId)) return act();
  const unquiet = quietMove(project, taskNumber);
  try {
    return await act();
  } finally {
    unquiet();
  }
}

/** `file` relative to the terminal's worktree, or null when it lies outside it. */
function worktreeRelative(ptyId: string, file: string): string | null {
  const ctx = getSessionSpawnContext(ptyId);
  const root = ctx?.worktreePath || ctx?.projectPath;
  if (!root || !path.isAbsolute(file)) return null;
  return relativeWithin(root, file) || null;
}

function callerContext(r: ParsedRequest) {
  const ctx = getSessionSpawnContext(r.auth.ptyId);
  if (!ctx) throw new HttpError(404, `PTY ${r.auth.ptyId} not found or inactive`);
  return ctx;
}

async function askRun(r: ParsedRequest): Promise<AskRun> {
  const ctx = callerContext(r);
  const cwd = ctx.worktreePath || ctx.projectPath;
  const wait = r.body.wait === true;
  const { script, argv } = r.body;
  if (typeof script === 'string' && script) {
    const scripts = await getScripts(ctx.projectPath);
    const named = scripts.find((s) => s.id === script) ?? scripts.find((s) => s.name === script);
    if (!named) throw new HttpError(404, `No script named ${script}`);
    return { command: named.command, scriptName: named.name, cwd, ...fileItRuns(named.command, cwd), wait };
  }
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === 'string')) {
    throw new HttpError(400, 'Ask to run a script by name, or a command after --');
  }
  const command = shellJoin(argv as string[]);
  return { command, cwd, ...fileItRuns(command, cwd), wait };
}

function askMessage(r: ParsedRequest): string | undefined {
  const message = typeof r.body.message === 'string' ? r.body.message.trim().slice(0, MAX_ASK_MESSAGE) : '';
  return message || undefined;
}

async function askUser(r: ParsedRequest, ask: AskRun) {
  const message = askMessage(r);
  const from = callerTerminal(r.auth.ptyId);
  const chat = callerIsHomeChat(r.auth.ptyId);
  // The token cannot say: a sandbox at Whole board is served as the host.
  const sandboxed = chat && chatHost.snapshot(r.auth.ptyId)?.info.sandbox != null;
  const id = holdCardAsk(from, ask, message, tellAsker(from, ask), sandboxed);
  return { command: ask.command, cwd: ask.cwd, ...(await answerFor(id, ask)) };
}

function askReadBack(r: ParsedRequest) {
  const found = askRecord(r.segments[1]);
  const callers = [r.auth.ptyId, callerTerminal(r.auth.ptyId)];
  if (!found || !callers.includes(found.decision.from)) throw new HttpError(404, 'No ask with that id');
  return { command: found.decision.ask.command, cwd: found.decision.ask.cwd, ...found.answer };
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * What a sandboxed caller adds runs in its own sandbox. A runner on the host,
 * or a page other than its own machine's, waits for the user as an ask does.
 */
async function addSandboxedPanel(r: ParsedRequest, ptyId: string, kind: CliPanelKind, value: string) {
  if (kind === 'markdown') {
    if (worktreeRelative(r.auth.ptyId, value) === null) {
      throw new HttpError(403, 'A sandboxed terminal attaches markdown from its own worktree');
    }
    return runPanelOp(ptyId, 'add', kind, value);
  }
  if (kind === 'browser') {
    if (LOOPBACK_HOSTS.has(new URL(value).hostname)) return runPanelOp(ptyId, 'add', kind, value);
    const ctx = callerContext(r);
    holdOpen(r.auth.ptyId, ptyId, value, ctx.worktreePath || ctx.projectPath, askMessage(r));
    return { sessionId: ptyId, kind, status: 'pending' };
  }
  const place = await elsewhere(r);
  if (place) return askUser(r, { ...(await askRun(r)), ...place });
  return runPanelOp(ptyId, 'add', kind, value, callerSandbox(r.auth)!);
}

/**
 * Where a sandboxed caller asked for something to run, when that is outside
 * its own sandbox: the host, or another sandbox, which the user approves.
 */
async function elsewhere(r: ParsedRequest): Promise<{ sandbox?: SandboxSpec } | null> {
  const asked = parseSandbox(r.body.sandbox, 'sandbox');
  const own = callerSandbox(r.auth);
  if (own && (!asked || asked === own.provider)) return null;
  if (!asked || asked === 'none') return {};
  const projectPath = callerContext(r).projectPath;
  const sandbox = await resolveSandbox({ projectPath, placement: asked });
  return sandbox ? { sandbox } : {};
}

/** A sandboxed caller's shell opens in its own sandbox; anywhere else, once the user approves. */
async function addShell(r: ParsedRequest, ptyId: string) {
  if (!r.auth.sandboxed) {
    return runPanelOp(ptyId, 'add', 'runner', SHELL_LABEL, await hostRunnerSandbox(r, ptyId), true);
  }
  const place = await elsewhere(r);
  if (place) {
    const ctx = callerContext(r);
    const shell = process.env.SHELL || '/bin/sh';
    return askUser(r, { command: shell, cwd: ctx.worktreePath || ctx.projectPath, shell: true, ...place });
  }
  return runPanelOp(ptyId, 'add', 'runner', SHELL_LABEL, callerSandbox(r.auth)!, true);
}

/**
 * A sandboxed caller reads and types into only the terminals in its own
 * sandbox: one outside it may be the user's own shell.
 */
function refuseTerminalOutsideOwnSandbox(r: ParsedRequest, ptyId: string): void {
  if (!r.auth.sandboxed || ptyId === r.auth.ptyId) return;
  const own = callerSandbox(r.auth);
  if (own && withinSandbox(getSessionSpawnContext(ptyId)?.sandbox, own)) return;
  throw new HttpError(403, `Terminal ${ptyId} runs outside your sandbox`);
}

/** Where a host caller's runner runs: as asked, or where the window's project default says. */
async function hostRunnerSandbox(r: ParsedRequest, ptyId: string): Promise<SandboxSpec | 'none' | undefined> {
  const asked = parseSandbox(r.body.sandbox, 'sandbox');
  const projectPath = getSessionSpawnContext(ptyId)?.projectPath;
  if (!asked || !projectPath) return undefined;
  return (await resolveSandbox({ projectPath, placement: asked })) ?? 'none';
}

async function readCustomThemes(): Promise<CustomTheme[]> {
  return parseCustomThemes(await getGlobalSetting(CUSTOM_THEMES_KEY));
}

function isTaskStartRoute(method: string, segments: string[]): boolean {
  if (method !== 'POST') return false;
  // POST /api/tasks/start
  if (segments.length === 2 && segments[0] === 'tasks' && segments[1] === 'start') return true;
  // POST /api/tasks/:number/start
  if (segments.length === 3 && segments[0] === 'tasks' && segments[2] === 'start') return true;
  return false;
}

function isStatusPatchRoute(method: string, segments: string[]): boolean {
  return method === 'PATCH' && segments.length === 3 && segments[0] === 'tasks' && segments[2] === 'status';
}

/** A move held for the user has not happened yet, so nothing that follows a move may fire for it. */
function isSuccessfulMutation(result: unknown): result is { success: true } {
  if (typeof result !== 'object' || result === null) return false;
  const fields = result as Record<string, unknown>;
  return fields.success === true && fields.waiting !== true;
}

// ── Route dispatch ───────────────────────────────────────────────────

type RouteHandler = (req: ParsedRequest) => Promise<unknown> | unknown;

interface Route {
  method: string;
  // Pattern segments: literal strings or ':param' placeholders
  pattern: string[];
  handler: RouteHandler;
  mutating: boolean;
  sandbox?: SandboxRule;
  maxBody?: number;
}

/**
 * Who in a sandbox may call a route; without one, only the host may. `level`
 * is the project's Ouijit CLI access it needs. `owns` is what the request must
 * name of the caller's own: its terminal, which at "Own task" widens to
 * every sandboxed terminal on its task; its task, by `:number` or
 * `taskNumber`; or a `:ptyId` in its project. Any `?project=` must be the
 * caller's own project.
 *
 * A route with a rule never lets the caller choose what runs on the host, and
 * anything it runs stays in the sandbox — keep it that way when changing one.
 */
interface SandboxRule {
  level: 'read' | 'task';
  owns?: 'terminal' | 'task' | 'project' | 'chat';
}

const READ: SandboxRule = { level: 'read' };
const OWN_TERMINAL: SandboxRule = { level: 'read', owns: 'terminal' };
const OWN_TASK: SandboxRule = { level: 'task', owns: 'task' };
const IN_OWN_PROJECT: SandboxRule = { level: 'read', owns: 'project' };
const CHAT_LISTENS: SandboxRule = { level: 'read', owns: 'chat' };

function matchRoute(
  routes: Route[],
  method: string,
  segments: string[],
): { route: Route; params: Record<string, string> } | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    if (route.pattern.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let match = true;
    for (let i = 0; i < route.pattern.length; i++) {
      if (route.pattern[i].startsWith(':')) {
        params[route.pattern[i].slice(1)] = segments[i];
      } else if (route.pattern[i] !== segments[i]) {
        match = false;
        break;
      }
    }
    if (match) return { route, params };
  }
  return null;
}

// ── Routes ───────────────────────────────────────────────────────────

function route(
  method: string,
  pattern: string,
  handler: RouteHandler,
  mutating = false,
  sandbox?: SandboxRule,
  maxBody?: number,
): Route {
  return { method, pattern: pattern.split('/').filter(Boolean), handler, mutating, sandbox, maxBody };
}

// ── Machine helpers ──────────────────────────────────────────────────

/** A machine by the name it shows under, or its host. */
function machineHost(name: string | undefined): string {
  const machines = machineList();
  const found = machines.find((m) => m.name === name) ?? machines.find((m) => m.host === name);
  if (!found) throw new HttpError(404, `No machine named ${name ?? ''}`);
  return found.host;
}

/** A project made by a machine's own ouid, in its projects folder. */
async function createProjectOn(host: string, name: string, caller: SandboxCaller): Promise<unknown> {
  const machine = machineNamed([remotePath(host, '/')])!;
  const answer = await forwardApi(machine, {
    method: 'POST',
    segments: ['projects'],
    query: [],
    body: { name },
    ...(caller.sandboxed && { fromSandbox: { scope: caller.scope } }),
  });
  const data = answer.data as { data?: unknown; error?: string } | null;
  if (answer.status !== 200) throw new HttpError(answer.status, data?.error ?? `${host} did not answer`);
  return data?.data;
}

function machineAfter(host: string, machines: MachineInfo[]): MachineInfo | { host: string; removed: true } {
  return machines.find((m) => m.host === host) ?? { host, removed: true };
}

async function cancelMachine(host: string): Promise<MachineInfo[]> {
  const machine = machineList().find((m) => m.host === host);
  if (machine?.adding) return cancelAddMachine(host);
  if (machine?.updatingTo) return cancelMachineUpdate(host);
  throw new HttpError(409, `${machine?.name ?? host} is neither being added nor updating`);
}

const MACHINE_ACTIONS: Record<string, ((host: string) => Promise<MachineInfo[]>) | undefined> = {
  install: installMachine,
  reconnect: connectMachine,
  trust: trustMachine,
  'retry-sandbox': retryMachineSandbox,
  cancel: cancelMachine,
};

// ── Pull request helpers ─────────────────────────────────────────────

function prNumber(r: ParsedRequest): number {
  return requireInt(r.segments[1], 'Pull request number');
}

async function requireGithub(project: string): Promise<string> {
  const availability = await getGithubAvailability(project);
  if (!availability.available) {
    throw new HttpError(400, availability.message ?? 'GitHub is not enabled for this project');
  }
  return project;
}

const MAX_LIST_LIMIT = 1000;
const ISSUE_LIST_DEFAULT = 30;

function listLimit(r: ParsedRequest, fallback: number): number {
  const raw = r.query.get('limit');
  if (raw == null) return fallback;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_LIMIT)
    throw new HttpError(400, `--limit must be between 1 and ${MAX_LIST_LIMIT}`);
  return limit;
}

function listState(r: ParsedRequest, states: Record<string, readonly string[]>): readonly string[] {
  const state = r.query.get('state') ?? 'open';
  if (!Object.hasOwn(states, state)) {
    throw new HttpError(400, `--state must be one of ${Object.keys(states).join(', ')}`);
  }
  return states[state];
}

/** A Linear issue id or identifier — `ENG-123` reads either way. */
function issueId(r: ParsedRequest): string {
  const id = r.segments[2];
  if (!id) throw new HttpError(400, 'Missing issue identifier');
  return id;
}

/** A sandbox edits and discards the drafts a sandbox wrote, never the user's. */
function guardSandboxDraft(r: ParsedRequest, draft: { origin: string } | undefined): void {
  if (r.auth.scope === 'sandbox' && draft && draft.origin !== 'sandbox') {
    throw new HttpError(403, "A sandboxed terminal cannot change the user's own drafts");
  }
}

/**
 * Validate the body of a draft write. Everything a comment anchors to is
 * required: a draft that lands on no line is one the review submit will reject
 * later, and finding that out at send time loses the work.
 */
function draftInput(body: Record<string, unknown>): {
  path: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  startLine?: number;
  body: string;
  id?: string;
} {
  const path = body.path;
  const line = body.line;
  const text = body.body;
  if (typeof path !== 'string' || !path) throw new HttpError(400, 'Missing path');
  if (typeof line !== 'number') throw new HttpError(400, 'Missing line');
  if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Missing body');
  const side = body.side === 'LEFT' ? 'LEFT' : 'RIGHT';
  return {
    path,
    line,
    side,
    ...(typeof body.startLine === 'number' ? { startLine: body.startLine } : {}),
    body: text,
    ...(typeof body.id === 'string' ? { id: body.id } : {}),
  };
}

// ── Panel route helpers ──────────────────────────────────────────────

function parsePanelKind(segment: string): CliPanelKind {
  if (segment === 'markdown' || segment === 'browser' || segment === 'runner' || segment === 'overview') return segment;
  throw new HttpError(404, `Unknown panel kind '${segment}' (expected 'markdown', 'browser', 'runner' or 'overview')`);
}

/**
 * Validate and normalize the add/remove target for a panel kind. Markdown
 * paths are resolved to absolute so a removal matches the path a prior add
 * stored. Returns undefined for list ops (no target).
 */
function panelValue(kind: CliPanelKind, rawPath?: unknown, rawUrl?: unknown, rawScript?: unknown): string {
  if (kind === 'runner') {
    if (typeof rawScript !== 'string' || !rawScript) throw new HttpError(400, 'Missing script');
    return rawScript;
  }
  if (kind === 'markdown') {
    if (typeof rawPath !== 'string' || !rawPath) throw new HttpError(400, 'Missing path');
    if (!rawPath.endsWith('.md')) throw new HttpError(400, 'Markdown path must be a .md file');
    return path.resolve(rawPath);
  }
  if (typeof rawUrl !== 'string' || !rawUrl) throw new HttpError(400, 'Missing url');
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HttpError(400, `Invalid url: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(400, 'A browser url must be http(s)');
  }
  return rawUrl;
}

function readLines(query: URLSearchParams): number | undefined {
  const lines = query.get('lines');
  return lines === null ? undefined : Math.max(1, requireInt(lines, 'lines'));
}

/** Forward a panel op to the renderer (via the CLI panel bridge) and shape the reply. */
async function runPanelOp(
  ptyId: string,
  action: 'add',
  kind: CliPanelKind,
  value?: string,
  sandbox?: SandboxSpec | 'none',
  shell?: boolean,
): Promise<{ sessionId: string; kind: CliPanelKind; panels: unknown }> {
  if (!isSessionLive(ptyId)) throw new HttpError(404, `PTY ${ptyId} not found or inactive`);
  const result = await cliPanelRequest({
    ptyId,
    action,
    kind,
    value,
    ...(sandbox && { sandbox }),
    ...(shell && { shell }),
  });
  if (!result.ok) throw new HttpError(404, result.error ?? 'Panel operation failed');
  return { sessionId: ptyId, kind, panels: result.panels ?? [] };
}

/** A panel op that spans every kind, or the diff, which is not a panel. */
async function runTerminalPanelsOp(
  ptyId: string,
  action: 'list-all' | 'focus' | 'close' | 'hide' | 'diff-open' | 'diff-close',
  value?: string,
): Promise<{ sessionId: string; panels: unknown; diffOpen: boolean }> {
  if (!isSessionLive(ptyId)) throw new HttpError(404, `PTY ${ptyId} not found or inactive`);
  const result = await cliPanelRequest({ ptyId, action, value });
  if (!result.ok) throw new HttpError(404, result.error ?? 'Panel operation failed');
  return { sessionId: ptyId, panels: result.panels ?? [], diffOpen: result.diffOpen ?? false };
}

async function runTerminalOp(op: Omit<CliTerminalOp, 'requestId'>): Promise<CliTerminalResponse> {
  if (op.ptyId && !isSessionLive(op.ptyId)) throw new HttpError(404, `PTY ${op.ptyId} not found or inactive`);
  const result = await cliTerminalRequest(op);
  if (!result.ok) throw new HttpError(op.action === 'paste' ? 400 : 404, result.error ?? 'Terminal operation failed');
  return result;
}

function describeSession(session: SessionListing) {
  return {
    sessionId: session.ptyId,
    kind: session.surface,
    label: session.label,
    projectPath: session.projectPath,
    taskNumber: session.taskId ?? null,
    worktreePath: session.worktreePath ?? null,
    sandbox: outwardSandbox(session.sandbox?.provider ?? 'none'),
    agentStatus: session.agentStatus,
    ...(session.background && { background: session.background }),
  };
}

function taskSessions(project: string, taskNumber: number) {
  return listSessions()
    .filter((session) => !session.isRunner && session.projectPath === project && session.taskId === taskNumber)
    .map(describeSession);
}

/** Forward a tag op to the renderer, where a terminal's tags live. */
async function runTagOp(op: Omit<CliTagOp, 'requestId'>): Promise<CliTagResponse> {
  if (op.ptyId && !isSessionLive(op.ptyId)) throw new HttpError(404, `PTY ${op.ptyId} not found or inactive`);
  const result = await cliTagRequest(op);
  if (!result.ok) throw new HttpError(404, result.error ?? 'Tag operation failed');
  return result;
}

async function terminalTags(op: Omit<CliTagOp, 'requestId'>): Promise<{ sessionId: string; tags: string[] }> {
  const { tags } = await runTagOp(op);
  return { sessionId: op.ptyId!, tags: tags ?? [] };
}

function parseAnswer(body: Record<string, unknown>): ChatAnswer {
  if (typeof body.option === 'string') {
    return {
      kind: 'option',
      optionId: body.option,
      ...(typeof body.message === 'string' && { message: body.message }),
    };
  }
  if (body.answers && typeof body.answers === 'object') {
    const answers: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(body.answers as Record<string, unknown>)) {
      answers[key] = (Array.isArray(value) ? value : [value]).map(String);
    }
    return { kind: 'answers', answers };
  }
  if (body.cancel === true) return { kind: 'cancel' };
  throw new HttpError(400, 'Body needs option, answers or cancel');
}

const routes: Route[] = [
  // ── Tasks ────────────────────────────────────────────────────────
  route('GET', 'tasks', (r) => {
    return getTasksWithWorkspaces(requireProject(r.query));
  }),

  // Resolves the task owning the calling PTY. The project is derived from
  // the pty's record, so this route deliberately does not take ?project=.
  // Order matters: must come before 'tasks/:number' so the literal segment
  // wins the match against a numeric :number.
  route(
    'GET',
    'tasks/current',
    async (r) => {
      const ctx = getSessionTaskContext(r.auth.ptyId);
      if (!ctx) throw new HttpError(404, 'This session is not on a task');
      const task = await getTaskWithWorkspace(ctx.projectPath, ctx.taskId);
      if (!task) throw new HttpError(404, `Task ${ctx.taskId} not found`);
      return { ...task, sessions: taskSessions(ctx.projectPath, ctx.taskId) };
    },
    false,
    READ,
  ),

  route(
    'GET',
    'tasks/:number',
    async (r) => {
      const project = requireProject(r.query);
      const taskNumber = requireInt(r.segments[1], 'Task number');
      const task = await getTaskWithWorkspace(project, taskNumber);
      return task && { ...task, sessions: taskSessions(project, taskNumber) };
    },
    false,
    { level: 'read', owns: 'task' },
  ),

  route(
    'GET',
    'tasks/:number/sessions',
    (r) => taskSessions(requireProject(r.query), requireInt(r.segments[1], 'Task number')),
    false,
    { level: 'read', owns: 'task' },
  ),

  route(
    'POST',
    'tasks',
    (r) => {
      const project = requireProject(r.query);
      return createTodoTask(project, r.body.name as string | undefined, r.body.prompt as string | undefined);
    },
    true,
    // A to-do card only: starting one runs the start hook, and that route stays the host's.
    { level: 'task' },
  ),

  route(
    'POST',
    'tasks/start',
    async (r) => {
      const project = requireProject(r.query);
      // Validate hook-control flags up front so a bad request fails before
      // any worktree is created. The values themselves are forwarded to the
      // renderer in the cli:task-started push below.
      parseHookControl(r.body);
      await refuseMoveOutsideSandbox(r, project, 'start', null, callerIsHomeChat(r.auth.ptyId) ? 'chat' : undefined);
      return createTaskWorktree(
        project,
        r.body.name as string | undefined,
        r.body.prompt as string | undefined,
        r.body.branchName as string | undefined,
      );
    },
    true,
  ),

  route(
    'POST',
    'tasks/:number/start',
    async (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      parseHookControl(r.body);
      const task = await getTaskByNumber(project, num);
      await refuseMoveOutsideSandbox(r, project, 'start', task, callerIsHomeChat(r.auth.ptyId) ? 'chat' : undefined);
      return beginTask(project, num, r.body.branchName as string | undefined);
    },
    true,
  ),

  route(
    'PATCH',
    'tasks/:number/status',
    async (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      const status = r.body.status;
      if (typeof status !== 'string') throw new HttpError(400, 'Missing status in body');
      if (r.auth.scope === 'sandbox' && (r.body.hookMode === 'command' || r.body.hookSandbox !== undefined)) {
        throw new HttpError(403, 'A sandboxed terminal runs the hook as configured, or none');
      }
      // in_progress / in_review / done all fire a renderer-side hook and carry
      // the same hook-control flags as task-start. Validate them up front so a
      // bad hookMode fails before any status is written.
      if (status === 'in_progress' || status === 'in_review' || status === 'done') parseHookControl(r.body);
      const before = await getTaskByNumber(project, num);
      if (before?.status !== status && (status === 'in_progress' || status === 'in_review')) {
        const move = status === 'in_review' ? 'review' : before?.status === 'todo' ? 'start' : 'continue';
        await refuseMoveOutsideSandbox(r, project, move, before);
      }
      const closing = status === 'done' && before?.status !== 'done' ? chatsOnTask(project, num) : [];
      const result = await quietForChat(r, project, num, () =>
        setTaskStatusWithHooks(project, num, status as 'todo' | 'in_progress' | 'in_review' | 'done'),
      );
      return closing.length > 0 && isSuccessfulMutation(result) ? { ...result, endedChats: closing } : result;
    },
    true,
    OWN_TASK,
  ),

  route(
    'PATCH',
    'tasks/:number/name',
    (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      if (typeof r.body.name !== 'string') throw new HttpError(400, 'Missing name in body');
      return setTaskName(project, num, r.body.name);
    },
    true,
    OWN_TASK,
  ),

  route(
    'PATCH',
    'tasks/:number/description',
    (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      if (typeof r.body.description !== 'string') throw new HttpError(400, 'Missing description in body');
      return setTaskDescription(project, num, r.body.description);
    },
    true,
    OWN_TASK,
  ),

  route(
    'PATCH',
    'tasks/:number/merge-target',
    (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      if (typeof r.body.mergeTarget !== 'string') throw new HttpError(400, 'Missing mergeTarget in body');
      return setTaskMergeTarget(project, num, r.body.mergeTarget);
    },
    true,
  ),

  route(
    'DELETE',
    'tasks/:number',
    (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      const permanent = r.query.get('permanent') === '1';
      if (permanent && r.auth.sandboxed) {
        throw new HttpError(403, 'Deleting a task for good is not allowed from a sandbox');
      }
      return quietForChat(r, project, num, async () => {
        const trashed = await trashTask(project, num);
        if (!permanent || !trashed.success) return trashed;
        const purged = await purgeTask(project, num, { deleteBranch: true });
        return {
          ...purged,
          taskNumber: num,
          deleted: purged.success,
          ...(trashed.branch && { branch: trashed.branch, branchDeleted: !purged.branchKept }),
          ...(trashed.worktreeTrashed && { worktreeTrashed: trashed.worktreeTrashed }),
          ...(trashed.worktreeKept && { worktreeKept: trashed.worktreeKept }),
        };
      });
    },
    true,
  ),

  route(
    'POST',
    'tasks/:number/restore',
    (r) => {
      const project = requireProject(r.query);
      const num = requireInt(r.segments[1], 'Task number');
      return quietForChat(r, project, num, async () => {
        const restored = await restoreTask(project, num);
        if (!restored.success) throw new HttpError(404, restored.error ?? `Task ${num} is not in the trash`);
        return { ...restored, task: await getTaskWithWorkspace(project, num) };
      });
    },
    true,
  ),

  route('GET', 'trash', (r) => {
    const project = r.query.get('project') ? requireProject(r.query) : null;
    const trash = listTrash();
    return project ? { ...trash, tasks: trash.tasks.filter((t) => t.projectPath === project) } : trash;
  }),

  // ── Hooks ────────────────────────────────────────────────────────
  route('GET', 'hooks', async (r) => {
    const hooks = await getHooks(requireProject(r.query));
    return Object.fromEntries(
      Object.entries(hooks).map(([type, hook]) => [
        type,
        hook.sandbox ? { ...hook, sandbox: outwardSandbox(hook.sandbox) } : hook,
      ]),
    );
  }),

  route(
    'PUT',
    'hooks/:type',
    (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const type = r.segments[1];
      if (isActiveSandbox(parseSandbox(r.body.sandbox, 'sandbox')) && !SANDBOXABLE_HOOK_TYPES.includes(type)) {
        throw new HttpError(400, `The ${type} hook cannot run in a sandbox`);
      }
      return saveHook(project, { ...r.body, type } as Parameters<typeof saveHook>[1]);
    },
    true,
  ),

  route(
    'DELETE',
    'hooks/:type',
    (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const type = r.segments[1];
      return deleteHook(project, type as Parameters<typeof deleteHook>[1]);
    },
    true,
  ),

  // ── How a project's tasks open ───────────────────────────────────
  route('GET', 'task-opening', (r) => describeTaskOpening(requireProject(r.query))),

  route(
    'PUT',
    'task-opening',
    async (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const { surface, agent } = r.body;
      if (surface !== undefined && surface !== 'terminal' && surface !== 'chat') {
        throw new HttpError(400, `Invalid surface: ${String(surface)}. Must be terminal or chat`);
      }
      if (agent !== undefined && agent !== 'default' && !isChatAgentId(agent)) {
        throw new HttpError(
          400,
          `Invalid agent: ${String(agent)}. Must be default or one of: ${CHAT_AGENT_IDS.join(', ')}`,
        );
      }
      const next: TaskOpening = {
        ...(await loadTaskOpening(project)),
        ...(surface !== undefined && { surface }),
        ...(agent !== undefined && { agent: isChatAgentId(agent) ? agent : null }),
      };
      await setGlobalSetting(taskOpeningKey(project), JSON.stringify(next));
      return describeTaskOpening(project);
    },
    true,
  ),

  // ── What moves do to a task that opened as a chat ────────────────
  route('GET', 'chat-hooks', async (r) => {
    const { chatHooks } = await loadTaskOpening(requireProject(r.query));
    return Object.fromEntries(Object.entries(chatHooks).map(([type, hook]) => [type, outwardChatHook(hook)]));
  }),

  route(
    'PUT',
    'chat-hooks/:type',
    async (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const type = requireChatHookType(r.segments[1]);
      const { script, message } = r.body;
      const sandbox = r.body.sandbox === 'default' ? 'default' : parseSandbox(r.body.sandbox, 'sandbox');
      if (script !== undefined && typeof script !== 'string') throw new HttpError(400, 'script must be a string');
      if (message !== undefined && typeof message !== 'string') throw new HttpError(400, 'message must be a string');
      if (message !== undefined && type === 'done') {
        throw new HttpError(400, "The done hook has no message: done closes the task's chats");
      }
      if (script === undefined && message === undefined && sandbox === undefined) {
        throw new HttpError(400, 'Give a script, a message, a sandbox, or any of them');
      }
      const opening = await loadTaskOpening(project);
      const { sandbox: current, ...stored } = opening.chatHooks[type];
      const kept = sandbox === 'default' ? undefined : (sandbox ?? current);
      const hook: ChatHook = {
        script: script ?? stored.script,
        message: message ?? stored.message,
        ...(kept && { sandbox: kept }),
      };
      await setGlobalSetting(
        taskOpeningKey(project),
        JSON.stringify({ ...opening, chatHooks: { ...opening.chatHooks, [type]: hook } }),
      );
      return outwardChatHook(hook);
    },
    true,
  ),

  route(
    'DELETE',
    'chat-hooks/:type',
    async (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const type = requireChatHookType(r.segments[1]);
      const opening = await loadTaskOpening(project);
      await setGlobalSetting(
        taskOpeningKey(project),
        JSON.stringify({ ...opening, chatHooks: { ...opening.chatHooks, [type]: { script: '', message: '' } } }),
      );
      return { success: true };
    },
    true,
  ),

  // ── Worktree settings ────────────────────────────────────────────
  route('GET', 'worktree-settings', async (r) =>
    describeWorktreeSettings(
      parseWorktreeSettings(await getGlobalSetting(worktreeSettingsKey(requireProject(r.query)))),
    ),
  ),

  route(
    'PUT',
    'worktree-settings',
    async (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const { mode, branchFrom } = r.body;
      if (mode !== undefined && !isWorktreeMode(mode)) {
        throw new HttpError(400, `Invalid mode: ${String(mode)}. Must be one of: ${WORKTREE_MODES.join(', ')}`);
      }
      if (branchFrom !== undefined && branchFrom !== null && typeof branchFrom !== 'string') {
        throw new HttpError(400, 'branchFrom must be a string or null');
      }
      const base = branchFrom || null;
      if (base && !(await branchNamedBy(project, base))) {
        throw new HttpError(400, `${base} isn't a branch in this repository`);
      }
      const next = {
        ...parseWorktreeSettings(await getGlobalSetting(worktreeSettingsKey(project))),
        ...(mode !== undefined && { mode }),
        ...(branchFrom !== undefined && { base }),
      };
      await setGlobalSetting(worktreeSettingsKey(project), serializeWorktreeSettings(next));
      return describeWorktreeSettings(next);
    },
    true,
  ),

  // ── A project's lenses (the groupings a diff can be read by; a PR's own lens is under pulls) ──
  route('GET', 'project-lenses', (r) => listLenses(requireProject(r.query))),

  route('GET', 'lens-agent', async (r) => ({ agent: (await getLensAgentChoice(requireProject(r.query))) ?? 'auto' })),

  route(
    'PUT',
    'lens-agent',
    async (r) => {
      const project = requireProject(r.query);
      const { agent } = r.body;
      if (agent !== 'auto' && !LENS_AGENTS.some((a) => a.id === agent)) {
        throw new HttpError(
          400,
          `Invalid agent: ${String(agent)}. Must be auto or one of: ${LENS_AGENTS.map((a) => a.id).join(', ')}`,
        );
      }
      await setLensAgentChoice(project, agent === 'auto' ? null : (agent as string));
      return { agent };
    },
    true,
  ),

  route(
    'POST',
    'project-lenses',
    async (r) => {
      const project = requireProject(r.query);
      const input = lensInput(r.body, { name: '', instruction: '' });
      refuseLensNameTaken(await listLenses(project), input.name);
      return saveLens(project, input);
    },
    true,
  ),

  route(
    'PUT',
    'project-lenses/:lens',
    async (r) => {
      const project = requireProject(r.query);
      const lenses = await listLenses(project);
      const lens = findLens(lenses, r.segments[1]);
      const input = lensInput(r.body, lens);
      refuseLensNameTaken(
        lenses.filter((other) => other.id !== lens.id),
        input.name,
      );
      return saveLens(project, { id: lens.id, ...input });
    },
    true,
  ),

  route(
    'DELETE',
    'project-lenses/:lens',
    async (r) => {
      const project = requireProject(r.query);
      const lens = findLens(await listLenses(project), r.segments[1]);
      await deleteLens(project, lens.id);
      return lens;
    },
    true,
  ),

  route('POST', 'sandbox/wrap', (r) => {
    hostOnly(r);
    const { argv, cwd, backend } = r.body;
    if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === 'string')) {
      throw new HttpError(400, 'argv must be a non-empty array of strings');
    }
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new HttpError(400, 'cwd must be an absolute path');
    if (backend !== undefined && !isSandboxBackendId(backend))
      throw new HttpError(400, `Invalid backend: ${String(backend)}`);
    return wrapCommand(r.auth.ptyId, isSandboxBackendId(backend) ? backend : 'nono', argv as string[], cwd).catch(
      (error: unknown) => {
        throw new HttpError(409, error instanceof Error ? error.message : String(error));
      },
    );
  }),

  route('POST', 'sandbox/release', (r) => {
    if (typeof r.body.token !== 'string') throw new HttpError(400, 'Missing token');
    releaseCommand(r.auth.ptyId, r.body.token);
    return { success: true };
  }),

  // ── Sandbox settings (where a project's work runs) ───────────────
  route('GET', 'sandbox-settings', (r) => {
    hostOnly(r);
    return describeSandboxSettings(requireProject(r.query));
  }),

  route(
    'PUT',
    'sandbox-settings',
    async (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const place = parseSandbox(r.body.default, 'default');
      const { profile, launcher } = r.body;
      const cliAccess = parseCliAccess(r.body.cliAccess);
      if (profile !== undefined && profile !== null && typeof profile !== 'string') {
        throw new HttpError(400, "profile must be a path, or null for the project's own");
      }
      if (launcher !== undefined && typeof launcher !== 'string') throw new HttpError(400, 'launcher must be a string');
      if (profile) await requireProfileFile(profile);
      if (launcher !== undefined) {
        const saved = await setCustomSandboxConfig(project, launcher.trim() ? { command: launcher } : {});
        if (!saved.success) throw new HttpError(400, saved.error ?? 'Could not save the launcher');
      }
      if (place) await setGlobalSetting(defaultSandboxSettingKey(project), place);
      if (cliAccess !== undefined) await setGlobalSetting(sandboxCliAccessSettingKey(project), cliAccess);
      if (profile !== undefined) await setNonoProfile(project, profile || null);
      return describeSandboxSettings(project);
    },
    true,
  ),

  // ── Terminals ────────────────────────────────────────────────────
  route('GET', 'terminals', () =>
    listSessions()
      .filter((session) => !session.isRunner)
      .map(describeSession),
  ),

  route(
    'GET',
    'terminals/:ptyId',
    (r) => {
      const session = listSessions().find((s) => s.ptyId === r.segments[1] && !s.isRunner);
      if (!session) throw new HttpError(404, `PTY ${r.segments[1]} not found or inactive`);
      return describeSession(session);
    },
    false,
    IN_OWN_PROJECT,
  ),

  route(
    'POST',
    'terminals',
    async (r) => {
      const projectPath = requireProject(r.query);
      const taskNumber = r.body.task === undefined ? undefined : requireInt(String(r.body.task), 'Task number');
      const { ptyId } = await runTerminalOp({
        action: 'open',
        projectPath,
        taskNumber,
        resume: r.body.resume === true,
        ...(await openedSandbox(r, projectPath)),
      });
      const session = listSessions().find((s) => s.ptyId === ptyId);
      if (!session) throw new HttpError(404, 'The terminal did not open');
      return describeSession(session);
    },
    true,
  ),

  route(
    'DELETE',
    'terminals/:ptyId',
    async (r) => {
      await runTerminalOp({ action: 'close', ptyId: r.segments[1] });
      return { sessionId: r.segments[1], closed: true };
    },
    true,
  ),

  route(
    'GET',
    'terminals/:ptyId/screen',
    async (r) => {
      refuseTerminalOutsideOwnSandbox(r, r.segments[1]);
      const { text, alternateScreen } = await runTerminalOp({
        action: 'read',
        ptyId: r.segments[1],
        lines: readLines(r.query),
      });
      return { sessionId: r.segments[1], text: text ?? '', alternateScreen: alternateScreen ?? false };
    },
    false,
    OWN_TERMINAL,
  ),

  route(
    'POST',
    'terminals/:ptyId/paste',
    async (r) => {
      if (typeof r.body.text !== 'string' || !r.body.text) throw new HttpError(400, 'Missing text');
      refuseTerminalOutsideOwnSandbox(r, r.segments[1]);
      await runTerminalOp({ action: 'paste', ptyId: r.segments[1], text: r.body.text });
      return { sessionId: r.segments[1], pasted: true };
    },
    true,
  ),

  route('POST', 'terminals/:ptyId/diff', (r) => runTerminalPanelsOp(r.segments[1], 'diff-open'), true, OWN_TERMINAL),
  route('DELETE', 'terminals/:ptyId/diff', (r) => runTerminalPanelsOp(r.segments[1], 'diff-close'), true, OWN_TERMINAL),

  // ── Asking the user ──────────────────────────────────────────────
  // Reachable at the lowest CLI access because the caller chooses nothing that
  // runs: the user reads the command and presses Run, or nothing happens.
  route('POST', 'ask/run', async (r) => askUser(r, await askRun(r)), false, READ),
  route('GET', 'ask/:id', askReadBack, false, READ),

  // ── Diff notes ───────────────────────────────────────────────────
  route(
    'GET',
    'diff-notes',
    (r) => {
      const ctx = callerContext(r);
      return liveNotes(ctx.worktreePath || ctx.projectPath);
    },
    false,
    READ,
  ),

  route('GET', 'tasks/:number/diff-notes', async (r) => {
    const project = requireProject(r.query);
    const num = requireInt(r.segments[1], 'Task number');
    const task = await getTaskWithWorkspace(project, num);
    if (!task) throw new HttpError(404, `Task ${num} not found`);
    if (!task.worktreePath) throw new HttpError(404, `Task ${num} has no worktree`);
    return liveNotes(task.worktreePath);
  }),

  // ── Tags ─────────────────────────────────────────────────────────
  route('GET', 'tags', async () => (await runTagOp({ action: 'list' })).listing ?? []),

  route(
    'GET',
    'terminals/:ptyId/tags',
    (r) => terminalTags({ action: 'get', ptyId: r.segments[1] }),
    false,
    OWN_TERMINAL,
  ),

  route(
    'POST',
    'terminals/:ptyId/tags',
    (r) => {
      const tag = typeof r.body.tag === 'string' ? r.body.tag.trim() : '';
      if (!tag) throw new HttpError(400, 'Missing tag in body');
      return terminalTags({ action: 'add', ptyId: r.segments[1], tag });
    },
    true,
    OWN_TERMINAL,
  ),

  route(
    'DELETE',
    'terminals/:ptyId/tags/:tag',
    (r) => terminalTags({ action: 'remove', ptyId: r.segments[1], tag: decodeURIComponent(r.segments[3]) }),
    true,
    OWN_TERMINAL,
  ),

  route(
    'DELETE',
    'terminals/:ptyId/tags',
    (r) => terminalTags({ action: 'clear', ptyId: r.segments[1] }),
    true,
    OWN_TERMINAL,
  ),

  // ── Chats ────────────────────────────────────────────────────────
  route('GET', 'chats', () => chatHost.list()),

  route(
    'POST',
    'chats/:id/restore',
    async (r) => {
      try {
        await restoreHomeChat(r.segments[1]);
      } catch (error) {
        throw new HttpError(404, error instanceof Error ? error.message : String(error));
      }
      return { id: r.segments[1], restored: true };
    },
    true,
  ),

  // The task menu's New chat for a task already under way, or the project's
  // for one with no task. Opened the way `terminal open` opens a terminal, so
  // a sandboxed caller reaches it alike.
  route(
    'POST',
    'chats',
    async (r) => {
      const projectPath = requireProject(r.query);
      const agent = r.body.agent;
      if (agent !== undefined && !isChatAgentId(agent)) {
        throw new HttpError(400, `Invalid agent: ${String(agent)}. Must be one of ${CHAT_AGENT_IDS.join(', ')}`);
      }
      const model = parseModel(r.body.model);
      const asked = typeof r.body.prompt === 'string' && r.body.prompt.trim() ? r.body.prompt : undefined;
      let taskNumber: number | undefined;
      let prompt = asked;
      if (r.body.task !== undefined) {
        taskNumber = requireInt(String(r.body.task), 'Task number');
        const task = await getTaskByNumber(projectPath, taskNumber);
        if (!task) throw new HttpError(404, `Task ${taskNumber} not found`);
        if (!task.branch || !task.worktreePath) {
          throw new HttpError(409, `Task ${taskNumber} is not started; start it with ouijit task start`);
        }
        const seeded =
          r.body.from === undefined
            ? { prompt: asked }
            : continuationPrompt(String(r.body.from), { projectPath, taskNumber, name: task.name }, asked);
        if ('error' in seeded) throw new HttpError(seeded.status, seeded.error);
        prompt = seeded.prompt;
      } else if (r.body.from !== undefined) {
        throw new HttpError(400, '--from carries on a chat of a task, so it needs --task');
      }
      const reused =
        taskNumber !== undefined && r.body.from === undefined && emptyChatToReuse(r, projectPath, taskNumber);
      if (reused) {
        if (model) await chatHost.setModel(reused, model);
        if (prompt) {
          const sender = r.auth.ptyId && callerTerminal(r.auth.ptyId);
          await chatHost.prompt(reused, {
            text: prompt,
            from: sender || undefined,
            quiet: !!sender && chatHost.isLive(sender),
          });
        }
        const session = listSessions().find((s) => s.ptyId === reused);
        return session ? describeSession(session) : { sessionId: reused };
      }
      await refuseChatOutsideSandbox(r, projectPath);
      const opening = generateId('pty');
      if (r.auth.ptyId && chatHost.isLive(r.auth.ptyId)) chatHost.openedBy(opening, r.auth.ptyId);
      const { ptyId } = await runTerminalOp({
        action: 'open',
        projectPath,
        ...(taskNumber !== undefined && { taskNumber }),
        ...(await openedSandbox(r, projectPath)),
        chat: {
          id: opening,
          ...(agent !== undefined && { agent }),
          ...(prompt && { prompt }),
          ...(model && { model }),
        },
      });
      if (!ptyId) throw new HttpError(404, 'The chat did not open');
      const session = listSessions().find((s) => s.ptyId === ptyId);
      return session ? describeSession(session) : { sessionId: ptyId };
    },
    true,
  ),

  route(
    'GET',
    'chats/:ptyId',
    async (r) => {
      const id = r.segments[1];
      const after = r.query.get('after');
      if (after !== null) {
        const wait = Math.min(Number(r.query.get('wait') ?? 0) || 0, 30) * 1000;
        const events = await chatHost.waitFor(id, requireInt(after, 'after'), wait);
        if (events === null) throw new HttpError(410, 'Those events are gone; read the chat again');
        return { id, events };
      }
      const snapshot = chatHost.snapshot(id);
      if (!snapshot) throw new HttpError(404, `Chat ${id} not found`);
      return {
        ...snapshot,
        text: transcriptText(snapshot.nodes),
        unread: chatHost.unread(id),
        pending: pendingRequests(snapshot.nodes).map((node) => ({
          id: node.id,
          title: node.title,
          detail: node.detail,
          options: node.options,
          questions: node.questions,
        })),
      };
    },
    false,
    OWN_TERMINAL,
  ),

  route(
    'POST',
    'chats/:id/messages',
    async (r) => {
      const text = typeof r.body.text === 'string' ? r.body.text : '';
      if (!text.trim()) throw new HttpError(400, 'Missing text in body');
      // An agent's message steers, or stops the turn to start the next: one queued behind a long turn can wait hours.
      const delivery = r.body.delivery === 'interrupt' ? 'interrupt' : 'auto';
      refuseOutsideOwnSandbox(r, r.segments[1]);
      const sender = r.auth.ptyId && callerTerminal(r.auth.ptyId);
      const from = sender && sender !== r.segments[1] ? sender : undefined;
      await revive(r.segments[1]);
      try {
        const id = await chatHost.prompt(
          r.segments[1],
          { text, from, quiet: from !== undefined && chatHost.isLive(from) },
          delivery,
        );
        return { id };
      } catch (error) {
        if (error instanceof ChatSessionNotFound) throw new HttpError(404, error.message);
        throw error;
      }
    },
    true,
  ),

  route(
    'POST',
    'chats/:id/requests/:requestId',
    async (r) => {
      const id = r.segments[1];
      // An agent answering its own approval would make the approval meaningless.
      if (r.auth.ptyId === id) throw new HttpError(403, 'A chat cannot answer its own requests');
      refuseOutsideOwnSandbox(r, id);
      await refuseEnded(id);
      const answer = parseAnswer(r.body);
      try {
        if (!chatHost.answer(id, r.segments[3], answer, { byChat: callerIsHomeChat(r.auth.ptyId) })) {
          throw new HttpError(409, 'That request is no longer waiting; it was answered or cancelled');
        }
        void answered(r.auth.ptyId, id, r.segments[3], answer);
        return { success: true };
      } catch (error) {
        if (error instanceof ChatSessionNotFound) throw new HttpError(404, error.message);
        throw error;
      }
    },
    true,
  ),

  // ── Chat's own settings (app-wide, not project-scoped) ───────────
  route('GET', 'chat-settings', describeChatSettings),

  route(
    'PUT',
    'chat-settings',
    async (r) => {
      const { enabled, agent, taskAgent, instructions, wake, launcher } = r.body;
      const sandbox = parseSandbox(r.body.sandbox, 'sandbox');
      if (sandbox !== undefined || launcher !== undefined) hostOnly(r);
      if (launcher !== undefined && typeof launcher !== 'string') throw new HttpError(400, 'launcher must be a string');
      if (enabled !== undefined && typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be a boolean');
      if (agent !== undefined && !isChatAgentId(agent)) {
        throw new HttpError(400, `Invalid agent: ${String(agent)}. Must be one of: ${CHAT_AGENT_IDS.join(', ')}`);
      }
      if (taskAgent !== undefined && !isChatAgentId(taskAgent)) {
        throw new HttpError(
          400,
          `Invalid taskAgent: ${String(taskAgent)}. Must be one of: ${CHAT_AGENT_IDS.join(', ')}`,
        );
      }
      if (instructions !== undefined && typeof instructions !== 'string') {
        throw new HttpError(400, 'instructions must be a string');
      }
      const wakes = parseWakes(wake);
      const pinned = parsePinned(r.body.pinned);

      const before = await loadHomeChatSettings();
      // Chat restarts on either, as the user's own.
      if (agent !== undefined || instructions !== undefined) refuseAgentOutsideSandbox(r.auth, agent ?? before.agent);
      const launcherBefore = (await getCustomSandboxConfig(homeChatDir())).command ?? '';
      if (launcher !== undefined) {
        const saved = await setCustomSandboxConfig(homeChatDir(), { command: launcher });
        if (!saved.success) throw new HttpError(400, saved.error ?? 'Could not save the launcher');
      }
      const launcherChanged = launcher !== undefined && launcher.trim() !== launcherBefore;
      const next = {
        agent: agent ?? before.agent,
        sandbox: sandbox ?? before.sandbox,
        instructions: instructions?.trim() ?? before.instructions,
        wake: { ...before.wake, ...wakes },
      };
      if (enabled !== undefined) await setGlobalSetting(CHAT_SETTING_KEYS.enabled, enabled ? '1' : '');
      if (taskAgent !== undefined) await setGlobalSetting(CHAT_SETTING_KEYS.taskAgent, taskAgent);
      if (agent !== undefined) await setGlobalSetting(HOME_CHAT_SETTING_KEYS.agent, next.agent);
      if (sandbox !== undefined) await setGlobalSetting(HOME_CHAT_SETTING_KEYS.sandbox, next.sandbox);
      if (instructions !== undefined) await setGlobalSetting(HOME_CHAT_SETTING_KEYS.instructions, next.instructions);
      if (wakes) await setGlobalSetting(HOME_CHAT_SETTING_KEYS.wake, JSON.stringify(next.wake));
      if (pinned !== undefined) await setPinnedHomeChats(pinned);
      if (
        enabled !== false &&
        (next.agent !== before.agent ||
          next.sandbox !== before.sandbox ||
          next.instructions !== before.instructions ||
          (launcherChanged && next.sandbox === 'custom'))
      ) {
        await reconfigureHomeChats();
      }
      return describeChatSettings();
    },
    true,
  ),

  // ── Machines (Settings → Machines) ───────────────────────────────
  route('GET', 'machines', () => machineList()),
  route('GET', 'machines/ssh-hosts', () => machineSshHosts()),

  route(
    'POST',
    'machines',
    async (r) => {
      hostOnly(r);
      const { target, name } = r.body;
      if (typeof target !== 'string' || !target.trim()) throw new HttpError(400, 'Missing target');
      if (name !== undefined && typeof name !== 'string') throw new HttpError(400, 'name must be a string');
      const host = parseMachineTarget(target);
      if (!host) throw new HttpError(400, 'Give a host, like gpu-server or user@host:2222');
      const added = await addMachine(target, name).catch((error: unknown) => {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      });
      return machineAfter(host, added);
    },
    true,
  ),

  route(
    'POST',
    'machines/:name/:action',
    async (r) => {
      hostOnly(r);
      const host = machineHost(r.segments[1]);
      const act = MACHINE_ACTIONS[r.segments[2]];
      if (!act) throw new HttpError(404, `No machine action ${r.segments[2]}`);
      return machineAfter(host, await act(host));
    },
    true,
  ),

  route('GET', 'machines/:name/login-command', (r) => {
    hostOnly(r);
    return machineLoginCommand(machineHost(r.segments[1]));
  }),

  route(
    'PATCH',
    'machines/:name',
    async (r) => {
      hostOnly(r);
      const host = machineHost(r.segments[1]);
      const { enabled, startAtBoot, forwardAgent } = r.body;
      for (const [key, value] of Object.entries({ enabled, startAtBoot, forwardAgent })) {
        if (value !== undefined && typeof value !== 'boolean') throw new HttpError(400, `${key} must be a boolean`);
      }
      if (enabled === undefined && startAtBoot === undefined && forwardAgent === undefined) {
        throw new HttpError(400, 'Nothing to set: give at least one option');
      }
      if (enabled !== undefined) await setMachineEnabled(host, enabled as boolean);
      if (startAtBoot !== undefined) await setMachineOption(host, 'startAtBoot', startAtBoot as boolean);
      if (forwardAgent !== undefined) await setMachineOption(host, 'forwardAgent', forwardAgent as boolean);
      return machineAfter(host, machineList());
    },
    true,
  ),

  route(
    'DELETE',
    'machines/:name',
    async (r) => {
      hostOnly(r);
      const host = machineHost(r.segments[1]);
      const forget = r.query.get('forget') === '1';
      const { removed, uninstalled } = await removeMachine(host, forget);
      if (!removed) {
        throw new HttpError(
          409,
          `Couldn't reach ${r.segments[1]}, so nothing on it was uninstalled. To forget it here anyway: ouijit machine remove ${r.segments[1]} --forget`,
        );
      }
      return { success: true, removed: host, uninstalled };
    },
    true,
  ),

  // ── What Chat follows ────────────────────────────────────────────
  route('GET', 'following', (r) => following(chatCaller(r)), false, CHAT_LISTENS),
  route(
    'PUT',
    'following/tasks/:number',
    async (r) => {
      const project = requireProject(r.query);
      const taskNumber = requireInt(r.segments[2], 'Task number');
      if (!(await findTask(project, taskNumber))) throw new HttpError(404, `Task ${taskNumber} not found`);
      follow(chatCaller(r), taskSubject({ projectPath: project, taskNumber }));
      return { success: true };
    },
    true,
    CHAT_LISTENS,
  ),
  route(
    'DELETE',
    'following/tasks/:number',
    (r) => {
      chatCaller(r);
      unfollow(
        taskSubject({ projectPath: requireProject(r.query), taskNumber: requireInt(r.segments[2], 'Task number') }),
      );
      return { success: true };
    },
    true,
    CHAT_LISTENS,
  ),
  route(
    'PUT',
    'following/chats/:id',
    async (r) => {
      const subject = await followSubject(r.segments[2]);
      if (!subject) throw new HttpError(404, `No chat or automation ${r.segments[2]}`);
      follow(chatCaller(r), subject);
      return { success: true };
    },
    true,
    CHAT_LISTENS,
  ),
  route(
    'DELETE',
    'following/chats/:id',
    async (r) => {
      chatCaller(r);
      unfollow((await followSubject(r.segments[2]).catch(() => null)) ?? r.segments[2]);
      return { success: true };
    },
    true,
    CHAT_LISTENS,
  ),

  route(
    'POST',
    'chats/:id/interrupt',
    async (r) => {
      refuseOutsideOwnSandbox(r, r.segments[1]);
      await refuseEnded(r.segments[1]);
      try {
        await chatHost.interrupt(r.segments[1]);
        return { success: true };
      } catch (error) {
        if (error instanceof ChatSessionNotFound) throw new HttpError(404, error.message);
        throw error;
      }
    },
    true,
  ),

  // ── Projects ─────────────────────────────────────────────────────
  route('GET', 'projects', () => {
    return getProjectList();
  }),
  route(
    'POST',
    'projects',
    (r) => {
      const name = typeof r.body.name === 'string' ? r.body.name.trim() : '';
      if (!name) throw new HttpError(400, 'Missing name in body');
      if (typeof r.body.machine === 'string') return createProjectOn(machineHost(r.body.machine), name, r.auth);
      return createAndRegisterProject({ name });
    },
    true,
  ),
  route(
    'POST',
    'projects/add',
    (r) => {
      if (typeof r.body.path !== 'string' || !path.isAbsolute(r.body.path)) {
        throw new HttpError(400, 'Missing an absolute path in body');
      }
      return addExistingProject(r.body.path);
    },
    true,
  ),

  route('GET', 'projects/current', (r) => ({ projectPath: callerContext(r).projectPath }), false, READ),
  route(
    'PUT',
    'projects/icon',
    (r) => {
      if (typeof r.body.image !== 'string') throw new HttpError(400, 'Missing image in body');
      return projectIconChange(setProjectIcon(requireProject(r.query), Buffer.from(r.body.image, 'base64')));
    },
    true,
    undefined,
    MAX_ICON_REQUEST_BYTES,
  ),
  route('DELETE', 'projects/icon', (r) => projectIconChange(clearProjectIcon(requireProject(r.query))), true),

  // ── Automations ──────────────────────────────────────────────────
  // A standalone automation on another machine is named by ?machine=ssh://<host>/, which runApi forwards.
  route(
    'GET',
    'automations',
    (r) =>
      automationCall(() =>
        listAutomations({
          ...(r.query.get('project') && { project: r.query.get('project')! }),
          standalone: r.query.has('standalone'),
        }),
      ),
    false,
    READ,
  ),
  route(
    'POST',
    'automations',
    (r) =>
      automationCall(async () => {
        const created = await automationApi.create(hostOwned(r), callerOf(r.auth.ptyId));
        if (r.auth.ptyId && chatHost.isLive(r.auth.ptyId)) follow(r.auth.ptyId, automationKey(created.id));
        return created;
      }),
    true,
  ),
  route('GET', 'automations/:id', (r) => automationCall(() => viewOf(requireDefinition(r.segments[1]))), false, READ),
  route('PATCH', 'automations/:id', (r) => automationCall(() => automationApi.edit(r.segments[1], hostOwned(r))), true),
  route(
    'DELETE',
    'automations/:id',
    (r) =>
      automationCall(async () => {
        hostOnly(r);
        const deleted = await deleteAutomation(r.segments[1]);
        unfollow(automationKey(r.segments[1]));
        return deleted;
      }),
    true,
  ),
  route(
    'POST',
    'automations/:id/create',
    (r) => automationCall(() => (hostOnly(r), automationApi.confirm(r.segments[1], r.body))),
    true,
  ),
  route(
    'POST',
    'automations/:id/pause',
    (r) => automationCall(() => (hostOnly(r), automationApi.pause(r.segments[1]))),
    true,
  ),
  route('POST', 'automations/:id/dismiss', (r) => automationCall(() => seeAutomation(r.segments[1])), true),
  route(
    'POST',
    'automations/:id/resume',
    (r) => automationCall(() => (hostOnly(r), automationApi.resume(r.segments[1]))),
    true,
  ),
  route(
    'POST',
    'automations/:id/run',
    (r) =>
      automationCall(
        () => (
          hostOnly(r),
          automationApi.runNow(
            r.segments[1],
            typeof r.body.text === 'string' ? r.body.text : undefined,
            callerOf(r.auth.ptyId),
          )
        ),
      ),
    true,
  ),
  route(
    'POST',
    'automations/:id/trigger',
    (r) => automationCall(() => automationApi.trigger(r.segments[1], r.body, 'cli', undefined, callerOf(r.auth.ptyId))),
    true,
    READ,
    MAX_TRIGGER_BYTES,
  ),
  route(
    'GET',
    'automations/:id/logs',
    (r) => automationCall(() => automationApi.logs(r.segments[1], r.query)),
    false,
    READ,
  ),
  route(
    'POST',
    'automations/:id/secret',
    (r) => automationCall(() => (hostOnly(r), rotateSecret(r.segments[1]))),
    true,
  ),

  // ── Scripts ──────────────────────────────────────────────────────
  route('GET', 'scripts', (r) => {
    return getScripts(requireProject(r.query));
  }),

  route(
    'PUT',
    'scripts/:id',
    (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      return saveScript(project, r.body as unknown as Parameters<typeof saveScript>[1]);
    },
    true,
  ),

  route(
    'DELETE',
    'scripts/:id',
    (r) => {
      hostOnly(r);
      const project = requireProject(r.query);
      const id = r.segments[1];
      return deleteScript(project, id);
    },
    true,
  ),

  // ── Themes (global appearance — not project-scoped) ─────────────
  // Same persistence the renderer theme manager uses (ui:theme /
  // ui:customThemes in global settings); mutations push cli:theme-changed
  // so the renderer re-reads and re-applies live.
  route('GET', 'themes', async () => {
    const stored = await getGlobalSetting(THEME_PREFERENCE_KEY);
    return {
      preference: stored && isThemePreference(stored) ? stored : 'system',
      presets: PRESET_THEMES,
      customThemes: await readCustomThemes(),
    };
  }),

  route(
    'PUT',
    'themes/preference',
    async (r) => {
      const preference = r.body.preference;
      if (typeof preference !== 'string' || !isThemePreference(preference)) {
        throw new HttpError(400, 'Invalid preference: must be system, light, dark, or custom:<id>');
      }
      if (preference.startsWith('custom:')) {
        const merged = withPresets(await readCustomThemes());
        if (!merged.some((t) => `custom:${t.id}` === preference)) {
          throw new HttpError(404, `No theme with id '${preference.slice('custom:'.length)}'`);
        }
      }
      await setGlobalSetting(THEME_PREFERENCE_KEY, preference);
      return { success: true, preference };
    },
    true,
  ),

  route(
    'PUT',
    'themes/custom/:id',
    async (r) => {
      const id = decodeURIComponent(r.segments[2]);
      // The URL segment is authoritative for the id (PUT semantics).
      const theme = parseCustomTheme({ ...r.body, id });
      if (!theme) {
        throw new HttpError(
          400,
          'Invalid theme: needs "name", "base" ("dark" or "light"), and a "tokens" object of --token overrides',
        );
      }
      const list = await readCustomThemes();
      await setGlobalSetting(CUSTOM_THEMES_KEY, JSON.stringify(upsertCustomTheme(list, theme)));
      return { success: true, theme };
    },
    true,
  ),

  route(
    'DELETE',
    'themes/custom/:id',
    async (r) => {
      const id = decodeURIComponent(r.segments[2]);
      const list = await readCustomThemes();
      if (!list.some((t) => t.id === id)) throw new HttpError(404, `No custom theme with id '${id}'`);
      await setGlobalSetting(CUSTOM_THEMES_KEY, JSON.stringify(list.filter((t) => t.id !== id)));
      // Same rule as the renderer's deleteCustomTheme: removing a user copy
      // of a preset restores the preset, so the selection stays valid.
      const preference = await getGlobalSetting(THEME_PREFERENCE_KEY);
      if (selectionOrphanedByDelete(preference, id)) {
        await setGlobalSetting(THEME_PREFERENCE_KEY, 'system');
      }
      return { success: true };
    },
    true,
  ),

  // ── Pull requests ─────────────────────────────────────────────────
  // Reads shell out to `gh` with the user's credentials, which stay in this
  // process: what crosses is pull requests, as Linear's issues do below.
  route(
    'GET',
    'pulls',
    async (r) => {
      const project = await requireGithub(requireProject(r.query));
      const inbox = await getGithubInbox(project, undefined, {
        states: listState(r, PR_STATES),
        limit: listLimit(r, PR_LIST_LIMIT),
      });
      const shown = inbox.needsReview.length + inbox.mine.length + inbox.others.length;
      return { ...inbox, truncated: shown < inbox.total };
    },
    false,
    READ,
  ),

  route('GET', 'pulls/:pr', (r) => getGithubPullRequest(requireProject(r.query), prNumber(r)), false, READ),

  route(
    'POST',
    'pulls/:pr/link',
    async (r) => {
      const project = requireProject(r.query);
      const num = prNumber(r);
      const taskNumber = r.body.taskNumber;
      if (typeof taskNumber !== 'number') throw new HttpError(400, 'Missing taskNumber in body');
      const result = await addTaskGithubPr(project, taskNumber, num);
      if (!result.success) throw new HttpError(400, result.error ?? 'Failed to link');
      return { success: true, taskNumber, prNumber: num };
    },
    true,
    OWN_TASK,
  ),

  route(
    'DELETE',
    'pulls/:pr/link/:number',
    async (r) => {
      const num = prNumber(r);
      const taskNumber = requireInt(r.segments[3], 'Task number');
      const result = await unlinkTaskFromPr(requireProject(r.query), taskNumber, num);
      if (!result.success) throw new HttpError(400, result.error ?? 'Failed to unlink');
      return { success: true, taskNumber, prNumber: num };
    },
    true,
    OWN_TASK,
  ),

  route(
    'GET',
    'issues',
    async (r) => {
      const { issues, total } = await listGithubIssues(
        await requireGithub(requireProject(r.query)),
        listState(r, ISSUE_STATES),
        listLimit(r, ISSUE_LIST_DEFAULT),
      );
      return { total, truncated: issues.length < total, issues };
    },
    false,
    READ,
  ),

  route(
    'GET',
    'issues/:issue',
    async (r) =>
      getGithubIssue(await requireGithub(requireProject(r.query)), requireInt(r.segments[1], 'Issue number')),
    false,
    READ,
  ),

  route(
    'POST',
    'issues/:issue/link',
    async (r) => {
      const project = requireProject(r.query);
      const issue = requireInt(r.segments[1], 'Issue number');
      const taskNumber = r.body.taskNumber;
      if (typeof taskNumber !== 'number') throw new HttpError(400, 'Missing taskNumber in body');
      const result = await linkGithubTaskToIssue(project, taskNumber, issue);
      if (!result.success) throw new HttpError(400, result.error ?? 'Failed to link');
      return { success: true, taskNumber, issue };
    },
    true,
    OWN_TASK,
  ),

  // ── Review drafts ─────────────────────────────────────────────────
  // Local rows that a person sends. A sandboxed caller cannot name itself: the
  // origin is stamped here, so a draft's provenance cannot be forged by the
  // thing that wrote it.
  route('GET', 'pulls/:pr/drafts', (r) => listDrafts(requireProject(r.query), prNumber(r)), false, READ),

  route(
    'POST',
    'pulls/:pr/drafts',
    async (r) => {
      const project = requireProject(r.query);
      if (typeof r.body.id === 'string') guardSandboxDraft(r, await getReviewDraft(r.body.id));
      const draft = await saveDraft(project, {
        ...draftInput(r.body),
        prNumber: prNumber(r),
        origin: r.auth.scope === 'sandbox' ? 'sandbox' : ((r.body.origin as string | undefined) ?? 'cli'),
      });
      return draft;
    },
    true,
    READ,
  ),

  route(
    'DELETE',
    'pulls/:pr/drafts/:id',
    async (r) => {
      const id = r.segments[3];
      if (!id) throw new HttpError(400, 'Missing draft id');
      const project = requireProject(r.query);
      guardSandboxDraft(r, await getReviewDraft(id));
      const result = await discardDraft(project, id, prNumber(r));
      if (!result.success) throw new HttpError(404, `No draft ${id} on pull request ${prNumber(r)}`);
      return result;
    },
    true,
    READ,
  ),

  // ── Lens ─────────────────────────────────────────────────────
  route(
    'GET',
    'pulls/:pr/lens',
    async (r) => {
      const project = requireProject(r.query);
      const headSha = r.query.get('headSha');
      if (!headSha) throw new HttpError(400, 'Missing ?headSha=');
      return getPullRequestLens(project, prNumber(r), headSha);
    },
    false,
    READ,
  ),

  route(
    'PUT',
    'pulls/:pr/lens',
    async (r) => {
      const project = requireProject(r.query);
      const headSha = r.body.headSha;
      const groups = r.body.groups;
      if (typeof headSha !== 'string' || !headSha) throw new HttpError(400, 'Missing headSha');
      const result = await setPullRequestLens(project, prNumber(r), headSha, { groups });
      if (!result.success) throw new HttpError(400, result.error ?? 'Invalid lens');
      return result;
    },
    true,
    READ,
  ),

  route(
    'DELETE',
    'pulls/:pr/lens',
    async (r) => clearPullRequestLens(requireProject(r.query), prNumber(r)),
    true,
    READ,
  ),

  // ── Linear ────────────────────────────────────────────────────────
  // Reads are sandbox-reachable and the key never crosses: the main process
  // holds it, and what comes back is issues. Writes to Linear itself are not
  // here at all — an agent stages a comment and a person sends it.
  route('GET', 'linear/issues', (r) => getLinearIssues(requireProject(r.query)), false, READ),

  route('GET', 'linear/issues/:id', (r) => getLinearIssue(requireProject(r.query), issueId(r)), false, READ),

  route(
    'POST',
    'linear/issues/:id/link',
    async (r) => {
      const project = requireProject(r.query);
      const taskNumber = r.body.taskNumber;
      if (typeof taskNumber !== 'number') throw new HttpError(400, 'Missing taskNumber in body');
      const result = await linkTaskToLinearIssue(project, taskNumber, issueId(r));
      if (!result.success) throw new HttpError(400, result.error ?? 'Failed to link');
      return { success: true, taskNumber, issue: issueId(r) };
    },
    true,
    OWN_TASK,
  ),

  // Drafts, on the same terms the pull request ones take: local rows with an
  // origin stamped here, so a sandboxed caller cannot forge one.
  route(
    'GET',
    'linear/issues/:id/drafts',
    async (r) => {
      const project = requireProject(r.query);
      return listLinearDrafts(project, await resolveLinearIssueId(project, issueId(r)));
    },
    false,
    READ,
  ),

  route(
    'POST',
    'linear/issues/:id/drafts',
    async (r) => {
      const project = requireProject(r.query);
      const body = r.body.body;
      if (typeof body !== 'string' || !body.trim()) throw new HttpError(400, 'Missing body');
      return saveLinearDraft(
        project,
        await resolveLinearIssueId(project, issueId(r)),
        body,
        r.auth.scope === 'sandbox' ? 'sandbox' : ((r.body.origin as string | undefined) ?? 'cli'),
      );
    },
    true,
    READ,
  ),

  route(
    'DELETE',
    'linear/issues/:id/drafts/:draftId',
    async (r) => {
      const draftId = r.segments[4];
      if (!draftId) throw new HttpError(400, 'Missing draft id');
      const project = requireProject(r.query);
      guardSandboxDraft(r, await findLinearDraft(project, draftId));
      return discardLinearDraft(project, draftId);
    },
    true,
    READ,
  ),

  // ── Panels ────────────────────────────────────────────────────────
  // A sandbox may list its own terminal's panels and read them, and attach
  // markdown from its worktree. Browser tabs and runners stay the host's: one loads
  // any URL in this window, the other runs a script on the host.
  route('GET', 'panels/:ptyId', (r) => runTerminalPanelsOp(r.segments[1], 'list-all'), false, OWN_TERMINAL),

  // Matched before the panel-kind routes, whose `:kind` would otherwise read `focus`, `close` or `hide`.
  route(
    'POST',
    'panels/:ptyId/focus',
    (r) => {
      if (typeof r.body.id !== 'string' || !r.body.id) throw new HttpError(400, 'Missing id');
      return runTerminalPanelsOp(r.segments[1], 'focus', r.body.id);
    },
    true,
    OWN_TERMINAL,
  ),

  route('POST', 'panels/:ptyId/hide', (r) => runTerminalPanelsOp(r.segments[1], 'hide'), true, OWN_TERMINAL),

  route(
    'POST',
    'panels/:ptyId/close',
    (r) => {
      if (typeof r.body.id !== 'string' || !r.body.id) throw new HttpError(400, 'Missing id');
      return runTerminalPanelsOp(r.segments[1], 'close', r.body.id);
    },
    true,
    OWN_TERMINAL,
  ),

  route(
    'GET',
    'panels/:ptyId/:id/screen',
    async (r) => {
      const result = await cliPanelRequest({
        ptyId: r.segments[1],
        action: 'read',
        value: r.segments[2],
        lines: readLines(r.query),
        ...(r.auth.sandboxed && { readerSandbox: callerSandbox(r.auth), readerPtyId: r.auth.ptyId }),
      });
      if (!result.ok) throw new HttpError(404, result.error ?? 'Panel read failed');
      return { sessionId: r.segments[1], id: r.segments[2], ...result.read };
    },
    false,
    OWN_TERMINAL,
  ),

  route(
    'POST',
    'panels/:ptyId/:kind',
    async (r) => {
      const ptyId = r.segments[1];
      const kind = parsePanelKind(r.segments[2]);
      if (kind === 'runner' && r.body.shell === true) return addShell(r, ptyId);
      if (kind === 'overview') return runPanelOp(ptyId, 'add', kind);
      const value = panelValue(kind, r.body.path, r.body.url, r.body.script);
      if (r.auth.sandboxed) return addSandboxedPanel(r, ptyId, kind, value);
      return runPanelOp(ptyId, 'add', kind, value, kind === 'runner' ? await hostRunnerSandbox(r, ptyId) : undefined);
    },
    true,
    OWN_TERMINAL,
  ),
];

// ── Sandbox CLI access ───────────────────────────────────────────────

interface SandboxCaller extends AuthContext {
  access: SandboxCliAccess;
  /** Whether the token is a sandbox's, which its scope stops saying at "Whole board". */
  sandboxed: boolean;
  /** Called on another machine's behalf, which decided what the caller may do; a sandbox it has is there, not here. */
  forwarded?: boolean;
}

/**
 * A sandboxed terminal's access comes from its project's setting. At
 * "Whole board" it is treated as a host caller throughout, handlers included.
 */
async function withCliAccess(auth: AuthContext): Promise<SandboxCaller> {
  if (auth.scope === 'host') return { ...auth, scope: 'host', access: 'all', sandboxed: false };
  const context = getSessionSpawnContext(auth.ptyId);
  const settings = auth.sandbox?.settings ?? context?.sandbox?.settings ?? context?.projectPath;
  const access = settings ? await sandboxCliAccessFor(settings) : 'read';
  return { ...auth, ...(access === 'all' && { scope: 'host' }), access, sandboxed: true };
}

function sandboxAllows(
  method: string,
  rule: SandboxRule | undefined,
  caller: SandboxCaller,
  params: Record<string, string>,
  query: URLSearchParams,
  body: Record<string, unknown>,
): boolean {
  if (callerIsHomeChat(caller.ptyId)) return homeChatAllows(method, rule, caller, params);
  if (rule?.owns === 'chat') return followsInOwnProject(caller, params, query);
  if (!rule || (rule.level === 'task' && caller.access !== 'task')) return false;
  const project = query.get('project');
  if (project !== null && project !== getSessionSpawnContext(caller.ptyId)?.projectPath) return false;
  if (rule.owns === 'terminal') return ownsTerminal(caller, params.ptyId);
  if (rule.owns === 'project') {
    const theirs = getSessionSpawnContext(params.ptyId)?.projectPath;
    return !!theirs && theirs === getSessionSpawnContext(caller.ptyId)?.projectPath;
  }
  if (rule.owns === 'task') return ownsTask(caller, query.get('project'), params.number ?? body.taskNumber);
  return true;
}

/**
 * Chat at View sees every project: anything read, its own card's tabs and
 * drafts, and following. What moves a task or steers an agent needs Whole board.
 */
function homeChatAllows(
  method: string,
  rule: SandboxRule | undefined,
  caller: SandboxCaller,
  params: Record<string, string>,
): boolean {
  if (method === 'GET') return true;
  if (rule?.level !== 'read') return false;
  if (rule.owns === 'terminal') return params.ptyId === caller.ptyId;
  return rule.owns !== 'project';
}

/** Following only routes news to a chat, so a project's chat follows its own project's work at any access. */
function followsInOwnProject(caller: SandboxCaller, params: Record<string, string>, query: URLSearchParams): boolean {
  const own = chatHost.snapshot(caller.ptyId)?.info;
  if (own?.role !== 'card') return false;
  if (params.id !== undefined) return chatHost.snapshot(params.id)?.info.projectPath === own.projectPath;
  if (params.number !== undefined) return query.get('project') === own.projectPath;
  return true;
}

function ownsTerminal(caller: SandboxCaller, ptyId: string | undefined): boolean {
  if (!ptyId) return false;
  if (ptyId === caller.ptyId) return true;
  if (caller.access !== 'task') return false;
  const own = getSessionTaskContext(caller.ptyId);
  const theirs = getSessionTaskContext(ptyId);
  return (
    !!own &&
    !!theirs &&
    own.projectPath === theirs.projectPath &&
    own.taskId === theirs.taskId &&
    !!getSessionSpawnContext(ptyId)?.sandbox
  );
}

function ownsTask(caller: SandboxCaller, project: string | null, taskNumber: unknown): boolean {
  const own = getSessionTaskContext(caller.ptyId);
  return !!own && own.projectPath === project && String(own.taskId) === String(taskNumber);
}

// ── Main handler ─────────────────────────────────────────────────────

export function handleApiRequest(req: IncomingMessage, res: ServerResponse): void {
  handleAsync(req, res).catch((err) => {
    apiLog.error('unhandled error', { error: err instanceof Error ? err.message : String(err) });
    if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
  });
}

async function handleAsync(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const method = req.method ?? 'GET';

  // Strip /api/ prefix
  const apiPath = url.pathname.replace(/^\/api\//, '');
  const segments = apiPath.split('/').filter(Boolean);

  // Every route requires a valid per-PTY bearer token. Sandboxed shells run
  // on the host, so loopback reachability is not a security boundary.
  const auth = authenticateRequest(req.headers['authorization']);
  if (!auth) {
    json(res, 401, { error: 'Unauthorized' });
    return;
  }

  // Capture-only routes: gated on OUIJIT_CAPTURE_MODE at runtime so they
  // simply don't exist in production builds. Auth is already required
  // (driver uses OUIJIT_CAPTURE_TOKEN registered via registerStaticToken).
  if (isCaptureMode() && method === 'POST' && segments[0] === 'capture') {
    let body: Record<string, unknown> = {};
    try {
      const raw = await readBody(req);
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      json(res, 400, { error: 'Invalid JSON body' });
      return;
    }
    try {
      let result: unknown;
      if (segments[1] === 'navigate') {
        result = await handleCaptureNavigate({ body });
      } else if (segments[1] === 'snapshot') {
        result = await handleCaptureSnapshot({ body });
      } else {
        json(res, 404, { error: `No capture route /api/capture/${segments[1] ?? ''}` });
        return;
      }
      json(res, 200, { data: result });
    } catch (err) {
      json(res, 400, { error: err instanceof Error ? err.message : 'Capture error' });
    }
    return;
  }

  const matched = matchRoute(routes, method, segments);
  if (!matched) {
    json(res, 404, { error: `No route for ${method} /api/${apiPath}` });
    return;
  }

  const caller = await withCliAccess(auth);
  // sandboxAllows refuses a non-host caller on a route with no rule, so that caller's body, however large, is never read.
  const mayCall = caller.scope === 'host' || matched.route.sandbox !== undefined;
  let body: Record<string, unknown> = {};
  if (mayCall && method !== 'GET' && method !== 'DELETE') {
    try {
      const raw = await readBody(req, matched.route.maxBody);
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      json(res, 400, { error: 'Invalid JSON body' });
      return;
    }
  }

  await runApi({ method, segments, query: url.searchParams, body }, caller, (status, data) => json(res, status, data));
}

export interface ApiCall {
  method: string;
  segments: string[];
  query: URLSearchParams;
  body: Record<string, unknown>;
}

/**
 * Who a call another machine's ouid forwards runs as: the host, narrowed to
 * what a sandbox may do where the caller was sandboxed there.
 */
export function forwardedCaller(call: ForwardedCall): SandboxCaller {
  const scope = call.fromSandbox?.scope ?? 'host';
  return { ptyId: '', scope, access: 'all', sandboxed: !!call.fromSandbox, forwarded: true };
}

/**
 * One API call by a caller already known. `reply` is called once, before the
 * pushes that follow a change. A call naming another machine's session or
 * project goes to that machine, and a listing takes in theirs.
 */
export async function runApi(
  call: ApiCall,
  caller: SandboxCaller,
  reply: (status: number, data: unknown) => void,
): Promise<void> {
  const { method, segments, body } = call;
  const apiPath = segments.join('/');
  const matched = matchRoute(routes, method, segments);
  if (!matched) {
    reply(404, { error: `No route for ${method} /api/${apiPath}` });
    return;
  }

  // Decided here, where the caller's sandbox and access are known, for a call another machine answers too.
  if (
    !caller.forwarded &&
    caller.scope !== 'host' &&
    !sandboxAllows(method, matched.route.sandbox, caller, matched.params, call.query, body)
  ) {
    reply(403, { error: 'Forbidden' });
    return;
  }

  const machine = !KEPT_HERE.has(matched.route.pattern[0]) && machineNamed([...segments, ...call.query.values(), body]);
  if (machine && method === 'PUT' && segments.join('/') === 'projects/icon') {
    reply(400, { error: MACHINE_PROJECT_ICON.error });
    return;
  }
  if (machine) {
    const taskNumber = segments[0] === 'tasks' ? Number(segments[1]) : NaN;
    const unquiet =
      callerIsHomeChat(caller.ptyId) && Number.isInteger(taskNumber)
        ? quietMove(call.query.get('project') ?? '', taskNumber)
        : null;
    // A chat messaged there is followed before the message goes: its agent can answer before the call returns.
    if (!caller.sandboxed) await followWhatItSetGoing(call, caller, null);
    try {
      const answer = await forwardApi(machine, {
        ...call,
        query: [...call.query],
        ...(caller.sandboxed && { fromSandbox: { scope: caller.scope } }),
      });
      if (answer.status === 200) {
        const data = (answer.data as { data?: unknown }).data;
        await followWhatItSetGoing(call, caller, data);
        const reached = messagedChat(call, data);
        if (caller.ptyId && reached) sentElsewhere(caller.ptyId, reached);
      }
      reply(answer.status, answer.data);
    } finally {
      unquiet?.();
    }
    return;
  }

  // A status PATCH to in_progress/in_review/done fires a renderer-side hook,
  // which needs the *old* status to disambiguate start vs continue and to skip
  // a no-op (status unchanged — e.g. re-running set-status on a task already in
  // that column would otherwise re-spawn the hook / re-show the dialog).
  // Capture it before the handler overwrites it.
  let prevStatus: string | undefined;
  if (
    isStatusPatchRoute(method, segments) &&
    (body.status === 'in_progress' || body.status === 'in_review' || body.status === 'done')
  ) {
    const num = parseInt(segments[1] ?? '', 10);
    if (!Number.isNaN(num)) {
      const existing = await getTaskByNumber(call.query.get('project') ?? '', num);
      prevStatus = existing?.status;
    }
  }

  try {
    let result = await apiCaller.run(caller.ptyId, () =>
      matched.route.handler({
        method,
        segments,
        query: call.query,
        body,
        auth: caller,
      }),
    );
    if (caller.scope === 'host' && LISTED_ACROSS_MACHINES.has(`${method} ${apiPath}`)) {
      result = [...(result as unknown[]), ...(await listAcrossMachines({ ...call, query: [...call.query] }))];
    }
    recordRunOnTask(call, caller, result);
    // One a chat starts, its chats start in that chat's mode.
    const started = startedTask(call, result);
    if (started && caller.ptyId && chatHost.isLive(caller.ptyId)) chatHost.openedBy(taskSubject(started), caller.ptyId);
    await followWhatItSetGoing(call, caller, result);
    reply(200, { data: result });

    // Notify renderer after mutating operations
    if (matched.route.mutating) {
      const project = call.query.get('project') ?? '';
      typedPush('cli-change', {
        project,
        action: `${method} /api/${apiPath}`,
        resource: segments[0] ?? '',
        ts: Date.now(),
      });

      // Theme mutations: the renderer theme manager holds module state, so
      // tell it to re-read global settings and re-apply.
      if (segments[0] === 'themes') {
        typedPush('cli:theme-changed');
      }

      // Chat is turned on and off in the renderer, as it is from Settings.
      if (segments[0] === 'chat-settings') typedPush('cli:chat-settings-changed');

      if (segments[0] === 'project-lenses' || segments[0] === 'lens-agent') typedPush('lens:list-changed', project);

      // A draft written here belongs to a pull request the renderer may have
      // open, and it happened in another process, so there is nothing for the
      // renderer to have noticed. This is the only GitHub push there is: it
      // names the one pull request that moved, and its handler does a single
      // local read. It must never grow into "something changed, refetch".
      if (segments[0] === 'pulls' && segments[2] === 'drafts') {
        typedPush('github:drafts-changed', {
          projectPath: project,
          prNumber: parseInt(segments[1], 10),
        });
      }

      // The same push, for a comment staged against a Linear issue. The id
      // comes from the result rather than the path, which carries whatever the
      // caller had — usually the identifier, which is not what drafts are keyed
      // by.
      if (segments[0] === 'linear' && segments[3] === 'drafts') {
        const issueId = (result as { issueId?: string } | null)?.issueId;
        if (issueId) typedPush('linear:drafts-changed', { projectPath: project, issueId });
      }

      // Task-start routes also need a terminal + hook in the renderer.
      // The HTTP handler only creates the worktree + DB row; the renderer
      // owns terminal/hook lifecycle, so signal it explicitly here.
      if (isTaskStartRoute(method, segments) && isSuccessfulStart(result)) {
        const startResult = result as TaskStartResult;
        const task = startResult.task;
        if (task && startResult.worktreePath && task.branch) {
          const fromChat = callerIsHomeChat(caller.ptyId);
          typedPush('cli:task-started', {
            project,
            taskNumber: task.taskNumber,
            worktreePath: startResult.worktreePath,
            branch: task.branch,
            createdAt: task.createdAt,
            // What Chat starts it steers, which takes a chat.
            ...(fromChat && { surface: 'chat' as const }),
            ...(await cliMove({ auth: caller, body }, project, 'start')),
          });
        }
      }

      // CLI set-status N done: the server wrote the status, but the renderer
      // owns the rest of the done lifecycle (terminal cleanup + done-hook
      // spawn). The task is fetched here and included in the payload so the
      // renderer doesn't need projectStore.tasks (which only holds the active
      // project's task list — would miss when the user is viewing elsewhere).
      if (
        isStatusPatchRoute(method, segments) &&
        body.status === 'done' &&
        isSuccessfulMutation(result) &&
        prevStatus !== 'done'
      ) {
        const taskNumber = parseInt(segments[1] ?? '', 10);
        if (!Number.isNaN(taskNumber)) {
          const task = await getTaskWithWorkspace(project, taskNumber);
          if (task) {
            typedPush('cli:task-completed', {
              project,
              taskNumber,
              task,
              ...(await cliMove({ auth: caller, body }, project, 'done')),
            });
          }
        }
      }

      // CLI set-status N in_progress|in_review: the server wrote the status, but
      // the in_progress/in_review hook lives in the renderer (beginTransition).
      // Push the transition with the *old* status so the renderer runs the same
      // path a kanban drop would — dialog by default, headless when the CLI
      // passed --run-hook/--skip-hook/--hook-command. Skipped when the status
      // didn't actually change (no transition, no hook).
      if (
        isStatusPatchRoute(method, segments) &&
        (body.status === 'in_progress' || body.status === 'in_review') &&
        isSuccessfulMutation(result) &&
        prevStatus &&
        prevStatus !== body.status
      ) {
        const taskNumber = parseInt(segments[1] ?? '', 10);
        if (!Number.isNaN(taskNumber)) {
          const task = await getTaskWithWorkspace(project, taskNumber);
          if (task) {
            typedPush('cli:task-transitioned', {
              project,
              taskNumber,
              origStatus: prevStatus as 'todo' | 'in_progress' | 'in_review' | 'done',
              newStatus: body.status,
              task,
              ...(await cliMove(
                { auth: caller, body },
                project,
                body.status === 'in_review' ? 'review' : prevStatus === 'todo' ? 'start' : 'continue',
              )),
            });
          }
        }
      }
    }
  } catch (err) {
    if (err instanceof HttpError) {
      reply(err.status, { error: err.message });
    } else {
      apiLog.error('handler error', {
        route: `${method} /api/${apiPath}`,
        error: err instanceof Error ? err.message : String(err),
      });
      reply(500, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
  }
}

function startedTask(call: ApiCall, result: unknown): TaskRef | null {
  const started = result as { success?: boolean; task?: { taskNumber?: number } } | null;
  if (!isTaskStartRoute(call.method, call.segments) || !started?.success) return null;
  if (typeof started.task?.taskNumber !== 'number') return null;
  return { projectPath: call.query.get('project') ?? '', taskNumber: started.task.taskNumber };
}

/** A task an automation run's agent or command creates or starts records that run. */
function recordRunOnTask(call: ApiCall, caller: SandboxCaller, result: unknown): void {
  const { method, segments } = call;
  const creating = method === 'POST' && segments[0] === 'tasks' && (segments.length === 1 || segments[1] === 'start');
  const starting = isTaskStartRoute(method, segments);
  if (!creating && !starting) return;
  const done = result as { success?: boolean; task?: { taskNumber?: number } } | null;
  if (!done?.success || typeof done.task?.taskNumber !== 'number') return;
  const run = callerOf(caller.ptyId)?.run;
  if (!run) return;
  const project = call.query.get('project') ?? '';
  if (creating) setTaskRun(project, done.task.taskNumber, 'created', run);
  if (starting) setTaskRun(project, done.task.taskNumber, 'started', run);
}

/** A task a caller starts, or a chat it opens or messages, it follows, on whichever machine that is. */
async function followWhatItSetGoing(call: ApiCall, caller: SandboxCaller, result: unknown): Promise<void> {
  const { method, segments } = call;
  const task = startedTask(call, result);
  if (task) return follow(caller.ptyId, taskSubject(task));
  if (method !== 'POST' || segments[0] !== 'chats') return;
  const opened = segments.length === 1 && (result as { sessionId?: string } | null)?.sessionId;
  const messaged = segments.length === 3 && segments[2] === 'messages' && segments[1];
  if (messaged && reportsTo(caller.ptyId, messaged)) return;
  const id = opened || messaged;
  const subject = id ? await chatSubject(id).catch(() => null) : null;
  if (subject) follow(caller.ptyId, subject);
}

/** The chat a call sent a message to: one messaged, or one opened with a prompt. */
function messagedChat(call: ApiCall, result: unknown): string | null {
  const { method, segments, body } = call;
  if (method !== 'POST' || segments[0] !== 'chats') return null;
  if (segments.length === 3 && segments[2] === 'messages') return segments[1];
  const prompted = segments.length === 1 && typeof body?.prompt === 'string' && body.prompt.trim();
  return prompted ? ((result as { sessionId?: string } | null)?.sessionId ?? null) : null;
}

/**
 * About the caller rather than what it names: what Chat follows, and what it
 * asks the user to run, stay on the machine the caller is on.
 */
const KEPT_HERE = new Set(['following', 'ask']);

/** Listings a call from here answers for every machine, as the window shows them. */
const LISTED_ACROSS_MACHINES = new Set(['GET terminals', 'GET chats', 'GET projects', 'GET automations']);
