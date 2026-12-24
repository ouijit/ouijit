import { expect, test, vi } from 'vitest';
import { listenForUpdateStatus } from '../../components/updateStatus';
import { useProjectStore } from '../../stores/projectStore';
import type { UpdateStatus } from '../../types';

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
  stop();
});
