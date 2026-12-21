import { create } from 'zustand';
import type { AutomationSummary } from '../automations/types';
import { onResync } from '../services/serverResync';

interface AutomationStore {
  /** Every automation on every connected machine, by name. */
  automations: AutomationSummary[];
  loaded: boolean;
  /** A URL's secret, by folder, from the answer that made it: shown on its page until it's left. */
  secrets: Record<string, string>;
  set: (automations: AutomationSummary[]) => void;
}

export const useAutomationStore = create<AutomationStore>()((set) => ({
  automations: [],
  loaded: false,
  secrets: {},
  set: (automations) => set({ automations, loaded: true }),
}));

export async function refreshAutomations(): Promise<void> {
  useAutomationStore.getState().set(await window.api.automations.list());
}

let listening = false;

export function listenForAutomations(): void {
  if (listening) return;
  listening = true;
  window.api.automations.onChanged(() => void refreshAutomations().catch(() => {}));
  onResync(refreshAutomations);
  void refreshAutomations().catch(() => {});
}

export const isStopped = (a: Pick<AutomationSummary, 'state'>) => a.state === 'paused' || a.state === 'failed';
export const isFailing = (a: Pick<AutomationSummary, 'state'>) => a.state === 'degraded' || a.state === 'failed';
export const waitsOnYou = (a: AutomationSummary) => a.waitingOn !== null;
// Not needsYou: a machine still on an older build counts a run that reported it needed you, which only that build could clear.
export const inInbox = (a: AutomationSummary) => a.waitingOn !== null || a.failingUnseen;

export function keepSecret(folder: string, secret: string | undefined): void {
  if (secret) useAutomationStore.setState((s) => ({ secrets: { ...s.secrets, [folder]: secret } }));
}

export function forgetSecret(folder: string): void {
  useAutomationStore.setState((s) => {
    const { [folder]: _shown, ...secrets } = s.secrets;
    return { secrets };
  });
}
