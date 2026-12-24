import { create } from 'zustand';
import type { LaunchTimes, OuidFailure } from '../types';

/**
 * Where this window's launch is: waiting for ouid to answer, putting back what
 * ouid kept (projects, terminals, chats), or ready. Each time is ms since the
 * epoch; the app process's own come from main once ouid answers.
 */
export type LaunchPhase = 'connecting' | 'restoring' | 'ready';

export interface LaunchState {
  phase: LaunchPhase;
  /** Whatever the phase, ouid is failing; main says when it stops. */
  failure: OuidFailure | null;
  times: Partial<LaunchTimes> & { rendererStartAt: number; restoringAt?: number; restoredAt?: number };
}

export const useLaunchStore = create<LaunchState>(() => ({
  phase: 'connecting',
  failure: null,
  times: { rendererStartAt: Math.round(performance.timeOrigin) },
}));

export async function connectToOuid(): Promise<void> {
  window.api.onOuidFailed((failure) => useLaunchStore.setState({ failure }));
  const times = await window.api.whenOuidReady();
  useLaunchStore.setState((s) => ({ phase: 'restoring', times: { ...s.times, ...times, restoringAt: Date.now() } }));
}

export function launched(): LaunchState['times'] {
  useLaunchStore.setState((s) => ({ phase: 'ready', times: { ...s.times, restoredAt: Date.now() } }));
  return useLaunchStore.getState().times;
}
