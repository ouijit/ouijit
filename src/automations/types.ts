import type { ChatAgentId } from '../agents/model';
import type { SandboxProviderId } from '../sandbox/types';
import type { AutomationSandbox, Trigger } from './definition';

export type RunOutcome = 'running' | 'nothing' | 'reported' | 'done' | 'needs' | 'failed';
export type DeliverySource = 'schedule' | 'event' | 'cli' | 'url' | 'manual';
export type DeliveryStatus = 'accepted' | 'duplicate' | 'capped' | 'refused' | 'paused' | 'skipped';

export type AutomationState = 'active' | 'running' | 'paused' | 'degraded' | 'failed' | 'draft';

export type TriggerView = Trigger & {
  /** The trigger in words: "Every 5 minutes", "A task in ouijit moves to In review", "When it’s called". */
  words: string;
  /** A schedule: when it runs next, unless the automation is stopped. */
  next?: number;
  /** An endpoint: the line that calls it. */
  cli?: string;
  /** An endpoint taking requests at a URL. */
  address?: string;
  /** An endpoint's kept command: running since, or why not. */
  kept?: { since: number | null; restarts: number; detail?: string };
};

export interface AutomationSummary {
  id: string;
  name: string;
  project: string | null;
  /** Its folder, which names its machine: `ssh://<host>/…` for one elsewhere. */
  folder: string;
  state: AutomationState;
  /** The next scheduled run, if it has a schedule and is not stopped. */
  next: number | null;
  /** When its last run started. */
  last: number | null;
  /** A run waits on the user's answer, or one whose outcome needs the user has not been opened. */
  needsYou: boolean;
  /** The run whose agent waits on the user, as any chat's waits on an approval. */
  waitingOn: string | null;
  /** It entered Degraded or Failed and has not been looked at since. */
  failingUnseen: boolean;
}

export interface AutomationView extends AutomationSummary {
  triggers: TriggerView[];
  agent: ChatAgentId;
  sandbox: AutomationSandbox;
  /** Where its runs go, the default resolved. */
  runsIn: SandboxProviderId;
  /** Where a run starts. */
  startIn: string;
  cap: number;
  timeLimit: number;
  instructions: string;
  notes: string;
  /** Degraded or Failed: what the last failed run said. */
  reason: string | null;
  /** Failed runs in a row. */
  failures: number;
  lastOutcome: RunOutcome | null;
  lastSummary: string | null;
}

export interface RunView {
  id: string;
  automationId: string;
  sessionId: string | null;
  trial: boolean;
  startedAt: number;
  endedAt: number | null;
  outcome: RunOutcome;
  summary: string | null;
  reportPath: string | null;
  /** What woke it, in words: the first delivery's. */
  woke: string;
  /** The first delivery's source and key. */
  wokeSource: DeliverySource | null;
  wokeKey: string | null;
  /** Further deliveries folded into it. */
  more: number;
  opened: boolean;
  /** Its agent waits on the user; the time limit does not run meanwhile. */
  waiting: boolean;
}

export interface DeliveryView {
  id: number;
  at: number;
  source: DeliverySource;
  key: string;
  words: string;
  status: DeliveryStatus;
  runId: string | null;
}

export interface TriggerResult {
  status: DeliveryStatus;
  delivery: number;
}
