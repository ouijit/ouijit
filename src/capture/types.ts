import type { TerminalDisplayState } from '../stores/terminalStore';
import type { LensGroup } from '../lens/lens';
import type { SandboxProviderId } from '../sandbox/types';
import type { GithubAvailability, GithubIssueList, InboxResult } from '../github/types';
import type { LinearAvailability, LinearIssueGroups } from '../linear/types';
import type { ChatNode, ChatSessionInfo } from '../chat/model';
import type { FollowedRef } from '../chat/preferences';
import type { OrchestrationSnapshot } from '../orchestration/types';

/** A chat card with its conversation handed over ready-made, since a capture cannot run an agent. */
export interface CaptureChatSeed {
  ptyId: string;
  /** Null for a project's own chat. */
  taskId: number | null;
  /** The scene's project, unless it says another. */
  projectPath?: string;
  label: string;
  worktreeBranch?: string;
  worktreePath?: string;
  info: ChatSessionInfo;
  nodes: ChatNode[];
  /** Finished while the user was elsewhere. */
  unread?: boolean;
}

/** One of Chat's conversations, with the others listed beside it and the tasks it follows. */
export interface CaptureHomeChatSeed {
  info: ChatSessionInfo;
  nodes: ChatNode[];
  others: { id: string; title: string }[];
  following: number[];
  /** A markdown file the conversation wrote into its folder, open beside it. `path` is set by the main process. */
  plan?: { filename: string; markdown: string; path?: string };
}

/** What the Overview panel beside Chat draws, and what each chat follows. */
export interface CaptureOverviewSeed {
  snapshot: OrchestrationSnapshot;
  following: Record<string, FollowedRef[]>;
}

/** An `ouijit ask run` a card's agent is waiting on the user to answer. */
export interface CaptureAskSeed {
  from: string;
  askId: string;
  command: string;
  cwd: string;
}

export type CaptureScene =
  | 'kanban'
  | 'settings'
  | 'terminal-stack'
  | 'canvas'
  | 'palette'
  | 'diff'
  | 'lens'
  | 'markdown'
  | 'preview'
  | 'issues'
  | 'chat'
  | 'home-chat'
  | 'overview'
  | 'automation'
  | 'task-ask';

export interface CaptureTerminalSeed {
  ptyId: string;
  taskId: number;
  label: string;
  status?: TerminalDisplayState['status'];
  worktreeBranch?: string;
  worktreePath?: string;
  sandboxProvider?: SandboxProviderId;
  /** Optional canned ANSI content to write into the xterm on seed */
  content?: string;
  /** Canvas layout position — only consumed by the canvas scene */
  canvasPosition?: { x: number; y: number };
  /** Open the plan panel alongside the terminal when true */
  planPath?: string;
  planPanelOpen?: boolean;
}

export interface CaptureNavigatePayload {
  scene: CaptureScene;
  projectPath?: string;
  /** Terminal display rows to seed into the store before render */
  terminalSeeds?: CaptureTerminalSeed[];
  /** Which task id (if any) should own the focused terminal stack */
  focusedTaskId?: number;
  /** Canvas scene viewport (pan + zoom) */
  canvasViewport?: { x: number; y: number; zoom: number };
  /** Chat cards, the first of which the chat and task-ask scenes show */
  chatSeeds?: CaptureChatSeed[];
  /** Chat's conversation the home-chat scene shows */
  homeChat?: CaptureHomeChatSeed;
  /** The panel the overview scene opens beside Chat */
  overview?: CaptureOverviewSeed;
  /** Name of the automation whose page the automation scene shows */
  automation?: string;
  /** False hides the sidebar for this scene. */
  sidebar?: boolean;
  sidebarWidth?: number;
  ask?: CaptureAskSeed;
  /** Terminal whose diff takeover opens — only consumed by the diff scene */
  diffPtyId?: string;
  /** Note composer opened on the diff line containing `lineText` — only consumed by the diff scene */
  diffNote?: { path: string; lineText: string; body: string };
  /**
   * A lens saved over the worktree's change before the pane opens — only
   * consumed by the lens scene. The screenshots cannot spawn the agent that
   * would normally write one, so the grouping is handed over ready-made.
   */
  diffLens?: {
    name: string;
    instruction: string;
    worktreePath: string;
    /** What the pane compares against, or the key will not be the one it reads. */
    base: string | null;
    branch: string | null;
    groups: LensGroup[];
  };
  /**
   * The Issues list, handed over ready-made — only consumed by the issues
   * scene. The capturing machine has no `gh` and no Linear key, so the scene
   * seeds both stores and freezes them rather than fetching.
   */
  issues?: {
    availability: GithubAvailability;
    inbox: InboxResult;
    githubIssues: GithubIssueList;
    linear: LinearAvailability;
    linearGroups: LinearIssueGroups;
  };
  /** URL and terminal for the browser panel — only consumed by the preview scene */
  previewUrl?: string;
  previewPtyId?: string;
  /** How much of the split the panel takes, not the terminal. Default 0.5. */
  panelSplit?: number;
  /** Theme rendered for this shot (via previewTheme, never persisted) */
  theme?: string;
}

export interface CaptureShotRequest {
  requestId: number;
  outPath: string;
  mode: 'native' | 'content';
}

export type CaptureShot =
  | { ok: true; bytes: number; mode: 'native' | 'content'; active?: boolean }
  | { ok: false; error: string };
