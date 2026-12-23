import type { Ouid } from '../harness/ouid';

export interface MachineInfo {
  host: string;
  enabled: boolean;
  added: boolean;
  status: string | null;
  detail?: string;
  version?: string;
  installs?: string;
  update?: { from: string; to: string };
  linger?: string;
  noSandbox?: string;
  forwardAgent: boolean;
  startAtBoot: boolean;
  name: string;
  target: string;
  adding?: {
    step: string;
    error?: { reason: string; hint: string; login: boolean };
    consent?: Array<{ what: string; where: string; size?: string }>;
  };
  system?: string;
  identity?: { was: string; now: string };
  agents?: Array<{ agent: string; version?: string; installed: boolean; loggedIn?: boolean }>;
  lingerChecked?: number;
  updatingTo?: string;
  home?: string;
}

export function machine(ouid: () => Ouid, host: string): () => Promise<MachineInfo | undefined> {
  return async () => (await ouid().call<MachineInfo[]>('machines:list')).find((m) => m.host === host);
}

export async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string, ms = 45_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
