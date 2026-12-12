import { describe, test, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatBlockedCard } from '../../components/chat/ChatBlocked';
import { ConfirmPrompts } from '../../components/dialogs/ConfirmDialog';
import { TerminalHeaderView } from '../../components/terminal/TerminalHeaderView';
import { useMachineStore } from '../../stores/machineStore';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { NO_CAPABILITIES, type ChatSessionInfo } from '../../chat/model';
import type { MachineInfo } from '../../types';

const REMOTE = 'ssh://gpu/home/ubuntu/work/ml-train';

const refused = {
  id: 'chat-1',
  role: 'card',
  agent: 'claude',
  agentSessionId: null,
  projectPath: REMOTE,
  cwd: REMOTE,
  worktreePath: null,
  sandbox: { provider: 'nono', settings: REMOTE },
  taskId: 1,
  status: 'error',
  sandboxRefused: { reason: 'No sandbox here', platform: 'Linux arm64' },
  capabilities: NO_CAPABILITIES,
  models: [],
  efforts: [],
  modes: [],
  commands: [],
} as unknown as ChatSessionInfo;

beforeEach(() => {
  useMachineStore.setState({
    machines: [{ host: 'gpu', name: 'gpu-server', enabled: true, added: true, status: 'connected' } as MachineInfo],
    sheet: null,
  });
  useAppStore.setState({ projects: [{ name: 'ml-train', path: REMOTE }] } as never);
  useUIStore.setState({ confirmQueue: [] });
  window.api.chat.runUnsandboxed = vi.fn().mockResolvedValue(undefined);
});

describe('running a chat without the sandbox it was given', () => {
  test('asks first, with Cancel the default, and only a confirmed choice runs it; the chat then says it is unsandboxed', async () => {
    render(
      <>
        <ChatBlockedCard info={refused} />
        <ConfirmPrompts />
      </>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Run This Chat Unsandboxed…' }));
    expect(await screen.findByText('Run this chat without a sandbox?')).toBeTruthy();
    expect(
      screen.getByText(
        'Claude Code will run on gpu-server with the same access to files, keys and network that your account has there.',
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('dialog-cancel'));
    fireEvent.click(screen.getByTestId('dialog-cancel'));
    await waitFor(() => expect(screen.queryByText('Run this chat without a sandbox?')).toBeNull());
    expect(window.api.chat.runUnsandboxed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Run This Chat Unsandboxed…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Run Unsandboxed' }));
    await waitFor(() => expect(window.api.chat.runUnsandboxed).toHaveBeenCalledWith('chat-1'));

    const { rerender } = render(<TerminalHeaderView status="ready" nameContent="Profile the data loader" />);
    expect(screen.queryByText('Unsandboxed')).toBeNull();
    rerender(<TerminalHeaderView status="ready" unsandboxed nameContent="Profile the data loader" />);
    expect(screen.getByText('Unsandboxed')).toBeTruthy();
  });
});
