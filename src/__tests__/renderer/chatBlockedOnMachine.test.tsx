import { describe, test, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ChatComposer } from '../../components/chat/ChatComposer';
import { ChatBlockedCard } from '../../components/chat/ChatBlocked';
import { addProjectTerminal } from '../../components/terminal/terminalActions';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { useChatStore } from '../../stores/chatStore';
import { useMachineStore } from '../../stores/machineStore';
import { useAppStore } from '../../stores/appStore';
import { NO_CAPABILITIES, type ChatAgentId, type ChatSessionInfo } from '../../chat/model';
import type { DriverProbe } from '../../agents';
import type { MachineInfo } from '../../types';
import type { RegisteredTerminal } from '../../components/terminal/terminalTypes';

vi.mock('../../components/terminal/terminalActions', () => ({ addProjectTerminal: vi.fn() }));
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
}));

const REMOTE = 'ssh://gpu/home/ubuntu/work/ml-train';

const info = (patch: Partial<ChatSessionInfo>): ChatSessionInfo =>
  ({
    id: 'chat-1',
    role: 'card',
    agent: 'claude',
    agentSessionId: null,
    projectPath: REMOTE,
    cwd: REMOTE,
    worktreePath: null,
    sandbox: null,
    taskId: 1,
    status: 'idle',
    capabilities: NO_CAPABILITIES,
    models: [],
    efforts: [],
    modes: [],
    commands: [],
    ...patch,
  }) as ChatSessionInfo;

const gpu = { host: 'gpu', name: 'gpu-server', enabled: true, added: true, status: 'connected' } as MachineInfo;

/** As each agent answers `chat:probe`: on the remote machine by its path, here without one. */
function agents(remote: Partial<Record<ChatAgentId, DriverProbe>>, local: Partial<Record<ChatAgentId, DriverProbe>>) {
  window.api.chat.probe = vi.fn(async (agent: ChatAgentId, projectPath?: string) => {
    const probe = (projectPath ? remote : local)[agent];
    return probe ?? { installed: false };
  });
}

beforeEach(() => {
  useChatStore.setState(useChatStore.getInitialState(), true);
  useMachineStore.setState({ machines: [gpu], sheet: null });
  useAppStore.setState({ projects: [{ name: 'ml-train', path: REMOTE }] } as never);
  terminalInstances.set('chat-1', {
    ptyId: 'chat-1',
    projectPath: REMOTE,
    worktreePath: undefined,
    taskId: 1,
    sandbox: undefined,
    chatAgent: 'claude',
  } as unknown as RegisteredTerminal);
  window.api.chat.stop = vi.fn().mockResolvedValue(undefined);
  window.api.chat.start = vi.fn().mockResolvedValue({ info: info({ agent: 'pi' }), nodes: [], seq: 0 });
  window.api.chat.prompt = vi.fn().mockResolvedValue('m1');
  vi.mocked(addProjectTerminal).mockClear();
});

describe('the agents on the machine a chat runs on', () => {
  test('are listed as they stand there, checked again on asking, and one can take over before the first turn', async () => {
    agents(
      {
        claude: { installed: true, version: '2.1.4', loggedIn: true, checkedAt: Date.now() - 20_000 },
        codex: { installed: true, version: '0.52.0', loggedIn: false, login: 'codex login', checkedAt: Date.now() },
        pi: { installed: true, version: '0.84.2', checkedAt: Date.now() },
        opencode: { installed: false, checkedAt: Date.now() },
      },
      {},
    );
    render(<ChatComposer cardId="chat-1" info={info({})} focusRef={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));

    const menu = await screen.findByRole('menu');
    await waitFor(() => expect(within(menu).getByText('Checked on gpu-server 20s ago')).toBeTruthy());
    expect(within(menu).getByText('Agents on gpu-server')).toBeTruthy();
    const row = (name: string) => within(menu).getByText(name).closest('[role="menuitemradio"]') as HTMLElement;
    expect(row('Claude Code').getAttribute('aria-checked')).toBe('true');
    expect(row('Claude Code').textContent).toContain('2.1.4');
    expect(row('Codex').textContent).toContain('Not logged in');
    expect(row('opencode').getAttribute('aria-disabled')).toBe('true');
    expect(row('opencode').textContent).toContain('Not installed');

    fireEvent.click(within(row('Codex')).getByRole('button', { name: 'Log in' }));
    expect(addProjectTerminal).toHaveBeenCalledWith(
      REMOTE,
      expect.objectContaining({ command: 'codex login' }),
      expect.anything(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    const reopened = await screen.findByRole('menu');
    fireEvent.click(within(reopened).getByText('Check again'));
    expect(window.api.chat.probe).toHaveBeenCalledWith('pi', REMOTE, true);

    fireEvent.click(within(reopened).getByText('Pi'));
    await waitFor(() =>
      expect(window.api.chat.start).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'chat-1', agent: 'pi', reconfigure: true }),
      ),
    );
    expect(window.api.chat.stop).toHaveBeenCalledWith('chat-1');
  });
});

