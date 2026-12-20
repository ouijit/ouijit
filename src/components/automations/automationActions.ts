import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import type { RunView } from '../../automations/types';

export function openAutomation(folder: string): void {
  useAppStore.getState().select({ kind: 'automation', folder, run: null });
}

export function openRun(folder: string, run: Pick<RunView, 'id'>): void {
  useAppStore.getState().select({ kind: 'automation', folder, run: run.id });
}

export async function attempt(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
  }
}
