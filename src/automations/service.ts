import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { CHAT_AGENT_IDS, type ChatAgentId } from '../agents/model';
import { getAllProjects, getAutomationRepo, getChatRepo, getGlobalSetting } from '../db';
import type { AutomationRunRow } from '../db/repos/automationRepo';
import { trashItem } from '../platform';
import {
  defaultSandboxSettingKey,
  isActiveSandbox,
  isSandboxProviderId,
  type SandboxProviderId,
  type SandboxSpec,
} from '../sandbox/types';
import { homeChatDir } from '../chat/homeChatDir';
import {
  CHAT_SETTING_KEYS,
  HOME_CHAT_SETTING_KEYS,
  parseChatSettings,
  parseTaskOpening,
  taskChatAgent,
  taskOpeningKey,
} from '../chat/preferences';
import {
  DEFAULT_CAP,
  DEFAULT_TIME_LIMIT,
  EVENT_KINDS,
  PR_CHANGES,
  isValidId,
  type AutomationDefinition,
  type AutomationSandbox,
  type Trigger,
  type UrlListen,
} from './definition';
import {
  automationDir,
  freeId,
  listDefinitions,
  readDefinition,
  readNotes,
  writeDefinition,
  writeNotes,
} from './folder';
import { nextRun, parseCron } from './schedule';
import { triggerWords } from './words';
import type { AutomationState, AutomationSummary, AutomationView, DeliveryView, RunView, TriggerView } from './types';

export class AutomationError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AutomationInput {
  name?: string;
  instructions?: string;
  triggers?: Trigger[];
  project?: string | null;
  startIn?: string | null;
  sandbox?: AutomationSandbox;
  agent?: ChatAgentId;
  cap?: number;
  timeLimit?: number;
}

const COLUMNS = ['todo', 'in_progress', 'in_review', 'done'];
const HOOKS = ['start', 'continue', 'review', 'done'];

function checkTriggers(triggers: Trigger[]): void {
  if (triggers.filter((t) => t.kind === 'endpoint').length > 1) {
    throw new AutomationError(400, 'An automation has at most one endpoint');
  }
  for (const trigger of triggers) {
    if (trigger.kind === 'schedule') {
      if ('every' in trigger) {
        if (!Number.isInteger(trigger.every) || trigger.every < 1) throw new AutomationError(400, 'Not an interval');
      } else if ('at' in trigger) {
        if (!/^\d{1,2}:\d{2}$/.test(trigger.at)) throw new AutomationError(400, `Not a time: ${trigger.at}`);
      } else if ('cron' in trigger) {
        try {
          parseCron(trigger.cron);
        } catch (error) {
          throw new AutomationError(400, (error as Error).message);
        }
      } else {
        throw new AutomationError(400, 'A schedule needs every, at or cron');
      }
    } else if (trigger.kind === 'event') {
      if (!EVENT_KINDS.includes(trigger.on)) throw new AutomationError(400, `Not an event: ${String(trigger.on)}`);
      if (trigger.to && !COLUMNS.includes(trigger.to)) throw new AutomationError(400, `Not a column: ${trigger.to}`);
      if (trigger.hook && !HOOKS.includes(trigger.hook)) throw new AutomationError(400, `Not a hook: ${trigger.hook}`);
      if (trigger.change && !PR_CHANGES.includes(trigger.change)) {
        throw new AutomationError(400, `Not a change: ${trigger.change}`);
      }
    } else if (trigger.kind !== 'endpoint') {
      throw new AutomationError(400, `Not a trigger: ${String((trigger as { kind?: unknown }).kind)}`);
    }
  }
}

async function checkProject(project: string | null | undefined): Promise<void> {
  if (!project) return;
  if (!(await getAllProjects()).some((p) => p.path === project)) {
    throw new AutomationError(400, `Not a project on this machine: ${project}`);
  }
}

/** The agent a new one runs: its project's task agent, or for one standing alone Chat's. */
async function defaultAgent(project: string | null): Promise<ChatAgentId> {
  if (project) {
    const stored = new Map<string, string | undefined>();
    await Promise.all(
      Object.values(CHAT_SETTING_KEYS).map(async (key) => stored.set(key, await getGlobalSetting(key))),
    );
    const settings = parseChatSettings((key) => stored.get(key));
    return taskChatAgent(parseTaskOpening(await getGlobalSetting(taskOpeningKey(project))), settings);
  }
  const agent = await getGlobalSetting(HOME_CHAT_SETTING_KEYS.agent);
  return CHAT_AGENT_IDS.includes(agent as ChatAgentId) ? (agent as ChatAgentId) : 'claude';
}

