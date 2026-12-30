import { create } from 'zustand';
import type { AskRun, HookType } from '../types';

/** A request to run something on the host. It is decided once: run, or declined. */
export interface PendingAsk extends AskRun {
  askId: string;
  message?: string;
  /** Asked from a sandbox, rather than from an agent already on the host. Terminals' asks go by their card. */
  outsideSandbox?: boolean;
  /** Privately, the agent is told how it ended but not what it printed. */
  run: (privately?: boolean) => void;
  decline: () => void;
}

/**
 * What an agent left for the user to decide: a command it asks to run on the
 * host, or a task move whose hook would have opened a dialog over whatever the
 * user was doing.
 */
export type Waiting = { id: number; from: string; at: number; toastHidden?: boolean } & (
  | { kind: 'ask'; ask: PendingAsk }
  | {
      kind: 'move';
      projectPath: string;
      taskNumber: number;
      hookType: HookType;
      /** The hook's name and command, as it will run. A chat hook's command may be empty beside its message. */
      hookName: string;
      command: string;
      message?: string;
      /** The hook runs on the host though the agent that moved the task is sandboxed. */
      outsideSandbox: boolean;
      run: () => void;
      /** What skipping the hook leaves to do. */
      skip?: () => void;
      /** The card that asked is closed, so once its toast is too there is nowhere left to answer. */
      cardClosed?: boolean;
    }
);

type Unstamped<W> = W extends Waiting ? Omit<W, 'id' | 'at' | 'toastHidden'> : never;
type NewWaiting = Unstamped<Waiting>;

interface WaitingStore {
  items: Waiting[];
  /** Terminals with a card on screen, by how many: what they leave shows there rather than as a toast. */
  shownOn: Record<string, number>;
  add: (item: NewWaiting) => number;
  /** Take an item off the queue. An ask not yet run is declined. */
  remove: (id: number) => void;
  hideToast: (id: number) => void;
  /** The card `from` is closed: moves waiting on it go back to a toast. */
  cardClosed: (from: string) => void;
  cardMounted: (ptyId: string) => () => void;
}

let nextId = 1;

export const useWaitingStore = create<WaitingStore>()((set, get) => ({
  items: [],
  shownOn: {},
  add: (item) => {
    const id = nextId++;
    set({ items: [...get().items, { ...item, id, at: Date.now() } as Waiting] });
    return id;
  },
  remove: (id) => {
    const item = get().items.find((i) => i.id === id);
    if (!item) return;
    if (item.kind === 'ask') item.ask.decline();
    set({ items: get().items.filter((i) => i.id !== id) });
  },
  hideToast: (id) => set({ items: get().items.map((i) => (i.id === id ? { ...i, toastHidden: true } : i)) }),
  cardClosed: (from) => {
    if (!get().items.some((i) => i.kind === 'move' && i.from === from)) return;
    set({
      items: get().items.map((i) =>
        i.kind === 'move' && i.from === from ? { ...i, toastHidden: false, cardClosed: true } : i,
      ),
    });
  },
  cardMounted: (ptyId) => {
    const count = (delta: number) => {
      const { [ptyId]: was = 0, ...rest } = get().shownOn;
      set({ shownOn: was + delta > 0 ? { ...rest, [ptyId]: was + delta } : rest });
    };
    count(1);
    return () => count(-1);
  },
}));

/** Terminals whose agent is waiting on an answer to an ask. */
export function askingFrom(items: Waiting[]): string[] {
  return items.flatMap((i) => (i.kind === 'ask' ? [i.from] : []));
}
