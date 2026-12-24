/**
 * OuijitTerminal (React) — one card: its identity, panels, tags and status,
 * and the session behind its body. The body is a PTY in an xterm, or a chat
 * session the main process runs.
 *
 * React owns the card chrome (header, tags, git stats, runner panel).
 */

import { Terminal as XTerminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { LINK_PATTERN } from '../../links/ouijitLink';
import { openLinkFromTerminal } from '../../links/terminalLinkOpener';
import { dropUnmeasuredMouseReports } from './mouseReports';
import { subscribeTheme } from '../../theme/themeManager';
import { buildXtermTheme } from '../../theme/xtermTheme';
import type {
  PtyId,
  PtySpawnOptions,
  DiffDefaults,
  GitFileStatus,
  SandboxBackendId,
  SandboxPlacement,
} from '../../types';
import type { ChatAgentId } from '../../chat/model';
import type { TaskSurface } from '../../chat/preferences';
import { placementProvider } from '../../types';
import { notifyReady, readyBody } from '../../utils/notifications';
import { generateId } from '../../utils/ids';
import { useTerminalStore, type TerminalDisplayState, type TerminalStatus } from '../../stores/terminalStore';
import { diffBaseSettingKey } from '../../diffSource';
import { oscReader } from './osc133';
import { PtyListener, spawnListening } from './ptyListener';
import { keptPanels, type TerminalPanel, type RunnerPanel, type BrowserPanel } from './panelTypes';
import { terminalInstances } from './terminalRegistry';
import { onResync } from '../../services/serverResync';
import type { AskRunChild, PtyExit, RegisteredTerminal, RunnerPanelScript } from './terminalTypes';
import { machineHostOf, reachable, useMachineStore } from '../../stores/machineStore';
import { machineNameOf } from '../machines/machineState';

// ── Idle fallback timer constants ────────────────────────────────────
const IDLE_FALLBACK_MS = 3000;
const READY_DEFERRAL_MS = 5_000;
const SIDE_EFFECT_THROTTLE_MS = 250;

export interface TerminalOptions {
  ptyId?: PtyId;
  projectPath: string;
  command?: string;
  label: string;
  sandbox?: SandboxPlacement;
  taskId?: number | null;
  taskPrompt?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  mergeTarget?: string;
  isRunner?: boolean;
  initialStatus?: TerminalStatus;
  /**
   * When set, called to close this terminal after a short grace period when its
   * underlying command exits with code 0. The exit signal comes from OSC 133;D
   * (emitted by the shell-integration precmd hook) or from PTY exit. On
   * non-zero exit it stays open with an error status, so the failure is
   * debuggable in the interactive shell that survives the command.
   */
  closeOnSuccess?: (ptyId: PtyId) => void;
  surface?: TaskSurface;
  /** The agent a chat card's conversation belongs to. */
  chatAgent?: ChatAgentId;
  /** Called as it is disposed, while its xterm can still be read; its PTY's exit is no longer heard after. */
  onDispose?: () => void;
}

/** How long to leave an auto-close terminal visible on success before closing. */
export const AUTO_CLOSE_GRACE_MS = 3000;

/**
 * Schedule a self-tidy close for a terminal that opted into closeOnSuccess.
 * Extracted so the timing behavior is unit-testable without standing up an
 * OuijitTerminal instance (which couples to xterm + DOM).
 */
export function scheduleAutoCloseOnSuccess(
  close: () => void,
  isDisposed: () => boolean,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    if (isDisposed()) return;
    close();
  }, AUTO_CLOSE_GRACE_MS);
}

const isMac = navigator.platform.toLowerCase().includes('mac');

