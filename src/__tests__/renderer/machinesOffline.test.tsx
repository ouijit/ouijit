import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { ChatComposer } from '../../components/chat/ChatComposer';
import { TerminalBody } from '../../components/terminal/TerminalBody';
import { MachineBar } from '../../components/machines/MachineBar';
import { KanbanColumn } from '../../components/kanban/KanbanColumn';
import { useHostUnavailable } from '../../components/machines/machineState';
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

  test('a terminal says its machine is offline and when it was last seen, leaves out a retry seconds away, and dims until it is back', () => {
    const now = Date.now();
    useMachineStore.setState({
      machines: [box('unreachable', { lastSeen: now - 4 * 60_000, retryAt: now + 20_000 })],
    });
    useTerminalStore.getState().addTerminal(REMOTE, 'pty-1', { ...DEFAULT_DISPLAY_STATE, projectPath: REMOTE });
    const { container } = render(<TerminalBody ptyId="pty-1" projectPath={REMOTE} />);
    const bar = screen.getByRole('status');
    expect(bar.textContent).toBe(
      "devbox is offline. Agents there keep running.Can't reach host · last seen 4 min agoRetry",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(window.api.machines.connect).toHaveBeenCalledWith('box');
    expect(container.querySelector('.terminal-xterm-container')!.className).toContain('opacity-60');

    act(() => useMachineStore.getState().setMachines([box('connected')]));
    expect(screen.queryByRole('status')).toBeNull();
    expect(container.querySelector('.terminal-xterm-container')!.className).not.toContain('opacity-60');
  });
});

test('a machine that just dropped shows no bar for 30 seconds, then says what it needs and offers one fix', () => {
  vi.useFakeTimers();
  try {
    useMachineStore.setState({
      machines: [
        box('needs_login', {
          detail: 'ssh asked for your key passphrase',
          lastSeen: Date.now(),
          retryAt: Date.now() + 4 * 60_000 + 30_000,
        }),
      ],
    });
    render(<MachineBar path={REMOTE} />);
    act(() => vi.advanceTimersByTime(29_000));
    expect(screen.queryByRole('status')).toBeNull();
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByRole('status').textContent).toBe(
      'devbox needs you to log in. Agents there keep running.ssh asked for your key passphrase · trying again in 4 minLog in',
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect(window.api.machines.loginCommand).toHaveBeenCalledWith('box');

    act(() => useMachineStore.getState().setMachines([box('rebuilt')]));
    expect(screen.getByRole('status').textContent).toBe(
      "devbox isn't connected.A different Ouijit answered thereDetails",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(useMachineStore.getState().sheet).toBe('box');

    act(() => useMachineStore.getState().setMachines([box('connected')]));
    expect(screen.queryByRole('status')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('a view that last rendered just before the quiet window ended still shows the machine unavailable once it has', () => {
  vi.useFakeTimers();
  try {
    const lastSeen = Date.now();
    useMachineStore.setState({ machines: [box('unreachable', { lastSeen })] });
    vi.setSystemTime(lastSeen + 29_900);
    const { result } = renderHook(() => useHostUnavailable('box'));
    expect(result.current).toBe(false);
    vi.setSystemTime(lastSeen + 30_100);
    act(() => useMachineStore.getState().setMachines([box('unreachable', { lastSeen, detail: 'timed out' })]));
    act(() => vi.advanceTimersByTime(5_000));
    expect(result.current).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("an empty board on a machine out of reach doesn't invite adding a task until the machine is back", () => {
  render(<KanbanColumn status="todo" label="To Do" tasks={[]} projectPath={REMOTE} onAddTask={() => {}} />);
  expect(screen.queryByText(/No tasks yet/)).toBeNull();

  act(() => useMachineStore.getState().setMachines([box('connected')]));
  expect(screen.getByText('No tasks yet. Type a name below to add one.')).toBeTruthy();
});
