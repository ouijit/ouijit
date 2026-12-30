import { useAppStore } from '../../stores/appStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useWaitingStore, type PendingAsk, type Waiting } from '../../stores/waitingStore';
import { askPlace, askVerb, isActiveSandbox } from '../../types';
import { scriptRisks } from './ScriptPreview';

/** What running a held hook does to its task, in a word. */
export const HOOK_VERB: Record<string, string> = {
  start: 'Start',
  continue: 'Open',
  review: 'Review',
  done: 'Finish',
};

/** Runs what the user picked: an ask in a runner on its terminal, a move's hook with no dialog of its own. */
export function runWaiting(item: Waiting, privately = false): void {
  if (item.kind === 'ask') {
    item.ask.run(privately);
    return;
  }
  useWaitingStore.getState().remove(item.id);
  item.run();
}

export function declineWaiting(item: Waiting): void {
  useWaitingStore.getState().remove(item.id);
  if (item.kind === 'move') item.skip?.();
}

/** Closing a toast leaves its question on the card that asked, or skips it where that card is closed. */
export function closeToast(item: Waiting): void {
  if (item.kind === 'move' && item.cardClosed) declineWaiting(item);
  else useWaitingStore.getState().hideToast(item.id);
}

export function useTaskName(item: Waiting): string | null {
  return useAppStore((s) =>
    item.kind === 'move'
      ? (s.taskCacheByProject[item.projectPath]?.find((t) => t.taskNumber === item.taskNumber)?.name ??
        `T-${item.taskNumber}`)
      : null,
  );
}

export function useMovesOwnTask(item: Waiting): boolean {
  return useTerminalStore((s) => {
    const display = s.displayStates[item.from];
    return item.kind === 'move' && display?.taskId === item.taskNumber && display.projectPath === item.projectPath;
  });
}

export function moveTitle(item: Extract<Waiting, { kind: 'move' }>, taskName: string | null): string {
  return `${HOOK_VERB[item.hookType] ?? 'Move'} ${taskName}`;
}

/** What an ask asks, after the asker's name. */
export function askHeadline(ask: PendingAsk): string {
  if (ask.url) return 'asks to open this page';
  return ask.shell ? 'asks to open a shell' : 'asks to run this';
}

/** Where an item runs and what running it privately keeps back, and what its script was not seen to be. */
export function useWaitingNote(item: Waiting): { note: string | null; risks: string[] } {
  const sandboxed = useTerminalStore((s) => isActiveSandbox(s.displayStates[item.from]?.sandboxProvider));
  if (item.kind === 'move') {
    return { note: item.outsideSandbox ? 'Runs on your computer, outside the sandbox.' : null, risks: [] };
  }
  const { ask } = item;
  if (ask.url) return { note: 'Opens in a preview, outside its sandbox.', risks: [] };
  const what = ask.shell ? `Opens a shell ${askPlace(ask)}` : `Runs ${askPlace(ask)}`;
  return {
    note: [
      sandboxed || ask.sandbox ? `${what}, outside its sandbox.` : `${what}.`,
      ask.runCommand && 'The script runs as it was when asked, even if the file changes.',
      ask.shell
        ? 'Open privately and the agent cannot read it.'
        : 'Run privately and the agent learns only whether it succeeded.',
    ]
      .filter(Boolean)
      .join(' '),
    risks: scriptRisks(ask.file),
  };
}

export interface WaitingAction {
  key: 'decline' | 'private' | 'run';
  label: string;
  act: () => void;
}

/** The answers an item takes, in the order they sit, the last the one it was asked for. */
export function waitingActions(item: Waiting): WaitingAction[] {
  const decline: WaitingAction = {
    key: 'decline',
    label: item.kind === 'ask' ? 'Decline' : 'Skip',
    act: () => declineWaiting(item),
  };
  if (item.kind === 'move') return [decline, { key: 'run', label: 'Run', act: () => runWaiting(item) }];
  const verb = askVerb(item.ask);
  return [
    decline,
    ...(item.ask.url
      ? []
      : [{ key: 'private' as const, label: `${verb} privately`, act: () => runWaiting(item, true) }]),
    { key: 'run', label: verb, act: () => runWaiting(item) },
  ];
}