function setupTerminalAppHotkeys(terminal: XTerminal, writeToPty: (data: string) => void): void {
  terminal.attachCustomKeyEventHandler((event) => {
    const hasModifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;

    // Shift+Enter — emit the Kitty keyboard-protocol CSI 13;2u sequence so
    // TUIs (Claude Code, Pi, Codex) insert a line break instead of submitting.
    // xterm.js otherwise maps Shift+Enter to a plain CR, identical to Enter.
    // Pi only recognizes shift+enter via CSI-u when the kitty protocol is
    // inactive — the previous ESC+CR (`\x1b\r`) was parsed by Pi as
    // alt+enter and queued a follow-up instead of breaking the line. See
    // pi-mono/packages/tui/src/keys.ts.
    if (
      event.type === 'keydown' &&
      event.key === 'Enter' &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      // preventDefault is required: returning false alone skips xterm's
      // keydown handling but also skips the preventDefault it would have
      // done, so the textarea still emits a trailing carriage return that
      // submits the prompt right after our newline.
      event.preventDefault();
      writeToPty('\x1b[13;2u');
      return false;
    }

    if (hasModifier && !event.altKey) {
      const key = event.key.toLowerCase();

      // Linux: Ctrl+Shift+C/V for terminal copy/paste
      if (!isMac && event.shiftKey && event.type === 'keydown') {
        if (key === 'c') {
          const selection = terminal.getSelection();
          if (selection) navigator.clipboard.writeText(selection);
          return false;
        }
        if (key === 'v') {
          event.preventDefault();
          navigator.clipboard.readText().then((text) => {
            if (text) terminal.paste(text);
          });
          return false;
        }
      }

      if (event.shiftKey && (key === 'arrowleft' || key === 'arrowright')) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Narrower than this is a terminal mid-animation, not one anyone reads. Fitting
 * to it reflows every line, and the shell redraws over its output at that width.
 */
const MIN_FIT_COLS = 10;

export function scrollSafeFit(terminal: XTerminal, fitAddon: FitAddon): void {
  const proposed = fitAddon.proposeDimensions();
  if (!proposed || proposed.cols < MIN_FIT_COLS) return;
  const buf = terminal.buffer.active;
  const atBottom = buf.viewportY >= buf.baseY;
  const savedY = buf.viewportY;

  fitAddon.fit();

  if (!atBottom) {
    const newY = Math.min(savedY, terminal.buffer.active.baseY);
    terminal.scrollToLine(newY);
  }
}

const pendingResizes = new Map<PtyId, ReturnType<typeof setTimeout>>();
const pendingResizeFrames = new Map<PtyId, number>();

function debouncedResize(ptyId: PtyId, terminal: XTerminal, fitAddon: FitAddon): void {
  const pending = pendingResizes.get(ptyId);
  if (pending) clearTimeout(pending);

  const pendingFrame = pendingResizeFrames.get(ptyId);
  if (pendingFrame) cancelAnimationFrame(pendingFrame);

  pendingResizeFrames.set(
    ptyId,
    requestAnimationFrame(() => {
      pendingResizeFrames.delete(ptyId);
      if (terminalInstances.get(ptyId)?.covered) return;
      scrollSafeFit(terminal, fitAddon);
    }),
  );

  pendingResizes.set(
    ptyId,
    setTimeout(() => {
      pendingResizes.delete(ptyId);
      const instance = terminalInstances.get(ptyId);
      if (instance) {
        instance.syncPtySize();
      }
    }, 150),
  );
}

export function formatBranchNameForDisplay(branch: string): string {
  const agentMatch = branch.match(/^agent-(\d+)$/);
  if (agentMatch) {
    const timestamp = parseInt(agentMatch[1], 10);
    const date = new Date(timestamp);
    return `Untitled ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  }
  const namedMatch = branch.match(/^(.+)-\d{10,}$/);
  if (namedMatch) return namedMatch[1].replace(/-/g, ' ');
  return branch.replace(/-/g, ' ');
}

export function resolveTerminalLabel(
  taskName: string | null | undefined,
  worktreeBranch: string | undefined,
  fallback?: string,
): string {
  if (taskName) return taskName;
  if (worktreeBranch) return formatBranchNameForDisplay(worktreeBranch);
  return fallback || 'Shell';
}

// Re-skin every live terminal (including runner children not yet in the
// registry) when the resolved theme changes — xterm repaints on assignment.
subscribeTheme(() => {
  const theme = buildXtermTheme();
  for (const instance of terminalInstances.values()) {
    instance.xterm.options.theme = theme;
    for (const child of instance.runnerChildren.values()) {
      child.xterm.options.theme = theme;
    }
    for (const run of instance.askRuns.values()) if (run.runner) run.runner.xterm.options.theme = theme;
  }
});

// ── Terminal font (global setting cache) ─────────────────────────────

const DEFAULT_TERMINAL_FONT_FAMILY = 'Iosevka Term Extended, SF Mono, Monaco, Menlo, monospace';
const DEFAULT_TERMINAL_FONT_SIZE = 14;

let cachedTerminalFontFamily = DEFAULT_TERMINAL_FONT_FAMILY;
let cachedTerminalFontSize = DEFAULT_TERMINAL_FONT_SIZE;
let terminalFontHydrationStarted = false;

/**
 * Hydrate the terminal-font cache from global settings. Idempotent — call once
 * at app boot. Terminals constructed before this resolves use the defaults.
 */
export async function hydrateTerminalFont(): Promise<void> {
  if (terminalFontHydrationStarted) return;
  terminalFontHydrationStarted = true;
  const [family, size] = await Promise.all([
    window.api.globalSettings.get('terminal:font-family'),
    window.api.globalSettings.get('terminal:font-size'),
  ]).catch((error: unknown) => {
    terminalFontHydrationStarted = false;
    throw error;
  });
  if (family?.trim()) cachedTerminalFontFamily = family.trim();
  const parsed = parseFloat((size ?? '').trim());
  if (Number.isFinite(parsed) && parsed > 0) cachedTerminalFontSize = parsed;
}

function applyCachedFontToAll(): void {
  for (const t of terminalInstances.values()) {
    t.xterm.options.fontFamily = cachedTerminalFontFamily;
    t.xterm.options.fontSize = cachedTerminalFontSize;
    t.fit();
  }
}

onResync(async () => {
  if (terminalFontHydrationStarted) return;
  await hydrateTerminalFont();
  applyCachedFontToAll();
});

/**
 * Update only the font family. Pass null/empty to revert to the default.
 * Caller doesn't need to keep the size in sync — the cache is the source of truth.
 */
export function setTerminalFontFamily(family: string | null): void {
  cachedTerminalFontFamily = family?.trim() || DEFAULT_TERMINAL_FONT_FAMILY;
  applyCachedFontToAll();
}

/**
 * Update only the font size. Pass null to revert to the default.
 */
export function setTerminalFontSize(size: number | null): void {
  cachedTerminalFontSize = size && Number.isFinite(size) && size > 0 ? size : DEFAULT_TERMINAL_FONT_SIZE;
  applyCachedFontToAll();
}

/** Zoom pressed in a terminal: a pixel at a time on the Font size setting, every terminal at once. */
export function zoomTerminalFont(direction: 'in' | 'out' | 'reset'): void {
  const size = direction === 'reset' ? null : Math.max(6, cachedTerminalFontSize + (direction === 'in' ? 1 : -1));
  setTerminalFontSize(size);
  void window.api.globalSettings.set('terminal:font-size', size == null ? '' : String(size));
}

// ── Git status refresh scheduling ────────────────────────────────────

const pendingTerminalGitRefreshes = new Map<string, ReturnType<typeof setTimeout>>();
let lastDataDrivenRefresh = 0;
const GIT_STATUS_IDLE_DELAY = 3000;

export function clearAllPendingGitRefreshes(): void {
  for (const timer of pendingTerminalGitRefreshes.values()) {
    clearTimeout(timer);
  }
  pendingTerminalGitRefreshes.clear();
}

export function resetDataDrivenRefreshTimestamp(): void {
  lastDataDrivenRefresh = 0;
}

export function shouldSkipPeriodicRefresh(): boolean {
  return Date.now() - lastDataDrivenRefresh < 10000;
}

/** Terminals whose status has been asked for. One never shown is left alone until a card asks. */
const gitStatusWanted = new WeakSet<RegisteredTerminal>();

function scheduleTerminalGitStatusRefresh(term: OuijitTerminal): void {
  if (!gitStatusWanted.has(term)) return;
  const key = term.ptyId;
  const existing = pendingTerminalGitRefreshes.get(key);
  if (existing) clearTimeout(existing);

  pendingTerminalGitRefreshes.set(
    key,
    setTimeout(async () => {
      await refreshTerminalGitStatus(term);
      lastDataDrivenRefresh = Date.now();
      pendingTerminalGitRefreshes.delete(key);
    }, GIT_STATUS_IDLE_DELAY),
  );
}

/**
 * What this terminal's diff is taken against: the reader's choice, else main
 * works out the default from the project and the merge target, and reports
 * back which it used. Both the status poll and the per-file loads have to ask
 * for the same one, or the file list and the hunks under it are two different
 * comparisons.
 */
function statusArgs(term: RegisteredTerminal): [string, string | undefined, DiffDefaults] {
  return [
    term.worktreePath || term.projectPath,
    term.diffBase,
    { projectPath: term.projectPath, mergeTarget: term.mergeTarget },
  ];
}

function diffBaseKey(term: RegisteredTerminal): string {
  return diffBaseSettingKey(term.worktreePath || term.projectPath);
}

/**
 * Put back the comparison this worktree was last read against.
 *
 * Runs a settings read behind the first status poll, so an early poll answers
 * for the default and this corrects it. A pick made in the meantime is the
 * newer answer and is left alone.
 */
async function restoreDiffBase(term: OuijitTerminal): Promise<void> {
  const stored = await window.api.globalSettings.get(diffBaseKey(term));
  if (!stored || term.diffBase) return;
  term.diffBase = stored;
  if (gitStatusWanted.has(term)) await refreshTerminalGitStatus(term);
}

function applyGitStatus(term: RegisteredTerminal, fileStatus: GitFileStatus | null): void {
  gitStatusWanted.add(term);
  term.gitFileStatus = fileStatus;
  term.pushDisplayState({ gitFileStatus: fileStatus });
}

export async function refreshTerminalGitStatus(term: RegisteredTerminal): Promise<void> {
  gitStatusWanted.add(term);
  applyGitStatus(term, await window.api.getGitFileStatus(...statusArgs(term)));
}

export async function refreshTerminalsGitStatus(ptyIds: string[]): Promise<void> {
  if (ptyIds.length === 0) return;

  // Grouped by everything the comparison depends on, so a child task diffing
  // against its parent branch and a terminal the reader pointed at a remote
  // each get their own answer.
  const groupToTerminals = new Map<string, RegisteredTerminal[]>();
  for (const ptyId of ptyIds) {
    const term = terminalInstances.get(ptyId);
    if (!term) continue;
    const key = JSON.stringify(statusArgs(term));
    const group = groupToTerminals.get(key);
    if (group) {
      group.push(term);
    } else {
      groupToTerminals.set(key, [term]);
    }
  }

  await Promise.all(
    Array.from(groupToTerminals.values()).map(async (terms) => {
      const fileStatus = await window.api.getGitFileStatus(...statusArgs(terms[0]));
      for (const t of terms) applyGitStatus(t, fileStatus);
    }),
  );
}

// ── OuijitTerminal class ─────────────────────────────────────────────

export class OuijitTerminal implements RegisteredTerminal {
  // ── Identity ────────────────────────────────────────────────────────
  // Sandboxed terminals register in the store before their real PTY id is
  // known. Use a unique placeholder per instance so concurrent pending
  // terminals don't collide on the same key — bind() rekeys to the real id.
  ptyId: PtyId = generateId('pty-pending') as PtyId;
  readonly projectPath: string;
  command: string | undefined;
  readonly isRunner: boolean;
  readonly surface: TaskSurface;
  chatAgent: ChatAgentId | null;
  /** Set by the mounted chat view, so focusing the card focuses its composer. */
  chatFocus: (() => void) | null = null;

  // ── xterm + viewport ───────────────────────────────────────────────
  readonly xterm: XTerminal;
  readonly fitAddon: FitAddon;
  private viewportElement: HTMLDivElement;

  // ── PTY cleanup ─────────────────────────────────────────────────────
  private listener: PtyListener | null = null;
  private resizeObserver: ResizeObserver | null = null;

  // ── Display state (plain values, pushed to Zustand) ────────────────
  label: string;
  private status: TerminalStatus;
  gitFileStatus: GitFileStatus | null = null;
  lastOscTitle = '';
  tags: string[] = [];

  // ── Task/worktree metadata ──────────────────────────────────────────
  /** A chat card's is its session's, once it has started. */
  sandbox: SandboxPlacement | undefined;
  get sandboxProvider(): SandboxBackendId | undefined {
    return placementProvider(this.sandbox);
  }
  readonly taskId: number | null;
  readonly taskPrompt?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  mergeTarget?: string;
  private readonly closeOnSuccess: ((ptyId: PtyId) => void) | undefined;
  private readonly onDispose: (() => void) | undefined;
  /** Guards against scheduling the auto-close timer twice when both the OSC
   *  133;D path and the PTY-exit path fire for the same successful command. */
  private autoCloseScheduled = false;

  // ── Panels (runner / browser / plan / diff) ────────────────────
  // An ordered tab list; one is active at a time. Runner/preview/plan can have
  // multiple instances, diff is limited to one.
  panels: TerminalPanel[] = [];
  activePanelId: string | null = null;
  /** Shared across the active panel area: the active panel renders full-width
   *  or split alongside the xterm. */
  panelFullWidth = false;
  runnerChildren = new Map<string, OuijitTerminal>();
  /** Guards against double-spawn per runner panel. */
  runnerSpawning = new Set<string>();
  askRuns = new Map<string, AskRunChild>();

  // ── Diff (automatic, header-driven — not a user-managed panel tab) ──
  diffPanelOpen = false;
  /** Ref the diff is taken against. Unset falls back to the merge target. */
  diffBase?: string;

  // ── Data side-effect throttling ─────────────────────────────────────
  private sideEffectTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingDataChunks: string[] = [];
  private readOsc = oscReader();

  // ── Idle timer state ────────────────────────────────────────────────
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readyDeferralTimer: ReturnType<typeof setTimeout> | null = null;
  private hookThinkingCount = 0;

  // ── Scroll preservation ─────────────────────────────────────────────
  private _scrollRestoreY: number | null = null;
  private _scrollRestoreRaf: number | null = null;

  // ── Lifecycle ───────────────────────────────────────────────────────
  private disposed = false;
  private bound = false;
  private lastSentCols = 0;
  private lastSentRows = 0;
  private resizeSuppressed = false;
  /** A full-width panel is over it: it keeps its size until it shows again. */
  covered = false;

  // ── Project name callback (for notifications) ──────────────────────
  private getProjectName: (() => string) | null = null;

  constructor(opts: TerminalOptions) {
    this.projectPath = opts.projectPath;
    this.command = opts.command;
    this.isRunner = opts.isRunner ?? false;
    this.sandbox = opts.sandbox;
    this.taskId = opts.taskId ?? null;
    this.taskPrompt = opts.taskPrompt;
    this.worktreePath = opts.worktreePath;
    this.worktreeBranch = opts.worktreeBranch;
    this.mergeTarget = opts.mergeTarget;
    this.closeOnSuccess = opts.closeOnSuccess;
    this.onDispose = opts.onDispose;
    this.surface = opts.surface ?? 'terminal';
    this.chatAgent = opts.chatAgent ?? null;
    void restoreDiffBase(this);

    this.label = opts.label;
    this.status = opts.initialStatus ?? 'ready';

    const openClickedLink = (_event: MouseEvent, uri: string) =>
      void openLinkFromTerminal(uri, this.projectPath, this.worktreePath || this.projectPath);

    this.xterm = new XTerminal({
      theme: buildXtermTheme(),
      fontFamily: cachedTerminalFontFamily,
      fontSize: cachedTerminalFontSize,
      lineHeight: 1.2,
      cursorBlink: !this.isRunner,
      cursorStyle: 'bar',
      allowTransparency: false,
      scrollback: 2000,
      linkHandler: {
        allowNonHttpProtocols: true,
        activate: openClickedLink,
        // An OSC 8 link's text can say anything, so where it goes has to be visible before the click.
        hover: (_event, uri) => this.xterm.element?.setAttribute('title', uri),
        leave: () => this.xterm.element?.removeAttribute('title'),
      },
    });

    this.fitAddon = new FitAddon();
    this.xterm.loadAddon(this.fitAddon);
    this.xterm.loadAddon(new WebLinksAddon(openClickedLink));
    this.xterm.loadAddon(new WebLinksAddon(openClickedLink, { urlRegex: LINK_PATTERN }));

    setupTerminalAppHotkeys(this.xterm, (data) => {
      if (this.ptyId && this.reachable()) window.api.pty.write(this.ptyId, data);
    });

    // Minimal: React owns the card chrome around this.
    this.viewportElement = document.createElement('div');
    this.viewportElement.className = 'w-full h-full';

    if (opts.ptyId) {
      this.ptyId = opts.ptyId;
    }
  }

  // ── Viewport access for React ──────────────────────────────────────

  /** React components reparent this element, so read it fresh rather than caching. */
  getViewportElement(): HTMLDivElement {
    return this.viewportElement;
  }

  // ── Display state push ─────────────────────────────────────────────

  /** What its card shows, for registering it after it has been bound: until then, a push has nowhere to land. */
  displayState(): Partial<TerminalDisplayState> {
    return {
      label: this.label,
      status: this.status,
      lastOscTitle: this.lastOscTitle,
      sandboxProvider: this.sandboxProvider,
      taskId: this.taskId,
      worktreeBranch: this.worktreeBranch ?? null,
      surface: this.surface,
      tags: this.tags,
      panels: this.panels.map((p) => ({ ...p })),
      activePanelId: this.activePanelId,
      panelFullWidth: this.panelFullWidth,
      diffPanelOpen: this.diffPanelOpen,
    };
  }

  pushDisplayState(patch: Record<string, unknown>): void {
    if (!this.ptyId) return;
    useTerminalStore.getState().updateDisplay(this.ptyId, patch);
  }

  private setStatus(next: TerminalStatus): boolean {
    if (this.status === next) return false;
    this.status = next;
    this.pushDisplayState({ status: next });
    return true;
  }

  private becomeReady(): void {
    if (this.setStatus('ready')) this.announceReady();
  }

  /** The sound and notification for a turn that just ended. */
  announceReady(): void {
    const project = this.getProjectName?.() ?? 'Ouijit';
    const remote = machineHostOf(this.projectPath)
      ? `${machineNameOf(this.projectPath, useMachineStore.getState().machines)} / ${project} / ${this.label}`
      : null;
    notifyReady(remote ?? project, remote ? 'Finished. Ready for review.' : readyBody(this.label, this.lastOscTitle));
  }

  setProjectNameGetter(getter: () => string): void {
    this.getProjectName = getter;
  }

  // ── Public API ──────────────────────────────────────────────────────

  openTerminal(): void {
    this.xterm.open(this.viewportElement);
    this.wireDragDrop(this.viewportElement);
  }

  /** Fit the terminal to its container. Does NOT sync PTY dimensions —
   *  that's handled by debouncedResize (via ResizeObserver) which coalesces
   *  rapid layout changes and avoids spurious SIGWINCH to the shell. */
  fit(): void {
    if (this.covered || this.surface === 'chat') return;
    scrollSafeFit(this.xterm, this.fitAddon);
  }

  focus(): void {
    if (this.surface === 'chat') this.chatFocus?.();
    else this.xterm.focus();
  }

  /**
   * Status reported by a chat session's protocol, which needs none of the hook
   * heuristics. A quiet one is ready without a sound or a notification.
   */
  setAgentStatus(status: 'thinking' | 'ready' | 'error', quiet = false): void {
    this.clearIdleTimer();
    if (status === 'ready' && !quiet) this.becomeReady();
    else this.setStatus(status);
  }

  /** Suppress PTY resizes during reconnection until layout settles. */
  suppressResizeDuring(ms: number): void {
    this.resizeSuppressed = true;
    setTimeout(() => {
      this.resizeSuppressed = false;
      this.syncPtySize();
    }, ms);
  }

  /** Send a PTY resize only when dimensions have actually changed. */
  syncPtySize(): void {
    if (!this.ptyId || this.resizeSuppressed || this.covered) return;
    const { cols, rows } = this.xterm;
    if (cols === this.lastSentCols && rows === this.lastSentRows) return;
    this.lastSentCols = cols;
    this.lastSentRows = rows;
    window.api.pty.resize(this.ptyId, cols, rows);
  }

  bind(
    ptyId: PtyId,
    opts?: {
      onData?: (data: string) => void;
      onExit?: (exitCode: number, killed: boolean) => void;
      skipSideEffects?: boolean;
      endedWith?: PtyExit;
      /** One already listening, from starting the terminal. */
      listener?: PtyListener;
    },
  ): void {
    if (this.disposed) {
      opts?.listener?.stop();
      return;
    }
    // Sandbox terminals register under a placeholder ptyId before the
    // real one is known (so the loading card can render while the sandbox
    // spawns). Re-key the registry and Zustand store to the real id so
    // downstream lookups — hook status updates, plan events, git-status
    // refresh — can find us.
    const prevPtyId = this.ptyId;
    if (prevPtyId !== ptyId) {
      if (terminalInstances.get(prevPtyId) === this) {
        terminalInstances.delete(prevPtyId);
      }
      useTerminalStore.getState().rekeyTerminal(prevPtyId, ptyId);
    }
    this.ptyId = ptyId;
    if (terminalInstances.get(ptyId) !== this) {
      terminalInstances.set(ptyId, this);
    }
    this.bound = true;

    this.listener = opts?.listener ?? new PtyListener(ptyId);
    const onExit = this.exitHandler(opts?.onExit);
    this.listener.handTo({ onData: this.dataHandler(opts?.skipSideEffects, opts?.onData), onExit });
    if (opts?.endedWith) onExit(opts.endedWith.exitCode, opts.endedWith.killed);
    this.wireInputForwarding();
    this.wireResizeObserver();
  }

  /** Register under a chat session's id. The chat view reads the session itself; nothing is wired here. */
  bindChat(id: PtyId): void {
    if (this.disposed) return;
    if (this.ptyId !== id) {
      if (terminalInstances.get(this.ptyId) === this) terminalInstances.delete(this.ptyId);
      useTerminalStore.getState().rekeyTerminal(this.ptyId, id);
    }
    this.ptyId = id;
    terminalInstances.set(id, this);
    this.bound = true;
  }

  async spawnPty(options: PtySpawnOptions): Promise<PtyId | null> {
    const { result, listener } = await spawnListening(options);

    if (!result.success || !result.ptyId) {
      this.xterm.writeln(`\x1b[31mFailed to start terminal: ${result.error || 'Unknown error'}\x1b[0m`);
      this.xterm.writeln(`\x1b[90mThis card will close in 10 seconds.\x1b[0m`);
      return null;
    }

    if (this.disposed) {
      listener.stop();
      window.api.pty.kill(result.ptyId);
      return null;
    }

    this.bind(result.ptyId, { listener });
    // Suppress resize while layout settles to avoid SIGWINCH → zsh % artifacts
    this.suppressResizeDuring(500);
    return result.ptyId;
  }

  replayBuffer(bufferedOutput: string | undefined, lastCols?: number, isAltScreen?: boolean): void {
    if (!bufferedOutput) return;

    // Strip zsh PROMPT_EOL_MARK artifacts: '%' or '#' padded with spaces, followed by CR-space-CR
    const buffer = bufferedOutput.replace(/(?:\x1b\[[0-9;]*m)*[%#](?:\x1b\[[0-9;]*m)* +\r \r/g, '');

    const currentCols = this.xterm.cols;
    const currentRows = this.xterm.rows;

    if (lastCols && lastCols !== currentCols) {
      this.xterm.resize(lastCols, currentRows);
    }

    if (isAltScreen) {
      this.xterm.write('\x1b[?1049h');
    }

    this.xterm.write(buffer);

    if (lastCols && lastCols !== currentCols) {
      this.xterm.resize(currentCols, currentRows);
    }

    const lastTitle = this.readOsc(buffer).titles.at(-1);
    if (lastTitle) {
      this.lastOscTitle = lastTitle;
      this.pushDisplayState({ lastOscTitle: lastTitle });
    }
  }

  private resyncing = false;

  /**
   * Redraw from ouid's copy of the output, after ouid restarted or started
   * this terminal again. Output arriving meanwhile is already in that copy.
   */
  async resync(): Promise<void> {
    if (this.disposed || this.resyncing) return;
    this.resyncing = true;
    try {
      const result = await window.api.pty.reconnect(this.ptyId);
      if (!result.success || this.disposed) return;
      this.xterm.reset();
      this.replayBuffer(result.bufferedOutput, result.lastCols, result.isAltScreen);
    } finally {
      this.resyncing = false;
    }
    this.lastSentCols = 0;
    this.lastSentRows = 0;
    this.syncPtySize();
  }

  /** Detach — disconnect resize observer but keep everything alive. */
  detach(): void {
    this.resizeObserver?.disconnect();
    this.clearDataThrottle();
  }

  reattach(): void {
    if (!this.ptyId || this.disposed) return;

    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => {
      debouncedResize(this.ptyId, this.xterm, this.fitAddon);
    });
    this.resizeObserver.observe(this.viewportElement);

    // Reattach each runner child's resize observer.
    for (const child of this.runnerChildren.values()) {
      if (!child.ptyId) continue;
      child.resizeObserver?.disconnect();
      child.resizeObserver = new ResizeObserver(() => {
        if (child.ptyId) debouncedResize(child.ptyId, child.xterm, child.fitAddon);
      });
      child.resizeObserver.observe(child.getViewportElement());
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onDispose?.();

    // Kill all runner children first
    for (const child of this.runnerChildren.values()) child.dispose();
    this.runnerChildren.clear();
    this.runnerSpawning.clear();
    for (const run of this.askRuns.values()) run.runner?.dispose();
    this.askRuns.clear();

    // A chat's transcript outlives its card; only the agent process stops.
    if (this.ptyId && this.surface === 'chat') {
      void window.api.chat.stop(this.ptyId);
      this.clearIdleTimer();
    } else if (this.ptyId) {
      window.api.pty.kill(this.ptyId);
      this.clearIdleTimer();
      this.clearDataThrottle();
    }

    // Remove IPC listeners
    this.listener?.stop();

    // Cancel pending scroll restore
    if (this._scrollRestoreRaf !== null) {
      cancelAnimationFrame(this._scrollRestoreRaf);
      this._scrollRestoreRaf = null;
    }

    // Disconnect observers
    this.resizeObserver?.disconnect();

    // Dispose xterm
    this.xterm.dispose();

    // Remove from instance registry
    if (this.ptyId) {
      terminalInstances.delete(this.ptyId);
    }

    // Remove viewport element
    this.viewportElement.remove();
  }

  // ── Panel management ────────────────────────────────────────────────

  getActivePanel(): TerminalPanel | null {
    return this.panels.find((p) => p.id === this.activePanelId) ?? null;
  }

  /** Push the panel list + layout to the store. A fresh array + cloned panel
   *  objects are required for the store's shallow compare to detect changes. */
  syncPanels(): void {
    this.panels = keptPanels(this.panels, this.activePanelId);
    this.pushDisplayState({
      panels: this.panels.map((p) => ({ ...p })),
      activePanelId: this.activePanelId,
      panelFullWidth: this.panelFullWidth,
    });
  }

  /** Adds a panel, or puts it where the new tab `replacing` was, open as that tab was. */
  private appendPanel(panel: TerminalPanel, activate = true, replacing?: string): void {
    const at = replacing ? this.panels.findIndex((p) => p.id === replacing && p.kind === 'newTab') : -1;
    if (at === -1) this.panels = [...this.panels, panel];
    else {
      this.panels = this.panels.map((p, i) => (i === at ? panel : p));
      if (this.activePanelId === replacing) this.activePanelId = panel.id;
    }
    if (activate) {
      this.activePanelId = panel.id;
      this.closeDiffForActivation();
    }
    this.syncPanels();
  }

  /** Diff and an active panel are mutually exclusive — drop the diff when a
   *  panel becomes the active view. */
  private closeDiffForActivation(): void {
    if (!this.diffPanelOpen) return;
    this.diffPanelOpen = false;
    this.pushDisplayState({ diffPanelOpen: false });
  }

  updatePanel(id: string, patch: Partial<TerminalPanel>): void {
    let changed = false;
    this.panels = this.panels.map((p) => {
      if (p.id !== id) return p;
      changed = true;
      return { ...p, ...patch } as TerminalPanel;
    });
    if (changed) this.syncPanels();
  }

  activatePanel(id: string): void {
    if (!this.panels.some((p) => p.id === id)) return;
    if (this.activePanelId === id && !this.diffPanelOpen) return;
    this.activePanelId = id;
    this.closeDiffForActivation();
    this.syncPanels();
  }

  /** Collapse the panel area (show the bare terminal) while keeping the tabs. */
  deactivatePanel(): void {
    if (this.activePanelId === null) return;
    this.activePanelId = null;
    this.syncPanels();
  }

  setPanelFullWidth(fullWidth: boolean): void {
    if (this.panelFullWidth === fullWidth) return;
    this.panelFullWidth = fullWidth;
    this.syncPanels();
  }

  addRunnerPanel(script?: RunnerPanelScript | null, activate = true, replacing?: string): string {
    const id = generateId('panel');
    const panel: RunnerPanel = {
      id,
      kind: 'runner',
      scriptName: script?.name || null,
      scriptCommand: script?.command ?? null,
      command: script?.command ?? null,
      source: script?.source ?? 'script',
      restartIfRunning: script?.restartIfRunning ?? false,
      ...(placementProvider(script?.sandbox) && { sandbox: script!.sandbox }),
      ...(script?.env && { env: script.env }),
      ...(script?.private && { private: true }),
      ...(script?.shell && { shell: true }),
      ...(script?.askedBy && { askedBy: script.askedBy }),
      ...(script?.askId && { askId: script.askId }),
      status: 'idle',
    };
    this.appendPanel(panel, activate, replacing);
    return id;
  }

  addBrowserPanel(url: string | null = null, opts?: { activate?: boolean; replacing?: string }): string {
    const id = generateId('panel');
    const panel: BrowserPanel = {
      id,
      kind: 'browser',
      url: url || null,
    };
    this.appendPanel(panel, opts?.activate ?? true, opts?.replacing);
    return id;
  }

  addPlanPanel(planPath: string, activate = true, replacing?: string): string {
    const id = generateId('panel');
    this.appendPanel({ id, kind: 'plan', planPath }, activate, replacing);
    return id;
  }

  addOverviewPanel(activate = true, replacing?: string): string {
    const id = generateId('panel');
    this.appendPanel({ id, kind: 'overview' }, activate, replacing);
    return id;
  }

  addNewTabPanel(): string {
    const id = generateId('panel');
    this.appendPanel({ id, kind: 'newTab' });
    return id;
  }

  /** Toggle the automatic diff takeover. Mutually exclusive with an active panel. */
  setDiffPanelOpen(open: boolean): void {
    if (this.diffPanelOpen === open) return;
    this.diffPanelOpen = open;
    // Opening the diff deactivates any active panel so only one view is active.
    if (open && this.activePanelId !== null) {
      this.activePanelId = null;
      this.syncPanels();
    }
    this.pushDisplayState({ diffPanelOpen: open });
  }

  revealInDiff(path: string, line: number | null): void {
    this.setDiffPanelOpen(true);
    this.pushDisplayState({ diffReveal: { path, line } });
  }

  toggleDiffPanel(): void {
    this.setDiffPanelOpen(!this.diffPanelOpen);
  }

  setDiffBase(base: string): void {
    this.diffBase = base;
    void window.api.globalSettings.set(diffBaseKey(this), base);
    void refreshTerminalGitStatus(this);
  }

  closePanel(id: string): void {
    const idx = this.panels.findIndex((p) => p.id === id);
    if (idx === -1) return;
    const panel = this.panels[idx];

    // Closing a runner tab kills the child PTY it owns.
    if (panel.kind === 'runner') this.killRunnerChild(id);

    const remaining = this.panels.filter((p) => p.id !== id);

    // If the active panel is being removed, activate the same-index neighbor
    // (else the previous one, else collapse to the bare xterm).
    if (this.activePanelId === id) {
      this.activePanelId = remaining.length === 0 ? null : remaining[Math.min(idx, remaining.length - 1)].id;
    }

    this.panels = remaining;
    this.syncPanels();
  }

  setRunnerChild(panelId: string, runner: OuijitTerminal): void {
    const prev = this.runnerChildren.get(panelId);
    if (prev && prev !== runner) prev.dispose();
    this.runnerChildren.set(panelId, runner);
  }

  killRunnerChild(panelId: string): void {
    const child = this.runnerChildren.get(panelId);
    if (child) {
      child.dispose();
      this.runnerChildren.delete(panelId);
    }
    this.runnerSpawning.delete(panelId);
  }

  // ── Hook status handling ────────────────────────────────────────────

  handleHookStatus(status: 'thinking' | 'ready'): void {
    if (status === 'thinking') {
      this.clearReadyDeferral();
      if (this.idleTimer) {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }

      if (this.setStatus('thinking')) this.hookThinkingCount = 0;

      this.hookThinkingCount++;
      this.resetIdleTimer();
    } else {
      if (this.hookThinkingCount > 1 && this.status === 'thinking') {
        if (this.idleTimer) {
          clearTimeout(this.idleTimer);
          this.idleTimer = null;
        }
        this.clearReadyDeferral();
        this.readyDeferralTimer = setTimeout(() => {
          this.readyDeferralTimer = null;
          if (this.status !== 'thinking') return;
          if (this.idleTimer) clearTimeout(this.idleTimer);
          this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            if (this.status === 'thinking') this.becomeReady();
            this.hookThinkingCount = 0;
          }, IDLE_FALLBACK_MS);
        }, READY_DEFERRAL_MS);
        return;
      }

      this.becomeReady();
      this.clearIdleTimer();
    }
  }

  // ── Git status ─────────────────────────────────────────────────────

  async refreshGitStatus(): Promise<void> {
    await refreshTerminalGitStatus(this);
  }

  setTags(tags: string[]): void {
    this.tags = tags;
    this.pushDisplayState({ tags });
  }

  // ── Internal: PTY wiring ────────────────────────────────────────────

  private dataHandler(skipSideEffects?: boolean, onData?: (data: string) => void): (data: string) => void {
    return (data) => {
      if (this.resyncing) return;
      const buf = this.xterm.buffer.active;
      const atBottom = buf.viewportY >= buf.baseY;

      // Capture scroll position on the first write of a batch (while value is still trustworthy)
      if (!atBottom && this._scrollRestoreY === null) {
        this._scrollRestoreY = buf.viewportY;
      } else if (atBottom) {
        this._scrollRestoreY = null;
      }

      this.xterm.write(data);

      // Coalesce into a single rAF so the restore runs after xterm's render pass
      if (this._scrollRestoreY !== null && this._scrollRestoreRaf === null) {
        const targetY = this._scrollRestoreY;
        this._scrollRestoreRaf = requestAnimationFrame(() => {
          this._scrollRestoreRaf = null;
          this._scrollRestoreY = null;
          const maxY = this.xterm.buffer.active.baseY;
          this.xterm.scrollToLine(Math.min(targetY, maxY));
        });
      }

      onData?.(data);
      if (!skipSideEffects) {
        this.throttledDataSideEffects(data);
      }
    };
  }

  private exitHandler(
    onExit?: (exitCode: number, killed: boolean) => void,
  ): (exitCode: number, killed: boolean) => void {
    return (exitCode, killed) => {
      if (killed) {
        this.pushDisplayState({ exited: true });
        onExit?.(exitCode, true);
        return;
      }
      this.xterm.writeln('');
      const exitColor = exitCode === 0 ? '32' : '31';
      this.xterm.writeln(`\x1b[${exitColor}m● Process exited with code ${exitCode}\x1b[0m`);
      this.applyExitState(exitCode, { isPtyExit: true });
      onExit?.(exitCode, false);
    };
  }

  private applyExitState(exitCode: number, opts: { isPtyExit: boolean }): void {
    this.setStatus(exitCode === 0 ? 'success' : 'error');
    if (opts.isPtyExit) this.pushDisplayState({ exited: true });
    this.maybeScheduleAutoClose(exitCode);
  }

  private reachable(): boolean {
    return reachable(this.projectPath, useMachineStore.getState().machines);
  }

  private wireInputForwarding(): void {
    this.xterm.onData((data) => {
      const input = dropUnmeasuredMouseReports(data);
      if (this.ptyId && input && this.reachable()) {
        window.api.pty.write(this.ptyId, input);
      }
    });
  }

  private wireResizeObserver(): void {
    this.resizeObserver = new ResizeObserver(() => {
      debouncedResize(this.ptyId, this.xterm, this.fitAddon);
    });
    this.resizeObserver.observe(this.viewportElement);
  }

  private wireDragDrop(xtermContainer: HTMLElement): void {
    const screen = xtermContainer.querySelector('.xterm-screen');
    const target = screen || xtermContainer;

    target.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if ((e as DragEvent).dataTransfer) {
        (e as DragEvent).dataTransfer!.dropEffect = 'copy';
      }
    });

    target.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const dt = (e as DragEvent).dataTransfer;
      if (dt?.files.length) {
        const paths = Array.from(dt.files)
          .map((f) => window.api.getPathForFile(f))
          .filter((p): p is string => !!p)
          .map((p) => (p.includes(' ') ? `"${p}"` : p))
          .join(' ');
        if (paths) this.xterm.paste(paths);
      }
    });
  }

  // ── Data side effects (throttled) ───────────────────────────────────

  private throttledDataSideEffects(data: string): void {
    this.pendingDataChunks.push(data);

    if (this.sideEffectTimer) return;

    this.fireDataSideEffects();

    this.sideEffectTimer = setTimeout(() => {
      this.sideEffectTimer = null;
      if (this.pendingDataChunks.length > 0) {
        this.fireDataSideEffects();
      }
    }, SIDE_EFFECT_THROTTLE_MS);
  }

  private fireDataSideEffects(): void {
    this.resetIdleTimer();

    const batch = this.pendingDataChunks.join('');
    this.pendingDataChunks.length = 0;

    const { titles, exitCodes } = this.readOsc(batch);
    for (const newTitle of titles) {
      if (newTitle !== this.lastOscTitle) {
        this.lastOscTitle = newTitle;
        this.pushDisplayState({ lastOscTitle: newTitle });
      }
    }

    // OSC 133;D from our shell-integration precmd hook lets us reflect the
    // real exit code without requiring the PTY to die. Drives the success/
    // error status dot and autoCloseOnSuccess. A throttled batch may carry
    // multiple codes (e.g. `false; true`) — only the last one is meaningful
    // since the prior commands have already been visually superseded.
    if (exitCodes.length > 0) this.handleCommandExit(exitCodes[exitCodes.length - 1]);

    scheduleTerminalGitStatusRefresh(this);
  }

  private handleCommandExit(exitCode: number): void {
    this.applyExitState(exitCode, { isPtyExit: false });
  }

  private maybeScheduleAutoClose(exitCode: number): void {
    const close = this.closeOnSuccess;
    if (!close || exitCode !== 0 || this.autoCloseScheduled) return;
    this.autoCloseScheduled = true;
    scheduleAutoCloseOnSuccess(
      () => close(this.ptyId),
      () => this.disposed,
    );
  }

  clearDataThrottle(): void {
    if (this.sideEffectTimer) {
      clearTimeout(this.sideEffectTimer);
      this.sideEffectTimer = null;
    }
    this.pendingDataChunks.length = 0;
  }

  // ── Idle timer ──────────────────────────────────────────────────────

  private resetIdleTimer(): void {
    if (this.status !== 'thinking') return;

    if (this.hookThinkingCount > 1 && !this.idleTimer) return;

    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.status === 'thinking') this.setStatus('ready');
      this.hookThinkingCount = 0;
    }, IDLE_FALLBACK_MS);
  }

  clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.clearReadyDeferral();
    this.hookThinkingCount = 0;
  }

  private clearReadyDeferral(): void {
    if (this.readyDeferralTimer) {
      clearTimeout(this.readyDeferralTimer);
      this.readyDeferralTimer = null;
    }
  }
}