/** Where its runs go: its own choice, else its project's default, else Chat's. */
export async function runsIn(def: Pick<AutomationDefinition, 'sandbox' | 'project'>): Promise<SandboxProviderId> {
  if (def.sandbox !== 'default') return def.sandbox;
  const stored = await getGlobalSetting(
    def.project ? defaultSandboxSettingKey(def.project) : HOME_CHAT_SETTING_KEYS.sandbox,
  );
  return isSandboxProviderId(stored) ? stored : 'none';
}

/** The sandbox its runs and kept command go in, under its project's settings, or Chat's for one standing alone. */
export async function sandboxSpec(def: Pick<AutomationDefinition, 'sandbox' | 'project'>): Promise<SandboxSpec | null> {
  const provider = await runsIn(def);
  return isActiveSandbox(provider) ? { provider, settings: def.project ?? homeChatDir() } : null;
}

export function startIn(def: Pick<AutomationDefinition, 'id' | 'project' | 'startIn'>): string {
  return def.project ?? def.startIn ?? automationDir(def.id);
}

export function requireDefinition(id: string): AutomationDefinition {
  const def = isValidId(id) ? readDefinition(id) : null;
  if (!def) throw new AutomationError(404, `No automation ${id}`);
  return def;
}

export async function createAutomation(
  input: AutomationInput,
  { paused = false, draft = false }: { paused?: boolean; draft?: boolean } = {},
): Promise<AutomationDefinition> {
  const name = input.name?.trim();
  if (!name) throw new AutomationError(400, 'An automation needs a name');
  const instructions = input.instructions?.trim();
  if (!instructions) throw new AutomationError(400, 'An automation needs instructions');
  const triggers = input.triggers ?? [];
  checkTriggers(triggers);
  await checkProject(input.project);
  const project = input.project ?? null;
  if (input.agent && !CHAT_AGENT_IDS.includes(input.agent))
    throw new AutomationError(400, `Not an agent: ${input.agent}`);
  const def: AutomationDefinition = {
    id: freeId(name),
    name,
    project,
    ...(!project && input.startIn && { startIn: input.startIn }),
    triggers,
    agent: input.agent ?? (await defaultAgent(project)),
    sandbox: checkSandbox(input.sandbox),
    state: draft ? 'draft' : paused ? 'paused' : 'active',
    cap: positive(input.cap, DEFAULT_CAP),
    timeLimit: positive(input.timeLimit, DEFAULT_TIME_LIMIT),
    instructions,
  };
  writeDefinition(def);
  announce();
  return def;
}

function checkSandbox(sandbox: AutomationSandbox | undefined): AutomationSandbox {
  if (sandbox === undefined || sandbox === 'default') return 'default';
  if (!isSandboxProviderId(sandbox)) throw new AutomationError(400, `Not a sandbox: ${String(sandbox)}`);
  return sandbox;
}

function positive(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) throw new AutomationError(400, `Not a positive whole number: ${value}`);
  return value;
}

export async function editAutomation(id: string, input: AutomationInput): Promise<AutomationDefinition> {
  const def = requireDefinition(id);
  if (input.triggers) checkTriggers(input.triggers);
  if (input.project !== undefined) await checkProject(input.project);
  if (input.agent && !CHAT_AGENT_IDS.includes(input.agent))
    throw new AutomationError(400, `Not an agent: ${input.agent}`);
  if (input.name !== undefined && !input.name.trim()) throw new AutomationError(400, 'An automation needs a name');
  if (input.instructions !== undefined && !input.instructions.trim()) {
    throw new AutomationError(400, 'An automation needs instructions');
  }
  const project = input.project === undefined ? def.project : input.project;
  const startFolder = project ? undefined : input.startIn === undefined ? def.startIn : (input.startIn ?? undefined);
  const next: AutomationDefinition = {
    ...def,
    ...(input.name !== undefined && { name: input.name.trim() }),
    ...(input.instructions !== undefined && { instructions: input.instructions.trim() }),
    ...(input.triggers && { triggers: input.triggers }),
    ...(input.agent && { agent: input.agent }),
    ...(input.sandbox !== undefined && { sandbox: checkSandbox(input.sandbox) }),
    ...(input.cap !== undefined && { cap: positive(input.cap, def.cap) }),
    ...(input.timeLimit !== undefined && { timeLimit: positive(input.timeLimit, def.timeLimit) }),
    project,
    startIn: startFolder,
  };
  if (!next.startIn) delete next.startIn;
  writeDefinition(next);
  announce();
  return next;
}

