import { getLogger } from '../logger';
import { chatHost } from './host';
import { tellConversation } from './wake';
import type { WakeNote } from './model';
import type { AskAnswer, AskRun } from '../types';
import { askLineText, endedPhase } from '../askLine';

const decisionLog = getLogger().scope('chat:decisions');

/**
 * A chat that asked without `--wait` is told how its ask went; with it, the
 * answer to its call told it already, and a terminal reads it with `ask get`.
 */
export function tellAsker(from: string, ask: AskRun): (answer: AskAnswer, quiet: boolean) => void {
  return (answer, quiet) => {
    if (ask.wait || quiet || (!chatHost.isLive(from) && chatHost.roleOf(from) !== 'home')) return;
    tellConversation(from, describeOutcome(ask.command, answer), outcomeNote(ask, answer)).catch((error: unknown) =>
      decisionLog.warn('outcome not delivered', { from, error: String(error) }),
    );
  };
}

function outcomeNote(ask: AskRun, answer: AskAnswer): WakeNote {
  const phase = answer.status === 'exited' ? endedPhase(answer.exitCode, answer.stopped) : answer.status;
  return { kind: 'decision', text: askLineText(phase, ask), command: ask.command, askId: answer.id };
}

function describeOutcome(command: string, answer: AskAnswer): string {
  if (answer.status === 'opened') return `the user opened \`${command}\` beside you.`;
  if (answer.status !== 'exited') return `the user declined to run \`${command}\`.`;
  const ran = `the user ${answer.stopped ? 'stopped' : 'ran'} \`${command}\`${'private' in answer ? ' privately' : ''}; it exited with ${answer.exitCode}.`;
  return 'private' in answer ? ran : `${ran}\n\n${answer.output}`;
}
