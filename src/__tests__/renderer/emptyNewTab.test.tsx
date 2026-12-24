import { describe, test, expect } from 'vitest';
import { keptPanels, type TerminalPanel } from '../../components/terminal/panelTypes';
import { uiFor } from '../../components/terminal/cardState';
import type { RegisteredTerminal } from '../../components/terminal/terminalTypes';

const page: TerminalPanel = { id: 'page', kind: 'browser', url: 'http://localhost:5173' } as TerminalPanel;
const blank: TerminalPanel = { id: 'blank', kind: 'newTab' };

describe('a new tab left empty', () => {
  test('stays while it is the open tab, is gone once another is or the panels are hidden, and is never saved', () => {
    expect(keptPanels([page, blank], 'blank')).toEqual([page, blank]);
    expect(keptPanels([page, blank], 'page')).toEqual([page]);
    expect(keptPanels([page, blank], null)).toEqual([page]);

    // Open as the app quits: what comes back on relaunch is the page alone, with nothing open.
    const card = { panels: [page, blank], activePanelId: 'blank' } as unknown as RegisteredTerminal;
    expect(uiFor(card)).toMatchObject({
      panels: [{ kind: 'browser', url: 'http://localhost:5173' }],
      activePanelIndex: null,
    });
  });
});
