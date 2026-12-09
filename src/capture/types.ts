import type { TerminalDisplayState } from '../stores/terminalStore';
import type { LensGroup } from '../lens/lens';
import type { SandboxProviderId } from '../sandbox/types';
import type { GithubAvailability, GithubIssueList, InboxResult } from '../github/types';
import type { LinearAvailability, LinearIssueGroups } from '../linear/types';
import type { ChatNode, ChatSessionInfo } from '../chat/model';

/** A chat card with its conversation handed over ready-made, since a capture cannot run an agent. */
export interface CaptureChatSeed {
  ptyId: string;
  taskId: number;
  label: string;
  worktreeBranch?: string;
  worktreePath?: string;
  info: ChatSessionInfo;
  nodes: ChatNode[];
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
  | 'chat';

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
  /** How much of the split the panel takes, not the terminal. Default 0.5. */
  panelSplitRatio?: number;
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
  /** The chat card the chat scene shows — only consumed by the chat scene */
  chatSeed?: CaptureChatSeed;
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
  /** Theme rendered for this shot (via previewTheme, never persisted) */
  theme?: string;
}

export interface CaptureShotRequest {
  requestId: number;
  outPath: string;
  mode: 'native' | 'content';
}

export type CaptureShot = { ok: true; bytes: number; mode: 'native' | 'content' } | { ok: false; error: string };
