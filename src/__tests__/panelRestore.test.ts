import { describe, test, expect, vi } from 'vitest';

import { applyInitialUiState } from '../components/terminal/terminalActions';
import type { OuijitTerminal } from '../components/terminal/terminalReact';
import type { TerminalPanel } from '../components/terminal/panelTypes';
import type { CardLayout } from '../types';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

vi.mock('../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
}));

function makeFakeTerm() {
  const term = {
    defaultDiffMode: 'uncommitted' as const,
    panelFullWidth: true,
    panels: [] as TerminalPanel[],
    activePanelId: null as string | null,
    syncPanels: vi.fn(),
    setTags: vi.fn(),
  };
  return term as unknown as OuijitTerminal & typeof term;
}

describe('applyInitialUiState', () => {
  test('restores the new multi-panel shape and the active index', async () => {
    const term = makeFakeTerm();
    const ui: CardLayout = {
      panels: [
        { kind: 'runner', scriptName: 'dev', scriptCommand: 'npm run dev' },
        { kind: 'plan', planPath: '/plan.md' },
        { kind: 'runner', scriptName: 'test', scriptCommand: 'npm test', sandboxProvider: 'nono' },
        { kind: 'overview' },
      ],
      activePanelIndex: 1,
      panelFullWidth: false,
    };

    await applyInitialUiState(term, ui);

    expect(term.panels.map((p) => p.kind)).toEqual(['runner', 'plan', 'runner', 'overview']);
    // Runners are restored idle (never auto-respawned), each in the sandbox it was started in.
    expect(term.panels[0]).toMatchObject({ kind: 'runner', status: 'idle', scriptCommand: 'npm run dev' });
    expect(term.panels[0]).not.toHaveProperty('sandbox');
    expect(term.panels[2]).toMatchObject({ scriptCommand: 'npm test', sandbox: 'nono' });
    expect(term.activePanelId).toBe(term.panels[1].id);
    expect(term.panelFullWidth).toBe(false);
    expect(term.syncPanels).toHaveBeenCalled();
  });
});
