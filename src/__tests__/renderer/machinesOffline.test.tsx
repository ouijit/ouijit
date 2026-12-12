import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatComposer } from '../../components/chat/ChatComposer';
import { TerminalBody } from '../../components/terminal/TerminalBody';
import { MachineBar } from '../../components/machines/MachineBar';
import { useChatStore } from '../../stores/chatStore';
import { useMachineStore } from '../../stores/machineStore';
import { DEFAULT_DISPLAY_STATE, useTerminalStore } from '../../stores/terminalStore';
import { NO_CAPABILITIES, type ChatSessionInfo } from '../../chat/model';
import type { MachineInfo } from '../../types';

vi.mock('../../components/terminal/terminalActions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/terminal/terminalActions')>()),
  addProjectTerminal: vi.fn(),
}));
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
}));

const REMOTE = 'ssh://box/home/me/api';

const INFO: ChatSessionInfo = {
  id: 'chat-1',
  role: 'task',
  agent: 'claude',
  agentSessionId: 'abc',
  projectPath: REMOTE,
  cwd: REMOTE,
  worktreePath: null,
  sandbox: null,
  taskId: 1,
  status: 'idle',
  capabilities: NO_CAPABILITIES,
  models: [],
  model: null,
  efforts: [],
  effort: null,
  modes: [],
  mode: null,
  commands: [],
} as unknown as ChatSessionInfo;

const box = (status: MachineInfo['status'], over: Partial<MachineInfo> = {}): MachineInfo => ({
  host: 'box',
  name: 'devbox',
  target: 'dev@10.0.4.12',
  projects: 1,
  enabled: true,
  added: true,
  status,
  forwardAgent: false,
  startAtBoot: false,
  ...over,
});

beforeEach(() => {
  useChatStore.setState(useChatStore.getInitialState(), true);
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useMachineStore.setState({ machines: [box('unreachable')] });
});

describe('input to a machine that is not connected', () => {
  test('a chat keeps the message and refuses to send it until the machine is back', async () => {
    window.api.chat.prompt = vi.fn().mockResolvedValue('m1');
    useMachineStore.setState({ machines: [box('connected')] });
    render(<ChatComposer cardId="chat-1" info={INFO} focusRef={() => {}} />);
    const field = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(field, { target: { value: 'Run the tests' } });
    act(() => useMachineStore.getState().setMachines([box('unreachable')]));
    expect(field).toHaveProperty('placeholder', 'You can send messages when devbox is back.');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    expect(window.api.chat.prompt).not.toHaveBeenCalled();
    expect(field).toHaveProperty('value', 'Run the tests');

    act(() => useMachineStore.getState().setMachines([box('connected')]));
    expect(field).toHaveProperty('placeholder', 'Send a message');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        'chat-1',
        expect.objectContaining({ text: 'Run the tests' }),
        'auto',
      ),
    );
  });

  test('a terminal says its machine is offline, when it was last seen and when it tries again, and dims until it is back', () => {
    const now = Date.now();
    useMachineStore.setState({
      machines: [box('unreachable', { lastSeen: now - 4 * 60_000, retryAt: now + 20_000 })],
    });
    useTerminalStore.getState().addTerminal(REMOTE, 'pty-1', { ...DEFAULT_DISPLAY_STATE, projectPath: REMOTE });
    const { container } = render(<TerminalBody ptyId="pty-1" projectPath={REMOTE} />);
    const bar = screen.getByRole('status');
    expect(bar.textContent).toBe(
      "devbox is offline. Agents there keep running.Can't reach host · last seen 4 min ago · retrying in 20sRetry now",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
    expect(window.api.machines.connect).toHaveBeenCalledWith('box');
    expect(container.querySelector('.terminal-xterm-container')!.className).toContain('opacity-60');

    act(() => useMachineStore.getState().setMachines([box('connected')]));
    expect(screen.queryByRole('status')).toBeNull();
    expect(container.querySelector('.terminal-xterm-container')!.className).not.toContain('opacity-60');
  });
});

test('a machine that needs a login says what ssh said, when it tries again, and opens the login', async () => {
  useMachineStore.setState({
    machines: [box('needs_login', { detail: 'ssh: Permission denied (publickey)', retryAt: Date.now() + 4 * 60_000 })],
  });
  render(<MachineBar path={REMOTE} />);
  expect(screen.getByRole('status').textContent).toBe(
    'devbox needs you to log in. Agents there keep running.ssh: Permission denied (publickey) · next try in 4 minLog in',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await waitFor(() => expect(window.api.machines.loginCommand).toHaveBeenCalledWith('box'));

  act(() => useMachineStore.getState().setMachines([box('connected')]));
  expect(screen.queryByRole('status')).toBeNull();
});
