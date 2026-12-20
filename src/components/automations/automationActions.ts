import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import type { RunView } from '../../automations/types';

export function openAutomation(folder: string): void {
  useAppStore.getState().select({ kind: 'automation', folder, run: null });
}

/** A run's transcript; opening one that needs the user is what takes it out of Inbox. */
export function openRun(folder: string, run: Pick<RunView, 'id' | 'outcome' | 'opened'>): void {
  useAppStore.getState().select({ kind: 'automation', folder, run: run.id });
  if (run.outcome === 'needs' && !run.opened) void window.api.automations.openRun(folder, run.id).catch(() => {});
}

export async function attempt(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
  }
}
