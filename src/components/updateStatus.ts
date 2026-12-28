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
      return status.reason
        ? [`Couldn't update Ouijit: ${status.reason}`, { type: 'error', persistent: true }]
        : ["Couldn't check for updates", 'error'];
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

/** A version this copy of the app does not install itself. */
export function listenForAvailableUpdate(): () => void {
  return window.api.onUpdateAvailable(({ version, how, action }) => {
    useProjectStore
      .getState()
      .addToast(how ? `Version ${version} is available. ${how}` : `Version ${version} is available`, {
        type: 'info',
        persistent: true,
        actionLabel: action?.label,
        onAction:
          action &&
          (() =>
            'url' in action ? window.api.openExternal(action.url) : void navigator.clipboard.writeText(action.copy)),
      });
  });
}
