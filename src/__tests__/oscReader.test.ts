import { describe, test, expect, vi } from 'vitest';

import { oscReader } from '../components/terminal/osc133';
import { runnerPanelHandlers } from '../components/terminal/terminalActions';
import type { RegisteredTerminal } from '../components/terminal/terminalTypes';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

vi.mock('../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
}));

describe('reading a terminal’s exit codes and titles', () => {
  test('finds each sequence wherever a read splits it, and takes only plausible codes', () => {
    const read = oscReader();
    expect(read('output\x1b]133;D;0\x07more\x1b]0;vim\x07')).toEqual({ exitCodes: [0], titles: ['vim'] });
    expect(read('build failed\x1b]133;D;')).toEqual({ exitCodes: [], titles: [] });
    expect(read('1\x07')).toEqual({ exitCodes: [1], titles: [] });
    expect(read('\x1b')).toEqual({ exitCodes: [], titles: [] });
    expect(read(']0;npm run dev\x07\x1b]133;D;2\x1b')).toEqual({ exitCodes: [], titles: ['npm run dev'] });
    expect(read('\\')).toEqual({ exitCodes: [2], titles: [] });
    expect(read('\x1b]133;D;99999\x07\x1b]133;D;-1\x07')).toEqual({ exitCodes: [-1], titles: [] });

    // Other escapes and finished sequences are not held over to the next read.
    expect(read('\x1b[K\x1b]7;file:///tmp\x07')).toEqual({ exitCodes: [], titles: [] });
    expect(read('133;D;5\x07')).toEqual({ exitCodes: [], titles: [] });

    // Output that never finishes a sequence is let go of rather than kept.
    read('\x1b]0;' + 'x'.repeat(5000));
    expect(read('\x07\x1b]133;D;3\x07')).toEqual({ exitCodes: [3], titles: [] });
  });

  test('a runner panel ends with the last code its shell reports, though a read splits it', () => {
    const panel = { id: 'panel-1', kind: 'runner', command: null, status: 'running', exitCode: undefined };
    const updatePanel = vi.fn((_id: string, patch: Record<string, unknown>) => Object.assign(panel, patch));
    const card = { panels: [panel], updatePanel } as unknown as RegisteredTerminal;
    const { onData } = runnerPanelHandlers(card, 'panel-1');

    onData('\x1b]0;npm test\x07running\x1b]133;D;0\x07again\x1b]133;D;');
    expect(panel).toMatchObject({ command: 'npm test', status: 'success', exitCode: 0 });
    onData('2\x07');
    expect(panel).toMatchObject({ status: 'error', exitCode: 2 });
    updatePanel.mockClear();
    onData('\x1b]133;D;2\x07');
    expect(updatePanel).not.toHaveBeenCalled();
  });
});
