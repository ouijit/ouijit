import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatComposer } from '../../components/chat/ChatComposer';
import { TerminalBody } from '../../components/terminal/TerminalBody';
import { useChatStore } from '../../stores/chatStore';
import { useMachineStore } from '../../stores/machineStore';
import { DEFAULT_DISPLAY_STATE, useTerminalStore } from '../../stores/terminalStore';
import { NO_CAPABILITIES, type ChatSessionInfo } from '../../chat/model';
import type { MachineInfo } from '../../types';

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

const box = (status: MachineInfo['status']): MachineInfo => ({
  host: 'box',
  enabled: true,
  added: true,
  status,
  forwardAgent: false,
  startAtBoot: false,
});

beforeEach(() => {
  useChatStore.setState(useChatStore.getInitialState(), true);
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useMachineStore.setState({ machines: [box('unreachable')] });
});

describe('input to a machine that is not connected', () => {
  test('a chat keeps the message and refuses to send it until the machine is back', async () => {
    window.api.chat.prompt = vi.fn().mockResolvedValue('m1');
    render(<ChatComposer cardId="chat-1" info={INFO} focusRef={() => {}} />);
    expect(screen.getByRole('status').textContent).toBe('box is not connected');

    const field = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(field, { target: { value: 'Run the tests' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    expect(window.api.chat.prompt).not.toHaveBeenCalled();
    expect(field).toHaveProperty('value', 'Run the tests');

    act(() => useMachineStore.getState().setMachines([box('connected')]));
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        'chat-1',
        expect.objectContaining({ text: 'Run the tests' }),
        'auto',
      ),
    );
  });

  test('a terminal says its machine is not connected, and dims until it is back', () => {
    useTerminalStore.getState().addTerminal(REMOTE, 'pty-1', { ...DEFAULT_DISPLAY_STATE, projectPath: REMOTE });
    const { container } = render(<TerminalBody ptyId="pty-1" projectPath={REMOTE} />);
    expect(screen.getByRole('status').textContent).toBe('box is not connected');
    expect(container.querySelector('.terminal-xterm-container')!.className).toContain('opacity-60');

    act(() => useMachineStore.getState().setMachines([box('connected')]));
    expect(screen.queryByRole('status')).toBeNull();
    expect(container.querySelector('.terminal-xterm-container')!.className).not.toContain('opacity-60');
  });
});
