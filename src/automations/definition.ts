import type { ChatAgentId } from '../agents/model';
import type { TaskStatus } from '../db/repos/taskRepo';
import type { SandboxProviderId } from '../sandbox/types';
import type { PrChange } from '../github/prChanges';

export type Schedule = { every: number } | { at: string; days: Days } | { cron: string };

/** `daily`, `weekdays`, or the days of the week by number, Sunday 0. */
export type Days = 'daily' | 'weekdays' | number[];

export const EVENT_KINDS = ['task-moved', 'turn-ended', 'asked', 'hook-failed', 'pr-changed'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export { PR_CHANGES, type PrChange } from '../github/prChanges';

export interface EventFilter {
  on: EventKind;
  /** A project's path; absent for any project. */
  project?: string;
  /** task-moved: the column it moved to. */
  to?: TaskStatus;
  /** hook-failed: which hook. */
  hook?: string;
  /** pr-changed: what changed. */
  change?: PrChange;
  /** pr-changed: only the user's own pull requests. */
  mine?: boolean;
}

export type UrlListen = 'machine' | 'tailnet';

export interface Endpoint {
  /** Takes requests at a URL on ouid, reachable from here or the tailnet; without it only the CLI reaches it. */
  url?: UrlListen;
  /** A command ouid keeps running, which calls the endpoint itself. */
  keepRunning?: string;
}

export type Trigger =
  | ({ kind: 'schedule' } & Schedule)
  | ({ kind: 'event' } & EventFilter)
  | ({ kind: 'endpoint' } & Endpoint);

/** `paused` is the user's; `failed` is paused by Ouijit; `draft` is not yet created, only tried. */
export type StoredState = 'active' | 'paused' | 'failed' | 'draft';

export type AutomationSandbox = 'default' | SandboxProviderId;

export interface AutomationDefinition {
  /** Its folder's name and its name on the CLI; unique on its machine. */
  id: string;
  name: string;
  /** A project's path, or null for one that stands on its own. */
  project: string | null;
  /** Standalone only: where a run starts; absent for its own folder. */
  startIn?: string;
  triggers: Trigger[];
  agent: ChatAgentId;
  sandbox: AutomationSandbox;
  state: StoredState;
  /** Deliveries accepted an hour. */
  cap: number;
  /** Minutes a run may take before it is stopped and counts as failed. */
  timeLimit: number;
  /** Run first, with `sh -c`: alone it is the whole run; with instructions the agent wakes only on its output. */
  command?: string;
  /** Empty for a command alone. */
  instructions: string;
}

export const DEFAULT_CAP = 30;
export const DEFAULT_TIME_LIMIT = 15;

export function slugify(name: string): string {
  return (
    name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '') || 'automation'
  );
}

export function isValidId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,59}$/.test(id);
}
