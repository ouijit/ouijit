import { describe, test, expect, vi, beforeEach } from 'vitest';

import { registerPtyHandlers } from '../ipc/handlers/pty';
import { _resetIpcForTesting, invoke, send } from '../ipc/helpers';

const hostSpawn = vi.fn(async () => ({ success: true, ptyId: 'pty-host' }));
const hostReconnect = vi.fn(() => ({ success: true }));
const hostGetActiveSessions = vi.fn(() => [{ ptyId: 'pty-host', projectPath: '/p', command: '', label: 'host' }]);
const writeToPty = vi.fn();
const resizePty = vi.fn();
const killPty = vi.fn();
const setPtyLabel = vi.fn();
vi.mock('../ptyManager', () => ({
  spawnPty: (...a: unknown[]) => hostSpawn(...(a as [])),
  reconnectPty: (...a: unknown[]) => hostReconnect(...(a as [])),
  getActiveSessions: () => hostGetActiveSessions(),
  writeToPty: (...a: unknown[]) => writeToPty(...(a as [])),
  resizePty: (...a: unknown[]) => resizePty(...(a as [])),
  killPty: (...a: unknown[]) => killPty(...(a as [])),
  setPtyLabel: (...a: unknown[]) => setPtyLabel(...(a as [])),
}));

beforeEach(() => {
  vi.clearAllMocks();
  _resetIpcForTesting();
  registerPtyHandlers();
});

describe('pty provider dispatch', () => {
  test('the window asks for a placement, and the spawn gets the sandbox it resolves to', async () => {
    const result = await invoke('pty:spawn', [{ cwd: '/p' }]);
    expect(result).toEqual({ success: true, ptyId: 'pty-host' });
    expect(hostSpawn).toHaveBeenLastCalledWith({ cwd: '/p' }, null);

    await invoke('pty:spawn', [{ cwd: '/p', projectPath: '/proj', sandbox: 'nono' }]);
    expect(hostSpawn).toHaveBeenLastCalledWith(
      { cwd: '/p', projectPath: '/proj' },
      {
        provider: 'nono',
        settings: '/proj',
      },
    );

    // A sandbox the main process resolved earlier, such as Chat's, comes back as it was.
    const chats = { provider: 'nono', settings: '/chat' };
    await invoke('pty:spawn', [{ cwd: '/p', projectPath: '/proj', sandbox: chats }]);
    expect(hostSpawn).toHaveBeenLastCalledWith({ cwd: '/p', projectPath: '/proj' }, chats);
  });

  test('per-ptyId ops and active sessions go to the host pty manager', async () => {
    send('pty:write', ['pty-host', 'x']);
    expect(writeToPty).toHaveBeenCalledWith('pty-host', 'x');

    send('pty:resize', ['pty-host', 80, 24]);
    expect(resizePty).toHaveBeenCalledWith('pty-host', 80, 24);

    send('pty:kill', ['pty-host']);
    expect(killPty).toHaveBeenCalledWith('pty-host');

    send('pty:set-label', ['pty-host', 'renamed']);
    expect(setPtyLabel).toHaveBeenCalledWith('pty-host', 'renamed');

    await invoke('pty:reconnect', ['pty-host']);
    expect(hostReconnect).toHaveBeenCalledWith('pty-host');

    const sessions = (await invoke('pty:get-active-sessions', [])) as Array<{ ptyId: string }>;
    expect(sessions.map((s) => s.ptyId)).toEqual(['pty-host']);
  });
});
