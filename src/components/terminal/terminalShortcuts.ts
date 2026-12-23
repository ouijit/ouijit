import { useEffect, useRef } from 'react';
import { getActivePtyId, activateTerminal } from '../../stores/terminalStore';
import { getProjectConfig, runnerPlace } from '../../stores/projectDataStore';
import { isActiveSandbox } from '../../types';
import { terminalInstances } from './terminalRegistry';
import { closeProjectTerminal, startRunner, startShell } from './terminalActions';
import { openShell } from '../navigation';
import { refreshTerminalsGitStatus } from './terminalReact';
import { getStackPositions } from './stackPositions';
import { useShortcuts } from '../../hooks/useShortcuts';

const isMac = navigator.platform.toLowerCase().includes('mac');
const GIT_REFRESH_INTERVAL = 30000;

/** Returns false to let the key through. */
export type ViewKeyHandler = (e: KeyboardEvent) => boolean | void;

/** What the terminal shortcuts act on in the view on screen. */
export interface TerminalView {
  stack: string;
  shellPath: () => string | Promise<string>;
  /** The terminal the shortcuts act on, when it isn't the stack's active one. */
  activeTerminal?: () => string | undefined;
  /** How ⌘1–9 bring a terminal forward, when it isn't by activating it. */
  select?: (ptyId: string) => void;
  /** The terminals whose git status is worth keeping current. */
  onScreen: () => string[];
}

let currentView: { current: TerminalView } | null = null;
const viewKeys = new Set<{ current: Record<string, ViewKeyHandler> }>();

/** Registers the view on screen. One is mounted at a time. */
export function useTerminalView(view: TerminalView): void {
  const ref = useRef(view);
  ref.current = view;
  useEffect(() => {
    currentView = ref;
    return () => {
      if (currentView === ref) currentView = null;
    };
  }, []);
}

/** Keys a view binds that the user cannot change, by `KeyboardEvent.key` lowercased, all with ⌘ (Ctrl elsewhere). */
export function useViewKeys(keys: Record<string, ViewKeyHandler>): void {
  const ref = useRef(keys);
  ref.current = keys;
  useEffect(() => {
    viewKeys.add(ref);
    return () => {
      viewKeys.delete(ref);
    };
  }, []);
}

function runViewKey(key: string, e: KeyboardEvent): boolean {
  for (const keys of [...viewKeys].reverse()) {
    const handler = keys.current[key];
    if (handler && handler(e) !== false) return true;
  }
  return false;
}

function toggleRunner(ptyId: string): void {
  const instance = terminalInstances.get(ptyId);
  if (!instance) return;
  const runner = instance.panels.find((p) => p.kind === 'runner' && !p.shell);
  if (runner) {
    instance.activatePanel(runner.id);
    return;
  }
  const sandbox = runnerPlace(getProjectConfig(instance.projectPath));
  void startRunner(ptyId, undefined, isActiveSandbox(sandbox) ? sandbox : undefined);
}

async function openShellBeside(ptyId: string): Promise<void> {
  const instance = terminalInstances.get(ptyId);
  if (!instance) return;
  instance.setPanelFullWidth(false);
  const panelId = await startShell(ptyId);
  if (panelId && instance.activePanelId === panelId) instance.runnerChildren.get(panelId)?.focus();
}

function onView(act: (view: TerminalView) => void): () => boolean {
  return () => {
    const view = currentView?.current;
    if (view) act(view);
    return view !== undefined;
  };
}

function onActive(act: (ptyId: string) => void): () => boolean {
  return onView((view) => {
    const active = view.activeTerminal ? view.activeTerminal() : getActivePtyId(view.stack);
    if (active) act(active);
  });
}

function selectPosition(view: TerminalView, position: number): void {
  const target = getStackPositions()[position - 1];
  if (target) (view.select ?? activateTerminal)(target);
}

/** The terminal shortcuts, and the git status upkeep for what is on screen. */
export function useTerminalShortcuts(): void {
  useShortcuts({
    'new-terminal': onView((view) => void Promise.resolve(view.shellPath()).then(openShell)),
    shell: onActive((ptyId) => void openShellBeside(ptyId)),
    diff: onActive((ptyId) => terminalInstances.get(ptyId)?.toggleDiffPanel()),
    runner: onActive(toggleRunner),
    'close-terminal': onActive(closeProjectTerminal),
  });

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(isMac ? e.metaKey : e.ctrlKey)) return;
      const view = currentView?.current;
      if (!view) return;
      const key = e.key.toLowerCase();
      if (/^[1-9]$/.test(key)) {
        if (!e.repeat) selectPosition(view, Number(key));
      } else if (e.repeat || !runViewKey(key, e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, []);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (interval != null || document.hidden) return;
      interval = setInterval(() => {
        if (currentView) void refreshTerminalsGitStatus(currentView.current.onScreen());
      }, GIT_REFRESH_INTERVAL);
    };
    const stop = () => {
      if (interval != null) clearInterval(interval);
      interval = null;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
    };
  }, []);
}
