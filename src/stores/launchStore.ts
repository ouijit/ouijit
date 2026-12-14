import { create } from 'zustand';
import type { LaunchTimes } from '../types';

/**
 * Where this window's launch is: waiting for ouid to answer, putting back what
 * ouid kept (projects, terminals, chats), or ready. Each time is ms since the
 * epoch; the app process's own come from main once ouid answers.
 */
export type LaunchPhase = 'connecting' | 'restoring' | 'ready';

export interface LaunchState {
  phase: LaunchPhase;
  times: Partial<LaunchTimes> & { rendererStartAt: number; restoredAt?: number };
}

export const useLaunchStore = create<LaunchState>(() => ({
  phase: 'connecting',
  times: { rendererStartAt: Math.round(performance.timeOrigin) },
}));

export async function connectToOuid(): Promise<void> {
  const times = await window.api.whenOuidReady();
  useLaunchStore.setState((s) => ({ phase: 'restoring', times: { ...s.times, ...times } }));
}

export function launched(): LaunchState['times'] {
  useLaunchStore.setState((s) => ({ phase: 'ready', times: { ...s.times, restoredAt: Date.now() } }));
  return useLaunchStore.getState().times;
}
