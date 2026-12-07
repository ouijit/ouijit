import { onAskChange, type AskChange } from '../decisions';
import { chatHost } from './host';
import type { AskNode } from './model';

function askNode({ decision, state, privately, exitCode, output, startedAt, endedAt }: AskChange): AskNode {
  const { ask } = decision;
  return {
    id: `ask-${decision.id}`,
    kind: 'ask',
    parentId: null,
    createdAt: decision.at,
    askId: decision.id,
    command: ask.command,
    ...(decision.message && { message: decision.message }),
    ...(ask.shell && { shell: true }),
    ...(ask.url && { url: ask.url }),
    state,
    ...(privately && { private: true }),
    ...(exitCode !== undefined && { exitCode }),
    ...(startedAt !== undefined && { startedAt }),
    ...(endedAt !== undefined && { endedAt }),
    ...(output && { output }),
  };
}

/** A chat's own asks, as lines in its transcript kept current with every change. Install once. */
export function installAskNodes(): () => void {
  return onAskChange((ask) => {
    if (chatHost.roleOf(ask.decision.from) === null) return;
    chatHost.putNode(ask.decision.from, askNode(ask));
  });
}
