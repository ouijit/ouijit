import * as path from 'node:path';
import { chatHost } from '../chat/host';
import type { ChatSessionStatus } from '../agents/model';
import { getAllProjects } from '../db';
import { onPrNews, type PrNews } from '../github/prNews';
import { machineNews } from '../ouid/machines';
import { taskEvents, type TaskStatusChange } from '../taskEvents';
import type { EventFilter, EventKind, PrChange } from './definition';
import { listDefinitions } from './folder';
import { deliver } from './intake';
import { callerOf } from './caller';
import { apiCaller } from '../apiCaller';
import type { Caller } from './types';
import { COLUMN_WORDS } from './words';

export interface OuijitEvent {
  on: EventKind;
  project: string;
  /** Its own id, so a second report of the same thing is a duplicate. */
  key: string;
  words: string;
  to?: EventFilter['to'];
  hook?: string;
  change?: PrChange;
  mine?: boolean;
  details: Record<string, unknown>;
  caller?: Caller | null;
}

function matches(filter: EventFilter, event: OuijitEvent): boolean {
  if (filter.on !== event.on) return false;
  if (filter.project && filter.project !== event.project) return false;
  if (filter.to && filter.to !== event.to) return false;
  if (filter.hook && filter.hook !== event.hook) return false;
  if (filter.change && filter.change !== event.change) return false;
  if (filter.mine && !event.mine) return false;
  return true;
}

export function raise(event: OuijitEvent): void {
  for (const def of listDefinitions()) {
    if (def.state !== 'active') continue;
    if (!def.triggers.some((t) => t.kind === 'event' && matches(t, event))) continue;
    deliver(def, {
      source: 'event',
      key: event.key,
      words: event.words,
      payload: JSON.stringify({ event: event.on, project: event.project, ...event.details }),
      caller: event.caller,
    });
  }
}

async function projectName(projectPath: string): Promise<string> {
  return (await getAllProjects()).find((p) => p.path === projectPath)?.name ?? path.basename(projectPath);
}

function taskMoved(change: TaskStatusChange): void {
  // Emitted while the write's own call is answered, so a move made through the API names who made it.
  const caller = callerOf(apiCaller.getStore());
  void projectName(change.projectPath).then((name) =>
    raise({
      on: 'task-moved',
      project: change.projectPath,
      key: `${name}/T-${change.taskNumber}:${change.to}:${Date.now()}`,
      words: `T-${change.taskNumber} moved to ${COLUMN_WORDS[change.to]}`,
      to: change.to,
      details: { task: change.taskNumber, from: change.from, to: change.to },
      caller,
    }),
  );
}

/** A hook that failed on a card, as the window running it says. */
export function hookFailed(failure: {
  projectPath: string;
  taskNumber: number | null;
  hook: string;
  label: string;
  exitCode?: number;
}): void {
  void projectName(failure.projectPath).then((name) => {
    const on = failure.taskNumber !== null ? `T-${failure.taskNumber}` : failure.label;
    const hook = failure.hook[0].toUpperCase() + failure.hook.slice(1);
    raise({
      on: 'hook-failed',
      project: failure.projectPath,
      key: `${name}/${on}:${failure.hook}:${Date.now()}`,
      words: `${hook} hook failed on ${on}`,
      hook: failure.hook,
      details: {
        task: failure.taskNumber,
        hook: failure.hook,
        card: failure.label,
        exitCode: failure.exitCode ?? null,
      },
    });
  });
}

const busy = (status: ChatSessionStatus | undefined) => status === 'running' || status === 'awaiting';

function watchChats(): void {
  const last = new Map<string, ChatSessionStatus>();
  chatHost.subscribe((sessionId, { seq, event }) => {
    const info = chatHost.snapshot(sessionId)?.info;
    // Chat's conversations have no project, and a run waking runs would feed itself.
    if (!info || info.role !== 'card') return;
    const who = info.taskId !== null ? `T-${info.taskId}` : info.label || 'A chat';
    if (event.type === 'session' && event.patch.status) {
      const before = last.get(sessionId);
      last.set(sessionId, event.patch.status);
      if (!busy(before) || event.patch.status !== 'idle') return;
      void projectName(info.projectPath).then((name) =>
        raise({
          on: 'turn-ended',
          project: info.projectPath,
          key: `${name}/${sessionId}:turn:${seq}`,
          words: `${who} finished a turn`,
          details: { task: info.taskId, chat: sessionId },
          caller: callerOf(sessionId),
        }),
      );
    } else if (event.type === 'node' && event.node.kind === 'request' && event.node.status === 'pending') {
      const request = event.node;
      void projectName(info.projectPath).then((name) =>
        raise({
          on: 'asked',
          project: info.projectPath,
          key: `${name}/${sessionId}:ask:${request.id}`,
          words: `${who} asked: ${request.title}`,
          details: { task: info.taskId, chat: sessionId, request: request.id, title: request.title },
          caller: callerOf(sessionId),
        }),
      );
    }
  });
}

/** The projects some active automation hears pull request changes in; any project's means every one. */
async function watchedProjects(): Promise<string[]> {
  const filters = listDefinitions()
    .filter((def) => def.state === 'active')
    .flatMap((def) => def.triggers.filter((t) => t.kind === 'event' && t.on === 'pr-changed'));
  if (!filters.length) return [];
  const local = (await getAllProjects()).map((p) => p.path);
  if (filters.some((t) => t.kind === 'event' && !t.project)) return local;
  return [...new Set(filters.flatMap((t) => (t.kind === 'event' && t.project ? [t.project] : [])))].filter((p) =>
    local.includes(p),
  );
}

function prChanged({ projectPath, change, pr, words, id }: PrNews): void {
  void projectName(projectPath).then((name) =>
    raise({
      on: 'pr-changed',
      project: projectPath,
      key: `${name}${id}`,
      words,
      change,
      mine: pr.isMine,
      details: { pullRequest: pr.number, title: pr.title, author: pr.author, url: pr.url, change },
    }),
  );
}

let stopPrNews: (() => void) | null = null;

let installed = false;

/** Starts raising Ouijit events for automations; once, in ouid. */
export function installAutomationEvents(): void {
  if (installed) return;
  installed = true;
  taskEvents.on('status', taskMoved);
  machineNews.on('status', taskMoved);
  watchChats();
  stopPrNews = onPrNews(watchedProjects, prChanged);
}

export function stopAutomationEvents(): void {
  stopPrNews?.();
  stopPrNews = null;
}
