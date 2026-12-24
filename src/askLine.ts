import type { AskState } from './ask';

/** SIGHUP, SIGINT, SIGKILL and SIGTERM, as a shell reports a command they ended. */
const STOPPED_BY_SIGNAL = new Set([129, 130, 137, 143]);

export type AskPhase =
  | 'pending'
  | 'unanswered'
  | 'declined'
  | 'opened'
  | 'running'
  | 'in-tab'
  | 'unfinished'
  | 'ran'
  | 'failed'
  | 'stopped';

export interface AskSubject {
  command: string;
  scriptName?: string;
  url?: string;
  shell?: boolean;
}

/** What an ask is called from the moment it is asked until long after: the script's name, else the command. */
export function askName(ask: AskSubject): string {
  return (ask.url ?? ask.scriptName ?? ask.command).trim().split('\n')[0];
}

export function endedPhase(exitCode: number | null | undefined, stopped = false): AskPhase {
  if (stopped || exitCode == null || STOPPED_BY_SIGNAL.has(exitCode)) return 'stopped';
  return exitCode === 0 ? 'ran' : 'failed';
}

/**
 * Where an ask stands. `live` is whether this process still holds it: a pending
 * or running one from before a restart will never move on.
 */
export function askPhase(
  state: AskState,
  exitCode: number | null | undefined,
  live: boolean,
  stopped = false,
): AskPhase {
  switch (state) {
    case 'pending':
      return live ? 'pending' : 'unanswered';
    case 'running':
      return live ? 'running' : 'unfinished';
    case 'exited':
      return endedPhase(exitCode, stopped);
    default:
      return state;
  }
}

export function askLineText(phase: AskPhase, ask: AskSubject): string {
  const name = askName(ask);
  switch (phase) {
    case 'pending':
    case 'unanswered':
      return ask.url ? `Asked to open ${name}` : ask.shell ? 'Asked to open a shell' : `Asked to run ${name}`;
    case 'declined':
      return `Declined ${name}`;
    case 'opened':
      return ask.shell ? 'Opened a shell' : `Opened ${name}`;
    case 'running':
      return `Running ${name}`;
    case 'in-tab':
      return `Running ${name} in a tab`;
    case 'ran':
      return `Ran ${name}`;
    case 'failed':
      return `${name} failed`;
    case 'unfinished':
    case 'stopped':
      return `Stopped ${name}`;
  }
}
