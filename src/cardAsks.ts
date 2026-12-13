import { cliAskRunRequest, cliPanelRequest } from './cliPanels';
import { answerWithin, hold, startedAs } from './decisions';
import { getLogger } from './logger';
import type { AskAnswer, AskRun } from './types';

const cardAsksLog = getLogger().scope('cardAsks');

/** How long `--wait` holds the asker's call before answering with where the ask stands. */
export const ASK_WAIT_MS = 10 * 60_000;

/** At once, or with `--wait` once it is declined, ended or opened. */
export function answerFor(id: string, ask: AskRun): Promise<AskAnswer> {
  return answerWithin(id, ask.wait ? ASK_WAIT_MS : 0);
}

/**
 * A command an agent asks to run outside its sandbox. It waits here for the
 * user; approved, it runs beside the card that asked, which only the window
 * can start, and the window reports its end.
 */
export function holdCardAsk(
  from: string,
  ask: AskRun,
  message: string | undefined,
  onSettled: (answer: AskAnswer, quiet: boolean) => void,
  sandboxed = false,
): string {
  const id = hold(
    { kind: 'ask', from, ask, ...(message && { message }), ...(sandboxed && { sandboxed }) },
    async (choice) => {
      if (choice.kind === 'decline') return;
      const ran = await cliAskRunRequest({ askId: id, fromPtyId: from, ask, privately: !!choice.privately });
      if (!ran.ok) cardAsksLog.warn('approved ask did not run', { from, error: ran.error });
      if (ran.started !== 'running') startedAs(id, ran.ok && ran.started === 'opened' ? 'opened' : 'declined');
    },
    onSettled,
  );
  return id;
}

/** A page a sandboxed agent asks to open in a preview, which could reach anything the host can. */
export function holdOpen(from: string, onto: string, url: string, cwd: string, message: string | undefined): void {
  const id = hold(
    { kind: 'ask', from, ask: { command: url, cwd, url }, ...(message && { message }) },
    async (choice) => {
      if (choice.kind === 'decline') return;
      const opened = await cliPanelRequest({ ptyId: onto, action: 'add', kind: 'browser', value: url });
      if (!opened.ok) cardAsksLog.warn('approved preview did not open', { from, error: opened.error });
      startedAs(id, opened.ok ? 'opened' : 'declined');
    },
  );
}
