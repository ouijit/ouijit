import { expect, test, vi } from 'vitest';
import { listenForAvailableUpdate, listenForUpdateStatus } from '../../components/updateStatus';
import { useProjectStore } from '../../stores/projectStore';
import type { UpdateNotice, UpdateStatus } from '../../types';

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
  api.openExternal = vi.fn();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  useProjectStore.setState({ toasts: [] });
  const stop = listenForAvailableUpdate();
  const toast = () => useProjectStore.getState().toasts.at(-1)!;

  push({ version: '1.15.0', how: 'Install it with apt.', action: { label: 'Download', url: 'https://x/a.deb' } });
  expect(toast()).toMatchObject({
    message: 'Version 1.15.0 is available. Install it with apt.',
    actionLabel: 'Download',
  });
  toast().onAction?.();
  expect(window.api.openExternal).toHaveBeenCalledWith('https://x/a.deb');

  push({ version: '1.15.0', how: 'Run this.', action: { label: 'Copy Command', copy: 'curl | sh' } });
  toast().onAction?.();
  expect(writeText).toHaveBeenCalledWith('curl | sh');

  push({ version: '1.15.0', how: 'From the AUR.' });
  expect(toast()).toMatchObject({ actionLabel: undefined, onAction: undefined, persistent: true });
  stop();
  vi.unstubAllGlobals();
});
