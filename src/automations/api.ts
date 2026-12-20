import { randomUUID } from 'node:crypto';
import type { ChatAgentId } from '../agents/model';
import { getAutomationRepo } from '../db';
import type { AutomationDefinition, AutomationSandbox, Trigger } from './definition';
import { PayloadTooLarge, callKey, deliver } from './intake';
import { keptLog } from './keepRunning';
import { finishByReport, resumePending, transcriptOf, type Report } from './runner';
import {
  AutomationError,
  createAutomation,
  deliveriesOf,
  editAutomation,
  requireDefinition,
  rotateSecret,
  runsOf,
  setStoredState,
  viewOf,
  type AutomationInput,
} from './service';
import type { AutomationView, DeliverySource } from './types';

type Body = Record<string, unknown>;

function input(body: Body): AutomationInput {
  const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string) : undefined);
  const number = (key: string) => (body[key] === undefined ? undefined : Number(body[key]));
  return {
    ...(text('name') !== undefined && { name: text('name') }),
    ...(text('instructions') !== undefined && { instructions: text('instructions') }),
    ...(Array.isArray(body.triggers) && { triggers: body.triggers as Trigger[] }),
    ...('project' in body && { project: (body.project as string | null) || null }),
    ...('startIn' in body && { startIn: (body.startIn as string | null) || null }),
    ...(text('sandbox') && { sandbox: text('sandbox') as AutomationSandbox }),
    ...(text('agent') && { agent: text('agent') as ChatAgentId }),
    ...(number('cap') !== undefined && { cap: number('cap') }),
    ...(number('timeLimit') !== undefined && { timeLimit: number('timeLimit') }),
  };
}

/** `create`, or with `trial` a draft and its trial run, which `confirm` makes an automation. */
export async function create(body: Body) {
  const def = await createAutomation(input(body), { paused: !!body.paused, draft: !!body.trial });
  if (body.trial) deliver(def, { source: 'manual', key: `trial:${randomUUID()}`, words: 'Trial run' });
  return withNewSecret(def);
}

export async function edit(id: string, body: Body) {
  return withNewSecret(await editAutomation(id, input(body)));
}

/** A URL turned on gets its secret, shown in this answer alone. */
async function withNewSecret(def: AutomationDefinition): Promise<AutomationView & { secret?: string }> {
  const view = await viewOf(def);
  const wantsUrl = def.triggers.some((t) => t.kind === 'endpoint' && t.url);
  if (!wantsUrl || getAutomationRepo().state(def.id).secret_hash) return view;
  return { ...view, ...rotateSecret(def.id) };
}

export async function confirm(id: string, body: Body) {
  const def = requireDefinition(id);
  if (def.state !== 'draft') throw new AutomationError(400, `${id} is not a draft`);
  return viewOf(setStoredState(id, body.paused ? 'paused' : 'active'));
}

export async function pause(id: string) {
  const def = requireDefinition(id);
  if (def.state === 'draft') throw new AutomationError(400, `${id} is a draft: create it first`);
  return viewOf(setStoredState(id, 'paused'));
}

export async function resume(id: string) {
  const def = requireDefinition(id);
  if (def.state === 'draft') throw new AutomationError(400, `${id} is a draft: create it first`);
  const resumed = setStoredState(id, 'active');
  resumePending([id]);
  return viewOf(resumed);
}

/** Run now: in any state but running, and a paused one stays paused. */
export async function runNow(id: string, text?: string) {
  const def = requireDefinition(id);
  const view = await viewOf(def);
  if (view.state === 'running') throw new AutomationError(409, `${id} is running`);
  return deliver(def, { source: 'manual', words: 'Run now', ...(text && { payload: text }) });
}

export function trigger(id: string, body: Body, source: Extract<DeliverySource, 'cli' | 'url'>, header?: string) {
  const def = requireDefinition(id);
  if (def.state === 'draft') throw new AutomationError(404, `No automation ${id}`);
  const payload =
    body.payload === undefined || body.payload === null
      ? undefined
      : typeof body.payload === 'string'
        ? body.payload
        : JSON.stringify(body.payload);
  const key = callKey((typeof body.id === 'string' && body.id) || header, payload);
  try {
    return deliver(def, {
      source,
      ...(key && { key }),
      words: source === 'cli' ? 'CLI' : 'URL',
      ...(payload !== undefined && { payload }),
    });
  } catch (error) {
    if (error instanceof PayloadTooLarge) throw new AutomationError(413, error.message);
    throw error;
  }
}

export function logs(id: string, query: URLSearchParams) {
  const limit = Math.min(Number(query.get('limit') ?? 50) || 50, 1000);
  const run = query.get('run');
  if (run) return transcriptOf(id, run);
  if (query.has('deliveries')) return deliveriesOf(id, limit);
  if (query.has('kept')) return keptLog(id, limit);
  return runsOf(id, limit);
}

export function report(sessionId: string, body: Body) {
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  const reportFile = typeof body.report === 'string' ? body.report : undefined;
  let outcome: Report;
  if (body.nothing) outcome = { kind: 'nothing' };
  else if (summary)
    outcome = { kind: body.needsYou ? 'needs' : 'reported', summary, ...(reportFile && { report: reportFile }) };
  else throw new AutomationError(400, 'Report --nothing, or a --summary');
  return finishByReport(sessionId, outcome);
}
