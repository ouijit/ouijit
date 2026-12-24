import { expect, test, vi } from 'vitest';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import type { OuijitTerminal } from '../../components/terminal/terminalReact';
import { initChat } from '../../components/chat/chatActions';
import { catchUpChat, useChatStore } from '../../stores/chatStore';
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

test('a chat card reads working until its turn and background work end, and sounds once for each turn that ends live, never for one a reattach, a replay or a snapshot reports', async () => {
  let deliver: (id: string, event: SequencedChatEvent) => void = () => {};
  vi.mocked(window.api.chat.onEvent).mockImplementation((listener) => {
    deliver = listener;
    return () => {};
  });
  const setAgentStatus = vi.fn();
  const announceReady = vi.fn();
  const card = { surface: 'chat', label: 'New chat', setAgentStatus, announceReady };
  initChat();
  terminalInstances.set(ID, card as unknown as OuijitTerminal);
  const sounds = () => announceReady.mock.calls.length;

  // A machine's chats get their cards when it connects, from a snapshot taken mid-turn and no event.
  useChatStore.getState().adopt({ info: INFO, nodes: [], seq: 0 });
  expect(setAgentStatus).toHaveBeenLastCalledWith('thinking', true);
  let seq = 0;
  const event = (patch: Partial<ChatSessionInfo>): SequencedChatEvent => ({
    seq: ++seq,
    event: { type: 'session', patch },
  });
  const patch = (patch: Partial<ChatSessionInfo>) => deliver(ID, event(patch));
  const shell = { id: 'b1', kind: 'shell' as const, description: 'npm run dev', startedAt: 1 };

  patch({ background: [shell] });
  patch({ status: 'idle' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('thinking', true);
  expect(sounds()).toBe(0);
  patch({ background: [] });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', true);
  expect(sounds()).toBe(1);

  // Another chat's turn ends without a sound, as that chat reports it; waiting on an approval still sounds.
  patch({ status: 'running', quiet: true });
  patch({ status: 'awaiting' });
  expect(sounds()).toBe(2);
  patch({ status: 'idle' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', true);
  expect(sounds()).toBe(2);
  patch({ status: 'running', quiet: false });
  const end = event({ status: 'idle' });
  deliver(ID, end);
  expect(sounds()).toBe(3);
  // The same turn end delivered again is not a second one.
  deliver(ID, end);
  expect(sounds()).toBe(3);

  patch({ label: 'Fix the login redirect' });
  expect(card.label).toBe('Fix the login redirect');

  // After a reattach the turns ouid ran meanwhile are replayed into the store: the card catches up in silence.
  patch({ status: 'running' });
  expect(setAgentStatus).toHaveBeenLastCalledWith('thinking', true);
  vi.mocked(window.api.chat.since).mockResolvedValueOnce([
    event({ status: 'idle' }),
    event({ status: 'running' }),
    event({ status: 'idle' }),
  ]);
  await catchUpChat(ID);
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', true);
  expect(sounds()).toBe(3);

  // A resync that finds the turn already over ends it too, as silently.
  patch({ status: 'running' });
  useChatStore.getState().adopt({ info: { ...INFO, status: 'idle' }, nodes: [], seq: seq + 5 });
  expect(setAgentStatus).toHaveBeenLastCalledWith('ready', true);
  expect(sounds()).toBe(3);

  // And the next turn to end live sounds.
  seq += 5;
  patch({ status: 'running' });
  patch({ status: 'idle' });
  expect(sounds()).toBe(4);
});
