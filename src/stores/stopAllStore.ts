import { create } from 'zustand';

interface StopAllState {
  /** Which machine's sessions the open sheet would stop: null for every machine, undefined when closed. */
  target: string | null | undefined;
  open: (host?: string | null) => void;
  close: () => void;
}

export const useStopAllStore = create<StopAllState>((set) => ({
  target: undefined,
  open: (host = null) => set({ target: host }),
  close: () => set({ target: undefined }),
}));