describe('a chat whose agent cannot start there', () => {
  test('waits for the login, still takes the message, and offers an agent that is logged in there', async () => {
    agents(
      { claude: { installed: true, loggedIn: false }, pi: { installed: true, version: '0.84.2' } },
      { claude: { installed: true, loggedIn: true } },
    );
    const blocked = info({ status: 'error', agentLogin: 'claude auth login' });
    render(
      <>
        <ChatBlockedCard info={blocked} />
        <ChatComposer cardId="chat-1" info={blocked} focusRef={() => {}} />
      </>,
    );
    expect(screen.getByText("Claude Code isn't logged in on gpu-server")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(
        /It's logged in on this (Mac|computer), but each machine has its own login\. Log in once on gpu-server and this chat starts with your message\./,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Log in on gpu-server' }));
    expect(addProjectTerminal).toHaveBeenCalledWith(
      REMOTE,
      expect.objectContaining({ command: 'claude auth login' }),
      expect.anything(),
    );

    const field = screen.getByRole('textbox', { name: 'Message' });
    expect(field.getAttribute('placeholder')).toBe('Waiting for Claude Code to log in on gpu-server.');
    fireEvent.change(field, { target: { value: 'Profile the data loader' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        'chat-1',
        expect.objectContaining({ text: 'Profile the data loader' }),
        'auto',
      ),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Use Pi Instead' }));
    await waitFor(() =>
      expect(window.api.chat.start).toHaveBeenCalledWith(expect.objectContaining({ agent: 'pi', reconfigure: true })),
    );
  });

  test('says only what is true when no other agent can stand in and it is not logged in here either', async () => {
    agents({ claude: { installed: true, loggedIn: false }, pi: { installed: true, loggedIn: false } }, {});
    render(<ChatBlockedCard info={info({ status: 'error', agentLogin: 'claude auth login' })} />);
    await waitFor(() => expect(window.api.chat.probe).toHaveBeenCalledWith('pi', REMOTE, false));
    expect(screen.getByRole('status').textContent).toBe(
      "Claude Code isn't logged in on gpu-serverLog in once on gpu-server and this chat starts with your message.Log in on gpu-server",
    );
    expect(screen.queryByRole('button', { name: /Instead$/ })).toBeNull();
  });

  test('a sandboxed chat on a machine with no sandbox is refused with why, and points to the machine', () => {
    agents({}, {});
    const refused = info({
      status: 'error',
      sandboxRefused: { reason: 'No sandbox here: nono could not be verified', platform: 'Linux arm64' },
    });
    render(
      <>
        <ChatBlockedCard info={refused} />
        <ChatComposer cardId="chat-1" info={refused} focusRef={() => {}} />
      </>,
    );
    expect(screen.getByText("This chat didn't start: gpu-server has no sandbox")).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain(
      "ml-train runs chats in the sandbox, and nono couldn't be verified for Linux arm64 on gpu-server. Ouijit won't drop the sandbox on its own.",
    );
    expect(screen.getByRole('button', { name: 'Run This Chat Unsandboxed…' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message' }).getAttribute('placeholder')).toBe(
      'This chat starts once it has a sandbox, or once you choose to run it without one.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'gpu-server Details' }));
    expect(useMachineStore.getState().sheet).toBe('gpu');
  });
});
