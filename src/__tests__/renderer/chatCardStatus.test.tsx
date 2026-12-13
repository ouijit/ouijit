import { expect, test, vi } from 'vitest';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import type { OuijitTerminal } from '../../components/terminal/terminalReact';
import { initChat } from '../../components/chat/chatActions';
import { useChatStore } from '../../stores/chatStore';
import { NO_CAPABILITIES, type ChatSessionInfo, type SequencedChatEvent } from '../../chat/model';

vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
}));
vi.mock('../../components/terminal/terminalActions', () => ({}));

const ID = 'pty-chat';
const INFO = {
  id: ID,
  agent: 'claude',
  agentSessionId: 'abc',
  projectPath: '/p',
  cwd: '/p',
  worktreePath: null,
  sandbox: null,
  taskId: 4,
  status: 'running',
  capabilities: NO_CAPABILITIES,
  models: [],
  efforts: [],
  modes: [],
  commands: [],
} as ChatSessionInfo;

test('a chat card stays working until its turn and its background work have both ended, ends quietly a turn another chat set going, and takes the name its chat is given', () => {
  let deliver: (id: string, event: SequencedChatEvent) => void = () => {};
  vi.mocked(window.api.chat.onEvent).mockImplementation((listener) => {
    deliver = listener;
    return () => {};
  });
  const setAgentStatus = vi.fn();
  const card = { surface: 'chat', label: 'New chat', setAgentStatus };
  terminalInstances.set(ID, card as unknown as OuijitTerminal);
  useChatStore.getState().adopt({ info: INFO, nodes: [], seq: 0 });
  initChat();
  let seq = 0;
  const patch = (patch: Partial<ChatSessionInfo>) => deliver(ID, { seq: ++seq, event: { type: 'session', patch } });
  const shell = { id: 'b1', kind: 'shell' as const, description: 'npm run dev', startedAt: 1 };

  patch({ background: [shell] });
  patch({ status: 'idle' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('thinking', false);
  patch({ background: [] });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', false);

  // Another chat's turn ends without a sound, as that chat reports it; waiting on an approval still sounds.
  patch({ status: 'running', quiet: true });
  patch({ status: 'awaiting' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', false);
  patch({ status: 'idle' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', true);
  patch({ status: 'running', quiet: false });
  patch({ status: 'idle' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', false);

  patch({ label: 'Fix the login redirect' });
  expect(card.label).toBe('Fix the login redirect');
});
