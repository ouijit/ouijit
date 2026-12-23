// Ouijit opencode plugin - reports session status to the terminal and adds
// the Ouijit CLI reference to the system prompt. Auto-installed; safe to
// delete (Ouijit recreates it).

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

type OuijitStatus = 'thinking' | 'ready';

const OUIJIT_SETTLED = new Set([
  'session.execution.succeeded',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.deleted',
]);

interface OuijitEvent {
  type: string;
  data?: { sessionID?: string };
  properties?: { status?: { type?: string } };
}

interface OuijitV2Context {
  event: { subscribe(options: { signal: AbortSignal }): AsyncIterable<OuijitEvent> };
  session: {
    hook(name: 'context', callback: (event: { system: { type: 'text'; text: string }[] }) => void): Promise<unknown>;
  };
}

function statusReporter() {
  const hookBin = process.env.OUIJIT_HOOK_BIN;
  if (!hookBin) return undefined;
  let last: OuijitStatus | null = null;
  return (status: OuijitStatus) => {
    if (status === last) return;
    last = status;
    execFile(hookBin, ['status', `status=${status}`], () => {});
  };
}

function readInstructions(): string | undefined {
  const file = process.env.OUIJIT_REFERENCE_FILE;
  if (!file) return undefined;
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

export default {
  id: 'ouijit',

  // opencode 2. The wrapper starts it with --standalone, so this runs in a
  // server private to the terminal and every session here is the terminal's.
  async setup(ctx: OuijitV2Context) {
    const instructions = readInstructions();
    if (instructions) {
      await ctx.session.hook('context', (event) => {
        event.system.push({ type: 'text', text: instructions });
      });
    }

    const report = statusReporter();
    if (!report) return;
    const running = new Set<string>();
    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
        const sessionID = event.data?.sessionID;
        if (!sessionID) continue;
        if (event.type === 'session.execution.started') running.add(sessionID);
        else if (OUIJIT_SETTLED.has(event.type)) running.delete(sessionID);
        else continue;
        report(running.size > 0 ? 'thinking' : 'ready');
      }
    })().catch(() => {});
    return () => controller.abort();
  },

  // opencode 1, which takes the CLI reference from config instructions.
  async server() {
    const report = statusReporter();
    if (!report) return {};
    return {
      // status.type is 'busy' | 'retry' | 'idle'.
      event: async ({ event }: { event: OuijitEvent }) => {
        if (event?.type !== 'session.status') return;
        report(event.properties?.status?.type === 'idle' ? 'ready' : 'thinking');
      },
    };
  },
};
