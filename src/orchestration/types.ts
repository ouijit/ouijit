import type { ChatAgentId } from '../agents/model';
import type { AutomationState } from '../automations/types';
import type { ChecksState, PullRequestState, ReviewDecision } from '../github/types';

/** What the Overview shows a chat or terminal doing. */
export type OrchStatus = 'working' | 'needs-you' | 'idle' | 'failed';

export interface OrchSubagent {
  id: string;
  title: string;
  agentType: string | null;
  startedAt: number;
}

/** A chat, or a terminal an agent reports from. */
export interface OrchChat {
  id: string;
  kind: 'chat' | 'terminal';
  /** `home` is one of Chat's conversations, `card` a project's or a task's, `automation` a run's. */
  role: 'home' | 'card' | 'automation';
  label: string;
  /** Null for Chat's conversations. */
  projectPath: string | null;
  taskNumber: number | null;
  /** The automation a run's chat belongs to, as its subject key. */
  automation: string | null;
  agent: ChatAgentId | null;
  mode: string | null;
  sandboxed: boolean;
  status: OrchStatus;
  /** The newest top-level step's title while it works. */
  step: string | null;
  subagents: OrchSubagent[];
  /** Work it left running between turns, by description. */
  background: string[];
  /** Percent of the context window used. */
  context: number | null;
  /** When it last did anything. */
  activeAt: number | null;
}

export interface OrchTask {
  /** The task's subject key: `<projectPath>#<number>`. */
  key: string;
  projectPath: string;
  number: number;
  name: string;
  status: 'in_progress' | 'in_review';
  branch: string | null;
  mergeTarget: string | null;
  parentNumber: number | null;
  pr: number | null;
  /** Every pull request linked to it. Absent from an older Ouijit. */
  prs?: number[];
  /** A Linear identifier, or `#<n>` for a GitHub issue. */
  issue: string | null;
  /** The automation whose run started it, else the one whose run created it. Absent from an older Ouijit. */
  byAutomation?: string | null;
}

export interface OrchAutomation {
  /** Its subject key, qualified by machine for one on another machine. */
  key: string;
  id: string;
  name: string;
  projectPath: string | null;
  folder: string;
  state: AutomationState;
  next: number | null;
  last: number | null;
  needsYou: boolean;
  failing: boolean;
  triggers: string[];
  lastSummary: string | null;
  agent: ChatAgentId | null;
  /** The automation whose run called for its latest delivery that names one, and when. Absent from an older Ouijit. */
  calledBy?: { automation: string; at: number } | null;
}

export interface OrchPr {
  /** `<projectPath>#pr<number>`. */
  key: string;
  projectPath: string;
  number: number;
  title: string;
  state: PullRequestState;
  isDraft: boolean;
  head: string;
  base: string;
  additions: number;
  deletions: number;
  files: number;
  checks: ChecksState;
  review: ReviewDecision;
  url: string;
}

export interface OrchFollow {
  subject: string;
  chat: string;
}

/** One machine's share of what is going on. */
export interface OrchestrationPart {
  /** `local` for this computer, else the machine's host. */
  host: string;
  name: string;
  /** `older`: that machine runs an Ouijit with nothing to give. */
  state: 'live' | 'unreachable' | 'older';
  version: number;
  chats: OrchChat[];
  tasks: OrchTask[];
  automations: OrchAutomation[];
  prs: OrchPr[];
  follows: OrchFollow[];
  /** Why its pull requests could not be read, in words; absent when they were. */
  prTrouble?: string | null;
}

export interface OrchestrationSnapshot {
  parts: OrchestrationPart[];
}

interface Changes<T> {
  set?: T[];
  remove?: string[];
}

/** What changed in one machine's part since `version - 1`. A `reset` replaces the part outright. */
export interface OrchestrationPatch {
  host: string;
  version: number;
  reset?: OrchestrationPart;
  state?: OrchestrationPart['state'];
  chats?: Changes<OrchChat>;
  tasks?: Changes<OrchTask>;
  automations?: Changes<OrchAutomation>;
  prs?: Changes<OrchPr>;
  follows?: OrchFollow[];
  prTrouble?: string | null;
}

/**
 * A message that landed in a chat. `from` is a session id, or the subject a
 * wake was about: a task key, an automation key, or a chat's id.
 */
export interface OrchestrationMessage {
  id: string;
  from: string;
  to: string;
  at: number;
}

/** A task's worktree as its hover card shows it. */
export interface OrchTaskGit {
  branch: string;
  base: string;
  dirty: number;
  ahead: number;
  behind: number;
  lastSubject: string | null;
  lastAt: number | null;
}
