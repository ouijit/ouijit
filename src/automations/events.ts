import * as path from 'node:path';
import { chatHost } from '../chat/host';
import type { ChatSessionStatus } from '../agents/model';
import { getAllProjects } from '../db';
import { getInbox } from '../github/service';
import type { PullRequestSummary } from '../github/types';
import { getLogger } from '../logger';
import { machineNews } from '../ouid/machines';
import { taskEvents, type TaskStatusChange } from '../taskEvents';
import type { EventFilter, EventKind, PrChange } from './definition';
import { listDefinitions } from './folder';
import { deliver } from './intake';
import { COLUMN_WORDS } from './words';

const log = getLogger().scope('automations');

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
    });
  }
}

async function projectName(projectPath: string): Promise<string> {
  return (await getAllProjects()).find((p) => p.path === projectPath)?.name ?? path.basename(projectPath);
}

function taskMoved(change: TaskStatusChange): void {
  void projectName(change.projectPath).then((name) =>
    raise({
      on: 'task-moved',
      project: change.projectPath,
      key: `${name}/T-${change.taskNumber}:${change.to}:${Date.now()}`,
      words: `T-${change.taskNumber} moved to ${COLUMN_WORDS[change.to]}`,
      to: change.to,
      details: { task: change.taskNumber, from: change.from, to: change.to },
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
        }),
      );
    }
  });
}

// ── Pull requests ───────────────────────────────────────────────────

const PR_POLL_MS = 60_000;

interface Seen {
  reviewRequested: boolean;
  reviewDecision: PullRequestSummary['reviewDecision'];
  commentCount: number;
  checksState: PullRequestSummary['checksState'];
  state: PullRequestSummary['state'];
}

const seen = new Map<string, Map<number, Seen>>();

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

export function prChanges(before: Seen, now: Seen): PrChange[] {
  const changes: PrChange[] = [];
  if (now.reviewRequested && !before.reviewRequested) changes.push('review-requested');
  if (now.reviewDecision !== before.reviewDecision && now.reviewDecision && now.reviewDecision !== 'REVIEW_REQUIRED') {
    changes.push('reviewed');
  }
  if (now.commentCount > before.commentCount) changes.push('commented');
  if (before.checksState === 'pending' && (now.checksState === 'success' || now.checksState === 'failure')) {
    changes.push('checks');
  }
  if (now.state === 'merged' && before.state !== 'merged') changes.push('merged');
  return changes;
}

const CHANGE_WORDS: Record<PrChange, (pr: PullRequestSummary) => string> = {
  'review-requested': (pr) => `#${pr.number} asked for your review`,
  reviewed: (pr) =>
    `#${pr.number} was reviewed: ${pr.reviewDecision === 'APPROVED' ? 'approved' : 'changes requested'}`,
  commented: (pr) => `#${pr.number} got a comment`,
  checks: (pr) => `#${pr.number} finished its checks: ${pr.checksState}`,
  merged: (pr) => `#${pr.number} was merged`,
};

async function pollProject(projectPath: string): Promise<void> {
  const inbox = await getInbox(projectPath, undefined, { states: ['OPEN', 'MERGED'], limit: 50 });
  const prs = [...inbox.needsReview, ...inbox.mine, ...inbox.others];
  const before = seen.get(projectPath);
  const next = new Map<number, Seen>();
  const name = await projectName(projectPath);
  for (const pr of prs) {
    const now: Seen = {
      reviewRequested: pr.reviewRequested,
      reviewDecision: pr.reviewDecision,
      commentCount: pr.commentCount,
      checksState: pr.checksState,
      state: pr.state,
    };
    next.set(pr.number, now);
    const was = before?.get(pr.number);
    // The first poll learns where things stand; only what changes after it is news.
    if (!before) continue;
    const changes = was ? prChanges(was, now) : now.reviewRequested ? (['review-requested'] as PrChange[]) : [];
    for (const change of changes) {
      raise({
        on: 'pr-changed',
        project: projectPath,
        key: `${name}#${pr.number}:${change}:${pr.updatedAt}`,
        words: CHANGE_WORDS[change](pr),
        change,
        mine: pr.isMine,
        details: { pullRequest: pr.number, title: pr.title, author: pr.author, url: pr.url, change },
      });
    }
  }
  seen.set(projectPath, next);
}

let pollTimer: NodeJS.Timeout | null = null;

async function pollPullRequests(): Promise<void> {
  const projects = await watchedProjects();
  for (const watched of [...seen.keys()]) if (!projects.includes(watched)) seen.delete(watched);
  for (const projectPath of projects) {
    await pollProject(projectPath).catch((error: unknown) =>
      log.info('pull requests not read', { projectPath, error: String(error) }),
    );
  }
}

let installed = false;

/** Starts raising Ouijit events for automations; once, in ouid. */
export function installAutomationEvents(): void {
  if (installed) return;
  installed = true;
  taskEvents.on('status', taskMoved);
  machineNews.on('status', taskMoved);
  watchChats();
  const tick = () => {
    void pollPullRequests().finally(() => {
      pollTimer = setTimeout(tick, PR_POLL_MS);
      pollTimer.unref?.();
    });
  };
  tick();
}

export function stopAutomationEvents(): void {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
}