/** Pause, resume, or a draft created: what the user decides, written to its file. */
export function setStoredState(id: string, state: AutomationDefinition['state']): AutomationDefinition {
  const def = requireDefinition(id);
  const next = { ...def, state };
  writeDefinition(next);
  if (state === 'active') {
    getAutomationRepo().setState(id, {
      failures: 0,
      failing_since: null,
      failing_seen: null,
      reason: null,
      scheduled_through: Date.now(),
    });
  }
  announce();
  return next;
}

export async function deleteAutomation(id: string): Promise<{ deleted: string }> {
  requireDefinition(id);
  const repo = getAutomationRepo();
  const chats = getChatRepo();
  for (const run of repo.runs(id, Number.MAX_SAFE_INTEGER, true)) if (run.session_id) chats.delete(run.session_id);
  repo.delete(id);
  await trashItem(automationDir(id)).catch(() => fs.rmSync(automationDir(id), { recursive: true, force: true }));
  announce();
  return { deleted: id };
}

export function setNotes(id: string, notes: string): { notes: string } {
  requireDefinition(id);
  writeNotes(id, notes);
  announce();
  return { notes };
}

/** The notes as they were before a run, put back. */
export function restoreNotes(id: string, runId: string): { notes: string } {
  const run = getAutomationRepo().run(runId);
  if (!run || run.automation_id !== id) throw new AutomationError(404, `No run ${runId}`);
  return setNotes(id, run.notes_before ?? '');
}

// ── Reading ─────────────────────────────────────────────────────────

/** What the parts that run automations know, given to this module once they start. */
interface Live {
  running: (id: string) => boolean;
  waiting: (id: string) => string | null;
  restarting: (id: string) => boolean;
  kept: (id: string) => TriggerView['kept'];
  address: (id: string, listen: UrlListen) => string;
}

export const ENDPOINT_PORT = 7591;

const live: Live = {
  running: () => false,
  waiting: () => null,
  restarting: () => false,
  kept: () => ({ since: null, restarts: 0 }),
  address: (id) => `http://127.0.0.1:${ENDPOINT_PORT}/automations/${id}`,
};

export function provideLive(parts: Partial<Live>): void {
  Object.assign(live, parts);
}

function stateOf(def: AutomationDefinition, failures: number): AutomationState {
  if (def.state === 'draft') return 'draft';
  if (live.running(def.id)) return 'running';
  if (def.state === 'failed' || def.state === 'paused') return def.state;
  return failures > 0 || live.restarting(def.id) ? 'degraded' : 'active';
}

function nextScheduled(def: AutomationDefinition, state: AutomationState, now: number): number | null {
  if (state !== 'active' && state !== 'degraded') return null;
  const times = def.triggers.flatMap((t) => (t.kind === 'schedule' ? [nextRun(t, new Date(now)).getTime()] : []));
  return times.length ? Math.min(...times) : null;
}

export function summarize(def: AutomationDefinition, now = Date.now()): AutomationSummary {
  const repo = getAutomationRepo();
  const row = repo.state(def.id);
  const state = stateOf(def, row.failures);
  const last = repo.runs(def.id, 1)[0];
  const waitingOn = live.waiting(def.id);
  return {
    id: def.id,
    name: def.name,
    project: def.project,
    folder: automationDir(def.id),
    state,
    next: nextScheduled(def, state, now),
    last: last?.started_at ?? null,
    needsYou: waitingOn !== null || repo.unopenedNeeds(def.id),
    waitingOn,
    failingUnseen:
      (state === 'degraded' || state === 'failed') &&
      row.failing_since !== null &&
      (row.failing_seen === null || row.failing_seen < row.failing_since),
  };
}

