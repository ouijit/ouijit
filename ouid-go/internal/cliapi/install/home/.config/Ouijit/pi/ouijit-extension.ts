// Ouijit Pi extension — bridges Pi turn events to the per-terminal
// status indicator. Auto-installed; safe to delete (Ouijit recreates it).
// No-ops when OUIJIT_HOOK_BIN is unset, so it's harmless outside Ouijit.

type OuijitStatus = 'thinking' | 'ready';

interface OuijitPiApi {
  on(event: string, handler: () => void): void;
  exec(command: string, args: string[], options?: { timeout?: number }): Promise<unknown>;
}

export default async (pi: OuijitPiApi) => {
  const hookBin = process.env.OUIJIT_HOOK_BIN;
  if (!hookBin) return;

  const ping = (status: OuijitStatus) => {
    pi.exec(hookBin, ['status', `status=${status}`], { timeout: 2000 }).catch(() => {});
  };

  pi.on('agent_start', () => ping('thinking'));
  pi.on('agent_end', () => ping('ready'));
};
