import { create } from 'zustand';
import type { MachineInfo } from '../types';
import { onResync } from '../services/serverResync';

interface MachineState {
  machines: MachineInfo[];
  setMachines: (machines: MachineInfo[]) => void;
  /** Bumped by "Add machine…", for Settings › Machines to focus its Host field. */
  addRequested: number;
  requestAdd: () => void;
  /** The machine whose sheet is open, by host. */
  sheet: string | null;
  openSheet: (host: string | null) => void;
}

export const useMachineStore = create<MachineState>((set) => ({
  machines: [],
  setMachines: (machines) => set({ machines }),
  addRequested: 0,
  requestAdd: () => set((state) => ({ addRequested: state.addRequested + 1 })),
  sheet: null,
  openSheet: (host) => set({ sheet: host }),
}));

/** The machine a path is on, by its `ssh://<host>` prefix; null for this computer. */
export function machineHostOf(path: string | null | undefined): string | null {
  return /^ssh:\/\/([^/]+)/.exec(path ?? '')?.[1] ?? null;
}

export function machineOf(path: string | null | undefined, machines: MachineInfo[]): MachineInfo | undefined {
  const host = machineHostOf(path);
  return host ? machines.find((machine) => machine.host === host) : undefined;
}

/** A version without its build stamp, which only tells two builds of one release apart. */
export function releaseOf(version: string): string {
  return version.split('+')[0];
}

/** Whether what is at `path` can be worked with now: always here, on another machine only while it is connected. */
export function reachable(path: string | null | undefined, machines: MachineInfo[]): boolean {
  return !machineHostOf(path) || machineOf(path, machines)?.status === 'connected';
}

export function useReachable(path: string | null | undefined): boolean {
  return useMachineStore((state) => reachable(path, state.machines));
}

/** Keeps the store current; a machine that connects brings its projects, terminals and chats. */
export function listenForMachines(onConnected: () => void): () => void {
  const apply = (machines: MachineInfo[]) => {
    const before = new Set(
      useMachineStore
        .getState()
        .machines.filter((machine) => machine.status === 'connected')
        .map((machine) => machine.host),
    );
    useMachineStore.getState().setMachines(machines);
    if (machines.some((machine) => machine.status === 'connected' && !before.has(machine.host))) onConnected();
  };
  const list = async () => apply(await window.api.machines.list());
  void list().catch(() => {});
  const offResync = onResync(list);
  const offChanged = window.api.machines.onChanged(apply);
  return () => {
    offResync();
    offChanged();
  };
}