export async function viewOf(def: AutomationDefinition, now = Date.now()): Promise<AutomationView> {
  const summary = summarize(def, now);
  const repo = getAutomationRepo();
  const row = repo.state(def.id);
  const last = repo.runs(def.id, 1)[0];
  const names = new Map((await getAllProjects()).map((p) => [p.path, p.name]));
  const projectName = (p: string) => names.get(p) ?? path.basename(p);
  const stopped = summary.next === null;
  const triggers = def.triggers.map((t): TriggerView => {
    const view: TriggerView = { ...t, words: triggerWords(t, projectName) };
    if (t.kind === 'schedule' && !stopped) view.next = nextRun(t, new Date(now)).getTime();
    if (t.kind === 'endpoint') {
      view.cli = `ouijit automation trigger ${def.id} --payload - --id <key>`;
      if (t.url) view.address = live.address(def.id, t.url);
      if (t.keepRunning) view.kept = live.kept(def.id);
    }
    return view;
  });
  return {
    ...summary,
    triggers,
    agent: def.agent,
    sandbox: def.sandbox,
    runsIn: await runsIn(def),
    startIn: startIn(def),
    cap: def.cap,
    timeLimit: def.timeLimit,
    instructions: def.instructions,
    notes: readNotes(def.id),
    reason: summary.state === 'degraded' || summary.state === 'failed' ? (row.reason ?? last?.summary ?? null) : null,
    failures: row.failures,
    lastOutcome: last?.outcome ?? null,
    lastSummary: last?.summary ?? null,
  };
}

export function listAutomations(filter: { project?: string; standalone?: boolean } = {}): AutomationSummary[] {
  return listDefinitions()
    .filter((def) => def.state !== 'draft')
    .filter((def) => (filter.project ? def.project === filter.project : filter.standalone ? !def.project : true))
    .map((def) => summarize(def))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function runView(run: AutomationRunRow): RunView {
  const deliveries = getAutomationRepo().deliveriesOf(run.id);
  const first = deliveries[0];
  return {
    id: run.id,
    automationId: run.automation_id,
    sessionId: run.session_id,
    trial: !!run.trial,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    outcome: run.outcome,
    summary: run.summary,
    reportPath: run.report_path,
    woke: first?.words ?? 'Run now',
    wokeSource: first?.source ?? null,
    wokeKey: first && !first.key.startsWith(`${first.source}:`) ? first.key : null,
    more: Math.max(0, deliveries.length - 1),
    opened: run.opened_at !== null,
    waiting: live.waiting(run.automation_id) === run.id,
  };
}

export function runsOf(id: string, limit = 50): RunView[] {
  // A draft's only runs are its trials, which are what its card shows.
  const draft = requireDefinition(id).state === 'draft';
  return getAutomationRepo().runs(id, limit, draft).map(runView);
}

export function deliveriesOf(id: string, limit = 50): DeliveryView[] {
  requireDefinition(id);
  return getAutomationRepo()
    .deliveries(id, limit)
    .map((d) => ({
      id: d.id,
      at: d.at,
      source: d.source,
      key: d.key,
      words: d.words,
      status: d.status,
      runId: d.run_id,
    }));
}

/** A run's row opened: it no longer needs the user. */
export function openRun(id: string, runId: string): RunView {
  const repo = getAutomationRepo();
  const run = repo.run(runId);
  if (!run || run.automation_id !== id) throw new AutomationError(404, `No run ${runId}`);
  if (run.opened_at === null) {
    repo.updateRun(runId, { opened_at: Date.now() });
    announce();
  }
  return runView(repo.run(runId)!);
}

/** The page seen: a failing automation leaves Inbox until its state next changes. */
export function seeAutomation(id: string): AutomationSummary {
  const def = requireDefinition(id);
  const repo = getAutomationRepo();
  if (repo.state(id).failing_since !== null) {
    repo.setState(id, { failing_seen: Date.now() });
    announce();
  }
  return summarize(def);
}

// ── The endpoint's secret ───────────────────────────────────────────

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

/** A new secret for the URL, shown this once; only its hash is kept. */
export function rotateSecret(id: string): { secret: string } {
  requireDefinition(id);
  const secret = `ouat_${randomBytes(24).toString('base64url')}`;
  getAutomationRepo().setState(id, { secret_hash: hashSecret(secret) });
  return { secret };
}

// ── Telling the window ──────────────────────────────────────────────

const listeners = new Set<() => void>();

export function onAutomationsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function announce(): void {
  for (const fn of listeners) fn();
}
