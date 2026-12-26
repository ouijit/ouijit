import { useProjectStore } from '../stores/projectStore';
import type { UpdateStatus } from '../types';

const cancel = { actionLabel: 'Cancel', onAction: () => void window.api.cancelUpdate() };

function toastFor(status: UpdateStatus): Parameters<ReturnType<typeof useProjectStore.getState>['addToast']> | null {
  switch (status.kind) {
    case 'checking':
      return ['Checking for updates…', { persistent: true }];
    case 'downloading':
      return [
        status.version ? `Downloading ${status.version}…` : 'Downloading the update…',
        { persistent: true, ...cancel },
      ];
    case 'up-to-date':
      return ["You're up to date"];
    case 'failed':
      return ["Couldn't check for updates", 'error'];
    case 'install-failed':
      return ["Couldn't install the update. Check for updates to try again.", { type: 'error', persistent: true }];
    case 'restart-waiting':
      return [
        status.chats === 1 ? 'Restarting when the chat finishes' : `Restarting when ${status.chats} chats finish`,
        { persistent: true, ...cancel },
      ];
    case 'done':
      return null;
  }
}

/** What a check for updates is doing, as one toast that each step replaces. */
export function listenForUpdateStatus(): () => void {
  let shown: string | null = null;
  return window.api.onUpdateStatus((status) => {
    const store = useProjectStore.getState();
    if (shown) store.removeToast(shown);
    const toast = toastFor(status);
    shown = toast ? store.addToast(...toast) : null;
  });
}

/** App update available (Linux — macOS uses native Squirrel dialog) */
export function listenForAvailableUpdate(): () => void {
  return window.api.onUpdateAvailable((info) => {
    useProjectStore.getState().addToast(`Version ${info.version} is available`, {
      type: 'info',
      persistent: true,
      actionLabel: 'Download',
      onAction: () => window.api.openExternal(info.url),
    });
  });
}
