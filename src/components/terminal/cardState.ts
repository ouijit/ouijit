import { useAppStore } from '../../stores/appStore';
import { useTerminalStore } from '../../stores/terminalStore';
import type { RegisteredTerminal } from './terminalTypes';
import { terminalInstances } from './terminalRegistry';
import type { CardLayout, CardPanel, CardState } from '../../types';

export function uiFor(term: RegisteredTerminal): CardLayout {
  const panels: CardPanel[] = [];
  let activePanelIndex: number | null = null;

  for (const p of term.panels) {
    const before = panels.length;
    switch (p.kind) {
      case 'runner':
        if (p.askId) break;
        panels.push({
          kind: 'runner',
          scriptName: p.scriptName,
          scriptCommand: p.scriptCommand,
          source: p.source,
          restartIfRunning: p.restartIfRunning,
          sandboxProvider: p.sandbox,
          ...(p.env && { env: p.env }),
          ...(p.private && { private: true }),
          ...(p.shell && { shell: true }),
        });
        break;
      case 'browser':
        if (p.url) panels.push({ kind: 'browser', url: p.url });
        break;
      case 'plan':
        panels.push({ kind: 'plan', planPath: p.planPath });
        break;
      case 'overview':
        panels.push({ kind: 'overview' });
        break;
      case 'newTab':
        break;
    }
    if (panels.length > before && p.id === term.activePanelId) activePanelIndex = panels.length - 1;
  }

  return {
    panels,
    activePanelIndex,
    panelFullWidth: term.panelFullWidth,
    panelSplitRatio: term.panelSplitRatio,
    diffPanelOpen: term.diffPanelOpen,
    tags: term.tags,
  };
}

/** Card ids front first, by when each was last brought forward. */
export function byRecency(states: Record<string, CardState>, ids: string[]): string[] {
  return [...ids].sort((a, b) => (states[b]?.focusedAt ?? 0) - (states[a]?.focusedAt ?? 0));
}

const SYNC_DEBOUNCE_MS = 500;
let installed = false;

/**
 * Keep ouid's copy of every open card current: its layout, its place in the
 * recency order, and that it is gone once closed. Only cards this window has
 * shown are forgotten. Installed once the window has reattached its cards.
 */
export function installCardSync(): void {
  if (installed) return;
  installed = true;
  const sent = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sync = () => {
    timer = null;
    const { order } = useTerminalStore.getState();
    const now = Date.now();
    const seen = new Set<string>();
    order.forEach((ptyId, rank) => {
      const term = terminalInstances.get(ptyId);
      if (!term || term.isRunner) return;
      seen.add(ptyId);
      const ui = uiFor(term);
      const key = JSON.stringify([rank, ui]);
      if (sent.get(ptyId) === key) return;
      sent.set(ptyId, key);
      window.api.cards.setState(ptyId, {
        ui,
        focusedAt: now - rank,
        ...(term.surface === 'chat' && { chat: true }),
      });
    });
    for (const id of sent.keys()) {
      if (seen.has(id)) continue;
      sent.delete(id);
      window.api.cards.setState(id, null);
    }
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(sync, SYNC_DEBOUNCE_MS);
  };
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    sync();
  };
  // A card brought forward is told at once: the window may reload or quit straight after.
  useTerminalStore.subscribe((state, previous) => (state.order !== previous.order ? flush() : schedule()));
  useAppStore.subscribe(schedule);
  window.addEventListener('beforeunload', flush);
  window.addEventListener('pagehide', flush);
}
