import { getLogger } from '../logger';
import { chatHost } from './host';
import { tellConversation } from './wake';
import type { WakeNote } from './model';
import type { AskAnswer, AskRun } from '../types';

const decisionLog = getLogger().scope('chat:decisions');

/**
 * A chat that asked without `--wait` is told how its ask went; with it, the
 * answer to its call told it already, and a terminal reads it with `ask get`.
 */
export function tellAsker(
  from: string,
  ask: AskRun,
  message: string | undefined,
): (answer: AskAnswer, quiet: boolean) => void {
  return (answer, quiet) => {
    if (ask.wait || quiet || (!chatHost.isLive(from) && chatHost.roleOf(from) !== 'home')) return;
    tellConversation(from, describeOutcome(ask.command, answer), outcomeNote(ask.command, message, answer)).catch(
      (error: unknown) => decisionLog.warn('outcome not delivered', { from, error: String(error) }),
    );
  };
}

function outcomeNote(command: string, message: string | undefined, answer: AskAnswer): WakeNote {
  const note = {
    kind: 'decision',
    text: message ?? `Run ${command.trim().split('\n')[0]}`,
    command,
    askId: answer.id,
  } as const;
  if (answer.status === 'opened') return { ...note, outcome: 'Opened' };
  if (answer.status !== 'exited') return { ...note, outcome: 'Declined' };
  const ran = 'private' in answer ? 'Ran privately' : 'Ran';
  return { ...note, outcome: answer.exitCode === 0 ? ran : `${ran} · exit ${answer.exitCode ?? 'unknown'}` };
}

function describeOutcome(command: string, answer: AskAnswer): string {
  if (answer.status === 'opened') return `the user opened \`${command}\` beside you.`;
  if (answer.status !== 'exited') return `the user declined to run \`${command}\`.`;
  if ('private' in answer) return `the user ran \`${command}\` privately; it exited with ${answer.exitCode}.`;
  return `the user ran \`${command}\`; it exited with ${answer.exitCode}.\n\n${answer.output}`;
}
