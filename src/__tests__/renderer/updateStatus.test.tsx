import { expect, test, vi } from 'vitest';
import { listenForAvailableUpdate, listenForUpdateStatus } from '../../components/updateStatus';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import { useAppStore } from '../../stores/appStore';
import { useLaunchStore } from '../../stores/launchStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore } from '../../stores/terminalStore';
import type { UpdateNotice, UpdateStatus } from '../../types';

vi.mock('../../components/terminal/terminalActions', () => ({ addProjectTerminal: vi.fn().mockResolvedValue(true) }));

test('a check for updates shows as one toast that each step replaces, and the download or the wait on chats after it can be cancelled from it', () => {
  let push: (status: UpdateStatus) => void = () => {};
  const api = window.api as unknown as Record<string, unknown>;
  api.onUpdateStatus = vi.fn((callback: (status: UpdateStatus) => void) => {
    push = callback;
    return () => {};
  });
  api.cancelUpdate = vi.fn().mockResolvedValue(undefined);
  useProjectStore.setState({ toasts: [] });
  const stop = listenForUpdateStatus();
  const shown = () => useProjectStore.getState().toasts.map((toast) => toast.message);

  push({ kind: 'checking' });
  expect(shown()).toEqual(['Checking for updates…']);
  push({ kind: 'downloading', version: '1.14.0-beta.9' });
  expect(shown()).toEqual(['Downloading 1.14.0-beta.9…']);
  useProjectStore.getState().toasts[0].onAction?.();
  expect(window.api.cancelUpdate).toHaveBeenCalledTimes(1);
  push({ kind: 'done' });
  expect(shown()).toEqual([]);

  push({ kind: 'restart-waiting', chats: 2 });
  expect(shown()).toEqual(['Restarting when 2 chats finish']);
  useProjectStore.getState().toasts[0].onAction?.();
  expect(window.api.cancelUpdate).toHaveBeenCalledTimes(2);
  push({ kind: 'up-to-date' });
  expect(shown()).toEqual(["You're up to date"]);
  push({ kind: 'failed', reason: 'it needs 900 MB free in /home/me' });
  expect(shown()).toEqual(["Couldn't update Ouijit: it needs 900 MB free in /home/me"]);
  stop();
});

test('a version this copy does not install itself says how to get it, and its button does the first step', async () => {
  let push: (notice: UpdateNotice) => void = () => {};
  const api = window.api as unknown as Record<string, unknown>;
  api.onUpdateAvailable = vi.fn((callback: (notice: UpdateNotice) => void) => {
    push = callback;
    return () => {};
  });
  let chosenInDialog: (command: { run: string; cwd: string }) => void = () => {};
  api.onUpdateRun = vi.fn((callback: typeof chosenInDialog) => {
    chosenInDialog = callback;
    return () => {};
  });
  api.openExternal = vi.fn();
  useAppStore.setState({ showTerminal: vi.fn().mockReturnValue(true) });
  useTerminalStore.setState({ order: ['pty-1'] });
  useLaunchStore.setState({ phase: 'ready' });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  useProjectStore.setState({ toasts: [] });
  const stop = listenForAvailableUpdate();
  const toast = () => useProjectStore.getState().toasts.at(-1)!;

  push({ version: '1.15.0', how: 'Get it there.', action: { label: 'Download', url: 'https://x/v1.15.0' } });
  expect(toast()).toMatchObject({
    message: 'Version 1.15.0 is available. Get it there.',
    actionLabel: 'Download',
  });
  toast().onAction?.();
  expect(window.api.openExternal).toHaveBeenCalledWith('https://x/v1.15.0');

  push({ version: '1.15.0', how: 'Run this.', action: { label: 'Copy Command', copy: 'curl | sh' } });
  toast().onAction?.();
  expect(writeText).toHaveBeenCalledWith('curl | sh');

  const command = { run: 'curl | sh', cwd: '/home/me' };
  push({ version: '1.15.0', how: 'The package has ended.', action: { label: 'Install', ...command } });
  toast().onAction?.();
  await vi.waitFor(() => expect(useAppStore.getState().showTerminal).toHaveBeenCalledWith('pty-1'));
  chosenInDialog(command);
  await vi.waitFor(() => expect(addProjectTerminal).toHaveBeenCalledTimes(2));
  for (const [cwd, config, options] of vi.mocked(addProjectTerminal).mock.calls) {
    expect(cwd).toBe('/home/me');
    expect(config?.command).toBe('curl | sh');
    expect(options?.sandbox).toBe('none');
  }

  writeText.mockClear();
  vi.mocked(addProjectTerminal).mockResolvedValue(false);
  toast().onAction?.();
  await vi.waitFor(() => expect(toast().message).toMatch(/Install command copied/));
  expect(writeText).toHaveBeenCalledWith('curl | sh');
  stop();
  vi.unstubAllGlobals();
});
