import { useAppStore } from '../stores/appStore';
import { useLaunchStore } from '../stores/launchStore';
import { useProjectStore } from '../stores/projectStore';
import { useTerminalStore } from '../stores/terminalStore';
import type { UpdateAction, UpdateStatus } from '../types';
import { addProjectTerminal } from './terminal/terminalActions';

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

async function openTerminal({ run, cwd }: { run: string; cwd: string }): Promise<boolean> {
  const { phase, failure } = useLaunchStore.getState();
  // ouid runs the terminals, and an update may be what gets it answering again.
  if (phase === 'connecting' || failure) return false;
  const label = 'Install Ouijit';
  const config = { name: label, command: run, source: 'custom' as const, priority: 0 };
  if (!(await addProjectTerminal(cwd, config, { label, sandbox: 'none' }))) return false;
  const [front] = useTerminalStore.getState().order;
  return !!front && useAppStore.getState().showTerminal(front);
}

async function runInTerminal(command: { run: string; cwd: string }): Promise<void> {
  if (await openTerminal(command)) return;
  await navigator.clipboard.writeText(command.run);
  useProjectStore.getState().addToast('Install command copied. Paste it into a terminal to run it.', 'info');
}

function act(action: UpdateAction): void {
  if ('url' in action) void window.api.openExternal(action.url);
  else if ('copy' in action) void navigator.clipboard.writeText(action.copy);
  else void runInTerminal(action);
}

/** A version this copy of the app does not install itself. */
export function listenForAvailableUpdate(): () => void {
  const stopRuns = window.api.onUpdateRun((command) => void runInTerminal(command));
  const stopNotices = window.api.onUpdateAvailable(({ version, how, action }) => {
    useProjectStore
      .getState()
      .addToast(how ? `Version ${version} is available. ${how}` : `Version ${version} is available`, {
        type: 'info',
        persistent: true,
        actionLabel: action.label,
        onAction: () => act(action),
      });
  });
  return () => {
    stopRuns();
    stopNotices();
  };
}
