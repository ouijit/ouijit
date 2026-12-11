import type { TaskStatus } from '../../types';

export type ToolKind = 'command' | 'edit' | 'read' | 'search' | 'fetch' | 'mcp' | 'subagent' | 'other';
export type StepStatus = 'running' | 'completed' | 'failed' | 'declined' | 'interrupted';

export interface ChatStep {
  tool: ToolKind;
  title: string;
  status?: StepStatus;
  ms?: number;
  added?: number;
  removed?: number;
}

export type AskPhase = 'pending' | 'declined' | 'running' | 'in-tab' | 'ran' | 'failed' | 'stopped';

export type WakeNote =
  | { kind: 'decision'; text: string; outcome?: string; command?: string }
  | { kind: 'request'; name: string; step?: string; command?: string; text?: string; label: string }
  | { kind: 'event'; text: string };

/** Another conversation that sent a message, shown above it. */
export interface ChatSender {
  name: string;
  detail?: string;
  chat?: boolean;
}

/**
 * One thing in a transcript. A turn starts at each `user`, `wake` or
 * `approvals` node; everything after it until the next is that turn's.
 */
export type ChatFixtureNode =
  | { kind: 'user'; id: string; text: string; from?: ChatSender; delivery?: 'queued' | 'steer'; waiting?: boolean }
  /** Markdown the agent said. `stream` reveals it at the app's pace; `revealedChars` cuts it by hand. */
  | { kind: 'said'; id: string; text: string; stream?: boolean; revealedChars?: number }
  /** Steps folded to one line. `summary` replaces the counted one ("Ran 3 commands"). */
  | { kind: 'work'; id: string; steps: ChatStep[]; ms?: number; said?: number; summary?: string; open?: boolean }
  /** The line saying what a running turn is on. */
  | { kind: 'working'; id: string; phrase?: string; ms?: number; stopping?: boolean }
  | {
      kind: 'ask';
      id: string;
      command: string;
      phase?: AskPhase;
      waiting?: boolean;
      url?: string;
      shell?: boolean;
      ms?: number;
      output?: string;
      exitCode?: number;
      open?: boolean;
    }
  /** A request the agent is blocked on, as a card in the transcript. */
  | { kind: 'decision'; id: string; title: string; command?: string; detail?: string; options: string[] }
  | { kind: 'settled'; id: string; summary: string; label: string | null; command?: string; detail?: string }
  /** What woke Chat: `text` alone as a caption, or notes as lines. */
  | { kind: 'wake'; id: string; text?: string; notes?: WakeNote[] }
  | { kind: 'ended'; id: string; text: string; status: 'completed' | 'failed' | 'stopped'; ms?: number }
  | { kind: 'notice'; id: string; text: string; level?: 'info' | 'warning' | 'error' }
  | { kind: 'approvals'; id: string; summary: string; open?: boolean; lines?: { summary: string; label: string }[] };

export interface WaitingFixture {
  id: string;
  /** Who asks: a task's name, or Chat. */
  asker: string;
  command?: string;
  url?: string;
  shell?: boolean;
  message?: string;
  /** The asker runs sandboxed, so what it asks runs outside it. */
  sandboxed?: boolean;
  /** Replaces the computed "Runs on your computer…" line; null for none. */
  note?: string | null;
  /** A held hook: "Start Fix login" with Skip / Run. */
  move?: { verb: string; task: string; outsideSandbox?: boolean };
}

export type GroupState = 'unread' | 'thinking' | 'ready';

export type FollowedFixture =
  | {
      kind: 'task';
      key: string;
      name: string;
      project: string;
      status: TaskStatus;
      state: GroupState | null;
      background?: number;
      backgroundTurn?: boolean;
      usage?: { used: number; window: number };
    }
  | { kind: 'chat'; key: string; label: string; project: string; state: GroupState | null };

export interface SidebarChatFixture {
  id: string;
  title: string;
  working?: boolean;
  unread?: boolean;
  waiting?: number;
}

export interface ComposerFixture {
  /** Text in the field, as typed so far. */
  typed?: string;
  model?: string;
  /** Host, Sandbox or Custom; omitted for no chip. */
  sandbox?: string;
  mcp?: string;
  usage?: { used: number; window: number };
  busy?: boolean;
}
