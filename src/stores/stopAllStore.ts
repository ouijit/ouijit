import { create } from 'zustand';

/** Stands for this computer where a host is expected. */
export const THIS_MACHINE = '';

interface StopAllState {
  /** Which machine's sessions the open sheet would stop: a host, `THIS_MACHINE`, null for every machine, undefined when closed. */
  target: string | null | undefined;
  open: (host?: string | null) => void;
  close: () => void;
}

export const useStopAllStore = create<StopAllState>((set) => ({
  target: undefined,
  open: (host = null) => set({ target: host }),
  close: () => set({ target: undefined }),
}));
