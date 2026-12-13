import { DEFAULT_HOME_CHAT_INSTRUCTIONS } from '../../chat/homeChatInstructions';
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { MainView } from '../../components/MainView';
import { TitleBar } from '../../components/TitleBarReact';
import { useAppStore } from '../../stores/appStore';
import { useChatStore } from '../../stores/chatStore';
import { useUIStore } from '../../stores/uiStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { CHAT_SETTING_KEYS, HOME_CHAT_SETTING_KEYS } from '../../chat/preferences';
import { ChatSettingsSection } from '../../components/chat/ChatSettingsSection';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useWaitingStore } from '../../stores/waitingStore';
import type { Decision } from '../../types';
import { listenForDecisions } from '../../services/decisions';
import { WaitingToasts } from '../../components/waiting/WaitingToasts';
import { ConfirmPrompts } from '../../components/dialogs/ConfirmDialog';
import { DEFAULT_DISPLAY_STATE } from '../../stores/terminalDisplay';
import {
  NO_CAPABILITIES,
  type AskNode,
  type ChatNode,
  type ChatSessionInfo,
  type ChatSnapshot,
  type RequestNode,
} from '../../chat/model';

// xterm cannot construct under jsdom. Chat's panel host is one of these, so the
// fake keeps what that reads: its panels, fitting it to the page, and disposing of it.
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {
    panels = [];
    activePanelId = null;
    fit() {}
    dispose() {}
    getActivePanel() {
      return undefined;
    }
  },
  resolveTerminalLabel: () => '',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
}));

const CURRENT = 'home-1';

const INFO: ChatSessionInfo = {
  id: CURRENT,
  role: 'home',
  label: 'Ship the settings page.',
  agent: 'claude',
  agentSessionId: 'abc',
  projectPath: '/Users/test/Library/Application Support/Ouijit/chat',
  cwd: '/Users/test/Library/Application Support/Ouijit/chat',
  worktreePath: null,
  sandbox: { provider: 'nono', settings: '/Users/test/Library/Application Support/Ouijit/chat' },
  taskId: null,
  status: 'idle',
  capabilities: NO_CAPABILITIES,
  models: [],
  efforts: [],
  modes: [],
  commands: [],
};

let at = 1_000_000;
const node = (partial: Partial<ChatNode> & { kind: ChatNode['kind']; id: string }): ChatNode =>
  ({ parentId: null, createdAt: (at += 5_000), ...partial }) as ChatNode;
const tool = (id: string, tool: string, title: string, status = 'completed', files: unknown[] = []): ChatNode =>
  node({ kind: 'tool_call', id, tool, title, status, files, output: '' } as Partial<ChatNode> & {
    kind: 'tool_call';
    id: string;
  });

function transcript(): ChatNode[] {
  return [
    node({ kind: 'user_message', id: 'u1', text: 'Ship the settings page.', attachments: [], delivery: 'prompt' }),
    node({ kind: 'reasoning', id: 'r0', text: '', status: 'completed' }),
    tool('t1', 'command', 'ouijit task create "Settings storage"'),
    tool('t2', 'command', 'ouijit task start 12'),
    node({ kind: 'reasoning', id: 'r1', text: 'Started. Writing the plan down next.', status: 'completed' }),
    node({ kind: 'assistant_message', id: 'a1', text: 'Starting the first.', status: 'completed' }),
    tool('t3', 'edit', 'Write notes.md', 'completed', [{ path: '/chat/notes.md' }]),
    node({
      kind: 'assistant_message',
      id: 'a1b',
      text: '## Board\n\nSettings storage is running.',
      status: 'completed',
    }),
    node({
      kind: 'user_message',
      id: 'w1',
      text: 'Ouijit: Settings storage (T-12 in Alpha), chat pty-12, finished its turn.',
      attachments: [],
      delivery: 'prompt',
      wake: true,
      notes: [
        { kind: 'decision', text: 'You allowed Settings storage: Write migration' },
        { kind: 'event', text: 'Settings storage finished its turn' },
      ],
    }),
    node({ kind: 'assistant_message', id: 'a2', text: 'Reading what it did.', status: 'completed' }),
    tool('t4', 'read', 'ouijit chat read pty-12', 'running'),
  ];
}

function adopt(nodes: ChatNode[], info: Partial<ChatSessionInfo> = {}): void {
  const snapshot: ChatSnapshot = { info: { ...INFO, ...info }, nodes, seq: nodes.length };
  act(() => useChatStore.getState().adopt(snapshot));
}

function App() {
  return (
    <>
      <TitleBar />
      <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
      <MainView />
      <ConfirmPrompts />
    </>
  );
}

beforeEach(() => {
  at = 1_000_000;
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useChatStore.setState({ sessions: {}, setup: {}, drafts: {} });
  useWaitingStore.setState({ items: [], open: false, selected: null });
  useHomeChatStore.setState({ unread: {} });
  useHomeChatStore.getState().set({
    currentId: CURRENT,
    chats: [
      { id: CURRENT, title: 'Ship the settings page.', createdAt: '2026-11-10T00:00:00Z', activeAt: 2 },
      { id: 'home-2', title: 'Keychain recovery review', createdAt: '2026-11-09T00:00:00Z', activeAt: 1 },
    ],
    following: {},
  });
  useHomeChatStore.getState().setEnabled(true);
  vi.mocked(window.api.homeChat.create).mockClear();
  vi.mocked(window.api.homeChat.switch).mockClear();
  vi.mocked(window.api.homeChat.rename).mockClear();
  useAppStore.setState({
    projects: [{ path: '/code/alpha', name: 'Alpha' }],
    taskCacheByProject: {},
    viewByProject: {},
  });
  useAppStore.getState().select({ kind: 'none' });
  vi.mocked(window.api.globalSettings.get).mockReset().mockResolvedValue(undefined);
  vi.mocked(window.api.globalSettings.set).mockClear();
  vi.mocked(window.api.homeChat.reconfigure).mockClear();
  vi.mocked(window.api.chat.snapshot).mockImplementation(async (id) => ({
    info: { ...INFO, id },
    nodes: [],
    seq: 0,
  }));
});

function approvalWake(
  n: number,
  command: string,
  answered: boolean,
  reply = answered ? 'Approved.' : 'This one deletes the build folder, so it is yours to decide.',
): ChatNode[] {
  const options = [
    { id: 'allow', label: 'Allow', kind: 'allow_once' as const },
    { id: 'deny', label: 'Deny', kind: 'reject_once' as const },
  ];
  const request = node({
    kind: 'request',
    id: `req-${n}`,
    request: 'approval',
    title: command,
    options,
    questions: [],
    status: answered ? 'answered' : 'pending',
    ...(answered && { answer: { kind: 'option', optionId: 'allow' }, byChat: true }),
  }) as Extract<ChatNode, { kind: 'request' }>;
  return [
    node({
      kind: 'user_message',
      id: `wake-${n}`,
      text: `Ouijit: Chat (T-605 in ouijit), chat pty-605, is waiting on an approval: ${command} (request req-${n}).`,
      attachments: [],
      delivery: 'prompt',
      wake: true,
      notes: [
        {
          kind: 'event',
          text: 'Chat asked to run a command',
          request: { session: 'pty-605', name: 'Chat (T-605)', node: request, command },
        },
      ],
    }),
    tool(`answer-${n}`, 'command', `ouijit chat answer pty-605 req-${n} --option allow`),
    node({
      kind: 'assistant_message',
      id: `reply-${n}`,
      text: reply,
      status: 'completed',
    }),
  ];
}

describe('Chat', () => {
  test("shows a worker's requests as a line each, folds the ones it approved, and never as a card to answer", async () => {
    vi.mocked(window.api.chat.answer).mockClear();
    adopt([
      ...approvalWake(1, 'npx tsc --noEmit -p .', true),
      // Chat's own run of the answer, which you allowed, is part of its routine.
      node({
        kind: 'request',
        id: 'own-1',
        request: 'approval',
        title: 'ouijit chat answer pty-605 req-1 --option allow',
        options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }],
        questions: [],
        status: 'answered',
        answer: { kind: 'option', optionId: 'allow' },
      }),
      ...approvalWake(2, "python3 - <<'EOF'\nprint('a')\nEOF", true),
      ...approvalWake(3, 'npm run check', false, 'Approved.'),
      ...approvalWake(4, 'rm -rf build', false),
    ]);
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Ship the settings page.' }));

    // A wake folds in as Chat's answer to it arrives.
    expect(screen.getByRole('button', { name: 'Approved 2 commands for Chat (T-605)' })).toBeTruthy();
    const session = useChatStore.getState().sessions[CURRENT];
    const wake = session.nodes.find((n) => n.id === 'wake-3') as Extract<ChatNode, { kind: 'user_message' }>;
    const [note] = wake.notes!;
    act(() =>
      useChatStore.getState().apply(CURRENT, {
        seq: session.seq + 1,
        event: {
          type: 'node',
          node: {
            ...wake,
            notes: [
              {
                ...note,
                request: {
                  ...note.request!,
                  node: {
                    ...note.request!.node,
                    status: 'answered',
                    answer: { kind: 'option', optionId: 'allow' },
                    byChat: true,
                  },
                },
              },
            ],
          },
        },
      }),
    );

    // Approvals Chat took care of are one line, opening to a line each, each opening to its command.
    expect(screen.queryByText('Approved.')).toBeNull();
    expect(screen.queryByText(/print\('a'\)/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Approved 3 commands for Chat (T-605)' }));
    const lines = screen.getAllByRole('button', { name: /^Chat \(T-605\) wants to run .*Allowed by Chat$/ });
    expect(lines.map((line) => line.textContent)).toEqual([
      'Chat (T-605) wants to run npx tsc --noEmit -p .Allowed by Chat',
      "Chat (T-605) wants to run python3 - <<'EOF'Allowed by Chat",
      'Chat (T-605) wants to run npm run checkAllowed by Chat',
    ]);
    fireEvent.click(lines[1]);
    expect(screen.getByText(/print\('a'\)/).closest('pre')).toBeTruthy();

    // What Chat left waiting stays a line: the worker's own chat is where it is answered, not here.
    expect(screen.getByText('This one deletes the build folder, so it is yours to decide.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Chat (T-605) wants to run rm -rf build' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  test("says a command that only works in the agent's own terminal can't run here, with nothing to click", () => {
    adopt(transcript().map((n) => (n.id === 't4' ? { ...n, status: 'completed' } : n)) as ChatNode[], {
      status: 'idle',
    });
    render(<App />);
    act(() => useAppStore.getState().select({ kind: 'chat' }));
    const composer = screen.getByLabelText('Message');
    fireEvent.change(composer, { target: { value: '/login' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    expect(screen.getByText(/only works in Claude Code's own terminal, which Chat doesn't have/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open in terminal' })).toBeNull();
    expect(window.api.chat.prompt).not.toHaveBeenCalledWith(
      CURRENT,
      expect.objectContaining({ text: '/login' }),
      'auto',
    );
  });

  test('is off until turned on in Settings: no group, no page, and Chat never starts', async () => {
    useHomeChatStore.getState().setEnabled(false);
    vi.mocked(window.api.homeChat.start).mockClear();
    render(<App />);
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    expect(sidebar.querySelector('[data-group="home-chat"]')).toBeNull();
    act(() => useAppStore.getState().select({ kind: 'chat' }));
    expect(document.querySelector('.chat-turns')).toBeNull();

    render(<ChatSettingsSection />);
    const toggle = await screen.findByRole('switch', { name: /^Chat/ });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Main chat' })).toBeNull();
    fireEvent.click(toggle);
    expect(window.api.globalSettings.set).toHaveBeenCalledWith('chat:enabled', '1');
    await waitFor(() => expect(window.api.homeChat.start).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('region', { name: 'Main chat' })).toBeTruthy();
    expect(sidebar.querySelector('[data-group="home-chat"]')).not.toBeNull();
  });

  test('marks a conversation working while it runs off screen, and unread once it ends, until it is opened', async () => {
    render(<App />);
    const group = screen
      .getByRole('complementary', { name: 'Sidebar' })
      .querySelector<HTMLElement>('[data-group="home-chat"]')!;
    const row = () =>
      within(group)
        .getByRole('button', { name: /^Keychain recovery review/ })
        .closest<HTMLElement>('[data-sidebar-row]')!;
    const report = (working: boolean) =>
      act(() =>
        useHomeChatStore.getState().set({
          ...useHomeChatStore.getState(),
          chats: useHomeChatStore.getState().chats.map((chat) => (chat.id === 'home-2' ? { ...chat, working } : chat)),
        }),
      );

    report(true);
    expect(within(row()).getByLabelText('Working')).toBeTruthy();
    report(false);
    expect(within(row()).queryByLabelText('Working')).toBeNull();
    expect(within(row()).getByLabelText('Done, not yet read')).toBeTruthy();

    fireEvent.click(within(group).getByRole('button', { name: /^Keychain recovery review/ }));
    expect(window.api.homeChat.switch).toHaveBeenCalledWith('home-2');
    expect(within(row()).queryByLabelText('Done, not yet read')).toBeNull();

    // One that ends while it is the one on screen was seen.
    report(true);
    report(false);
    expect(within(row()).queryByLabelText('Done, not yet read')).toBeNull();
  });

  test('sits above the projects, opens as a folded transcript, and has settings of its own', async () => {
    adopt(transcript(), { status: 'running' });
    render(<App />);

    // The group sits above the projects: a row per conversation, with no mark while it is idle.
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    const group = sidebar.querySelector<HTMLElement>('[data-group="home-chat"]')!;
    expect(group.compareDocumentPosition(within(sidebar).getByRole('region', { name: 'Projects' }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const current = within(group).getByRole('button', { name: 'Ship the settings page.' });
    expect(current.closest('[data-sidebar-row]')!.querySelector('[data-status]')).toBeNull();
    fireEvent.click(current);
    expect(useAppStore.getState().selection).toEqual({ kind: 'chat' });
    expect(window.api.homeChat.switch).not.toHaveBeenCalled();
    expect(current.getAttribute('aria-current')).toBe('true');
    expect(within(screen.getByRole('banner')).getByText('Ship the settings page.')).toBeTruthy();

    // A finished turn is one closed line for its work, then what it said last; an empty thought counts for nothing.
    const fold = screen.getByRole('button', { name: /Ran 2 commands/ });
    expect(fold.textContent).toBe('Ran 2 commands, edited 1 file, said 1 thing · 20s');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Starting the first.')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Board' })).toBeTruthy();
    expect(screen.getByText('Settings storage is running.')).toBeTruthy();
    fireEvent.click(fold);
    expect(screen.getByText('ouijit task start 12')).toBeTruthy();
    expect(screen.getByText('Started. Writing the plan down next.')).toBeTruthy();
    expect(screen.getByText('Starting the first.')).toBeTruthy();

    // A wake is what you did, a line each, and a caption for what happened.
    expect(screen.getByText('You allowed Settings storage: Write migration')).toBeTruthy();
    expect(screen.getByText('Settings storage finished its turn')).toBeTruthy();
    expect(screen.queryByText(/chat pty-12, finished its turn/)).toBeNull();

    // The turn running is one line of what it is doing now: nothing of its work, not even what it has said.
    expect(screen.getByRole('status', { name: 'Working' }).textContent).toMatch(/^ouijit chat read pty-12 · /);
    expect(screen.queryByText('Reading what it did.')).toBeNull();
    adopt(transcript().map((n) => (n.id === 't4' ? { ...n, status: 'completed' } : n)) as ChatNode[], {
      status: 'idle',
    });
    expect(screen.queryByRole('status', { name: 'Working' })).toBeNull();
    expect(screen.getByRole('button', { name: /Read 1 file/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Reading what it did.')).toBeTruthy();

    // What it says at length streams in where it says it, and stays once it moves on; a remark only names the step.
    const long = node({
      kind: 'assistant_message',
      id: 'a3',
      text: 'It wrote the migration.\n\n- Adds a settings table\n- Backfills from the old file',
      status: 'running',
    });
    adopt([...transcript(), long], { status: 'running' });
    expect(await screen.findByText('Adds a settings table', undefined, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Working' })).toBeNull();
    adopt(
      [
        ...transcript(),
        { ...long, status: 'completed' } as ChatNode,
        { ...tool('t5', 'command', 'git log'), command: 'git log' } as ChatNode,
      ],
      {
        status: 'running',
      },
    );
    expect(screen.getByText('Adds a settings table')).toBeTruthy();
    // The step after it waits until it has been revealed.
    expect((await screen.findByRole('status', { name: 'Working' }, { timeout: 3000 })).textContent).toMatch(
      /^Running a command · /,
    );
    // A file it reads or edits is named, not spelled out.
    adopt(
      [
        ...transcript(),
        { ...long, status: 'completed' } as ChatNode,
        tool('t6', 'read', `Read ${INFO.cwd}/notes/plan.md`) as ChatNode,
      ],
      { status: 'running' },
    );
    await waitFor(
      () => expect(screen.getByRole('status', { name: 'Working' }).textContent).toMatch(/^Read plan\.md · /),
      { timeout: 3000 },
    );

    // Another conversation resumes in place of this one; the plus starts a fresh one; a row can be renamed.
    fireEvent.click(within(group).getByRole('button', { name: 'Keychain recovery review' }));
    expect(window.api.homeChat.switch).toHaveBeenCalledWith('home-2');
    expect(useHomeChatStore.getState().currentId).toBe('home-2');
    fireEvent.click(within(group).getByRole('button', { name: 'Ship the settings page.' }));
    expect(useHomeChatStore.getState().currentId).toBe(CURRENT);
    fireEvent.click(within(group).getByRole('button', { name: 'New chat' }));
    expect(window.api.homeChat.create).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(within(group).getByRole('button', { name: 'Keychain recovery review' }));
    fireEvent.click(await screen.findByText('Rename'));
    const field = await within(group).findByLabelText('Name');
    fireEvent.change(field, { target: { value: 'Keychain' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(window.api.homeChat.rename).toHaveBeenCalledWith('home-2', 'Keychain');
    vi.mocked(window.api.homeChat.delete).mockResolvedValueOnce({
      currentId: CURRENT,
      chats: [{ id: CURRENT, title: 'Ship the settings page.', createdAt: '2026-11-10T00:00:00Z', activeAt: 2 }],
    });
    // Its "…" opens the same menu as right-click: what acts on the conversation itself is inside it.
    fireEvent.click(within(group).getByRole('button', { name: 'More for Keychain recovery review' }));
    expect(screen.getByText('Rename')).toBeTruthy();
    // A conversation goes to the trash, asked first, and can be brought back for a few seconds after.
    fireEvent.click(await screen.findByText('Delete'));
    expect(await screen.findByText('Move “Keychain recovery review” to the trash?')).toBeTruthy();
    expect(window.api.homeChat.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('dialog-confirm'));
    await waitFor(() => expect(window.api.homeChat.delete).toHaveBeenCalledWith('home-2'));
    await act(async () => {});
    expect(within(group).queryByRole('button', { name: 'Keychain recovery review' })).toBeNull();
    await waitFor(() =>
      expect(useProjectStore.getState().toasts.map((t) => t.message)).toContain('Conversation moved to trash'),
    );
    const undo = useProjectStore.getState().toasts.find((t) => t.actionLabel === 'Undo');
    vi.mocked(window.api.homeChat.restore).mockResolvedValueOnce(useHomeChatStore.getState());
    act(() => undo!.onAction!());
    await waitFor(() => expect(window.api.homeChat.restore).toHaveBeenCalledWith('home-2'));
    fireEvent.click(within(group).getByRole('button', { name: 'Hide chats' }));
    expect(within(group).queryByRole('button', { name: 'Keychain recovery review' })).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Show chats' }));

    // Its settings are Settings' Chat section, where a change of where it runs restarts the agent.
    expect(within(screen.getByRole('banner')).getByText('Ship the settings page.')).toBeTruthy();
    act(() => useAppStore.getState().select({ kind: 'app-settings' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('button', { name: 'Chat' }));
    const main = await screen.findByRole('region', { name: 'Main chat' });
    const runIn = (where: string) => {
      fireEvent.click(within(main).getByRole('button', { name: 'Choose where the main chat runs' }));
      fireEvent.click(screen.getByRole('menuitem', { name: where }));
    };
    // It runs on the host unless set otherwise, with no sandbox profile to show.
    expect(within(main).getByRole('button', { name: 'Choose where the main chat runs' }).textContent).toContain('Host');
    expect(within(main).queryByText('Sandbox profile')).toBeNull();
    // In the sandbox it has a profile of its own, and choosing another restarts it.
    runIn('Sandbox');
    expect(window.api.globalSettings.set).toHaveBeenCalledWith(HOME_CHAT_SETTING_KEYS.sandbox, 'nono');
    await waitFor(() => expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(1));
    expect(await within(main).findByText('Sandbox profile')).toBeTruthy();
    expect(window.api.sandbox.nonoProfile).toHaveBeenCalledWith(await window.api.homeChat.dir());
    // Sandboxed, its view of the board is every project, not one task's.
    fireEvent.click(within(main).getByRole('button', { name: 'Ouijit CLI access' }));
    const view = screen.getByRole('menuitem', { name: 'View' });
    expect(document.getElementById(view.getAttribute('aria-describedby')!)?.textContent).toMatch(/^Sees every project/);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    vi.mocked(window.api.sandbox.chooseNonoProfile).mockResolvedValueOnce({
      path: '/Users/test/strict.json',
      own: false,
    });
    fireEvent.click(within(main).getByRole('button', { name: 'Change…' }));
    await waitFor(() => expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(2));
    expect(within(main).getByText('~/strict.json')).toBeTruthy();
    fireEvent.click(within(main).getByRole('switch', { name: 'Wake when a hook fails' }));
    expect(window.api.globalSettings.set).toHaveBeenCalledWith(
      HOME_CHAT_SETTING_KEYS.wake,
      JSON.stringify({ turnEnded: true, asked: true, taskMoved: true, hookFailed: false }),
    );
    expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(2);
    // In a custom sandbox it has a launcher of its own, and setting one restarts it.
    runIn('Custom');
    await waitFor(() => expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(3));
    fireEvent.click(await within(main).findByRole('button', { name: '+ Configure' }));
    fireEvent.change(within(main).getByLabelText('Launcher command'), { target: { value: 'my-sandbox' } });
    fireEvent.click(within(main).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(4));
    expect(window.api.sandbox.setCustomConfig).toHaveBeenCalledWith(await window.api.homeChat.dir(), {
      command: 'my-sandbox',
    });

    // Its instructions start as Ouijit's default, are the user's to rewrite or empty, and come back on request.
    expect(within(main).getByText("Ouijit's default")).toBeTruthy();
    fireEvent.click(within(main).getByRole('button', { name: 'Edit instructions' }));
    let instructions = within(main).getByLabelText('Main chat instructions') as HTMLTextAreaElement;
    expect(instructions.value).toBe(DEFAULT_HOME_CHAT_INSTRUCTIONS);
    expect(within(main).queryByRole('button', { name: 'Restore default' })).toBeNull();
    fireEvent.change(instructions, { target: { value: '' } });
    fireEvent.click(within(main).getByRole('button', { name: 'Save' }));
    expect(window.api.globalSettings.set).toHaveBeenCalledWith(HOME_CHAT_SETTING_KEYS.instructions, '');
    await waitFor(() => expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(5));
    expect(within(main).getByText('Edited')).toBeTruthy();
    fireEvent.click(within(main).getByRole('button', { name: 'Edit instructions' }));
    instructions = within(main).getByLabelText('Main chat instructions') as HTMLTextAreaElement;
    fireEvent.click(within(main).getByRole('button', { name: 'Restore default' }));
    expect(instructions.value).toBe(DEFAULT_HOME_CHAT_INSTRUCTIONS);
    fireEvent.click(within(main).getByRole('button', { name: 'Save' }));
    expect(window.api.globalSettings.set).toHaveBeenLastCalledWith(
      HOME_CHAT_SETTING_KEYS.instructions,
      DEFAULT_HOME_CHAT_INSTRUCTIONS,
    );
    await waitFor(() => expect(window.api.homeChat.reconfigure).toHaveBeenCalledTimes(6));

    // An edit cancelled is not kept.
    fireEvent.click(within(main).getByRole('button', { name: 'Edit instructions' }));
    fireEvent.change(within(main).getByLabelText('Main chat instructions'), { target: { value: 'Never mind' } });
    fireEvent.click(within(main).getByRole('button', { name: 'Cancel' }));
    expect(within(main).getByText("Ouijit's default")).toBeTruthy();
    expect(window.api.globalSettings.set).not.toHaveBeenCalledWith(HOME_CHAT_SETTING_KEYS.instructions, 'Never mind');

    // Task chats have a default agent of their own, apart from the main chat's.
    const taskChats = screen.getByRole('region', { name: 'Task chats' });
    fireEvent.click(within(taskChats).getByRole('button', { name: 'Choose the agent task chats run' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Pi/ }));
    expect(window.api.globalSettings.set).toHaveBeenCalledWith(CHAT_SETTING_KEYS.taskAgent, 'pi');
    expect(window.api.globalSettings.set).not.toHaveBeenCalledWith(HOME_CHAT_SETTING_KEYS.agent, 'pi');

    // Escape leaves settings for the chat.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useAppStore.getState().selection).toEqual({ kind: 'chat' });
  });

  test('shows what it waits on you for one card at a time above the composer, a line each where asked, and marks the row', async () => {
    // Its own asks are in its transcript, as the main process puts them there.
    const asked = (askId: string, command: string, state: AskNode['state'], extra: Partial<AskNode> = {}) =>
      ({
        kind: 'ask',
        id: `ask-${askId}`,
        parentId: null,
        createdAt: 1,
        askId,
        command,
        name: command,
        state,
        ...extra,
      }) as AskNode;
    const own = (askState: AskNode['state'], pushState: AskNode['state'], logState: AskNode['state']) => [
      ...(transcript().map((n) => (n.id === 't4' ? { ...n, status: 'completed' } : n)) as ChatNode[]),
      asked('d-ask', 'gh pr list', askState, {
        message: 'needs your GitHub sign-in',
        ...(askState === 'exited' && { exitCode: 0, output: '#12 Settings storage' }),
      }),
      asked('d-push', 'git push', pushState),
      asked('d-log', 'git log', logState),
    ];
    adopt(own('pending', 'pending', 'pending'), { status: 'idle' });
    // A worker Chat started, in a sandbox, with a request Chat left to the user: Chat's to put to them, not a card here.
    useHomeChatStore.setState({ following: { [CURRENT]: [{ projectPath: '/code/alpha', taskNumber: 12 }] } });
    act(() =>
      useChatStore.getState().adopt({
        info: {
          ...INFO,
          id: 'pty-12',
          role: 'card',
          label: 'Settings storage',
          taskId: 12,
          projectPath: '/code/alpha',
          sandbox: { provider: 'nono', settings: '/code/alpha' },
        },
        nodes: [
          {
            kind: 'request',
            id: 'req-1',
            parentId: null,
            createdAt: 1,
            request: 'approval',
            title: 'Delete old.test.tsx',
            detail: 'rm src/old.test.tsx',
            options: [
              { id: 'allow', label: 'Allow', kind: 'allow_once' },
              { id: 'deny', label: 'Deny', kind: 'reject_once' },
            ],
            questions: [],
            status: 'pending',
          } as ChatNode,
        ],
        seq: 1,
      }),
    );
    // What Chat set off, as the main process holds it.
    let pushDecisions: (decisions: Decision[]) => void = () => {};
    vi.mocked(window.api.decisions.onChange).mockImplementation((listener) => {
      pushDecisions = listener;
      return () => {};
    });
    const held: Decision[] = [
      {
        id: 'd-ask',
        from: CURRENT,
        at: 1,
        kind: 'ask',
        ask: { command: 'gh pr list', cwd: '/chat' },
        message: 'needs your GitHub sign-in',
      },
      {
        id: 'd-push',
        from: CURRENT,
        at: 2,
        kind: 'ask',
        ask: { command: 'git push', cwd: '/code/alpha' },
      },
      { id: 'd-log', from: CURRENT, at: 3, kind: 'ask', ask: { command: 'git log', cwd: '/code/alpha' } },
    ];
    vi.mocked(window.api.decisions.list).mockResolvedValueOnce(held);
    const stopListening = listenForDecisions();
    render(<App />);
    act(() => useAppStore.getState().select({ kind: 'chat' }));

    const card = () => {
      const cards = [...document.querySelectorAll<HTMLElement>('[data-chat-decision]')];
      if (cards.length !== 1) throw new Error(`${cards.length} cards`);
      return cards[0];
    };
    await waitFor(() => expect(card().textContent).toContain('gh pr list'));
    expect(card().textContent).toContain('needs your GitHub sign-in');
    expect(card().textContent).toContain('1 of 3');
    expect(screen.queryByText('rm src/old.test.tsx')).toBeNull();
    for (const command of ['gh pr list', 'git push', 'git log']) {
      expect(screen.getByRole('button', { name: new RegExp(`Asked to run ${command}.*Waiting on you`) })).toBeTruthy();
    }

    // The row of the conversation carries a dot while anything waits.
    const group = screen
      .getByRole('complementary', { name: 'Sidebar' })
      .querySelector<HTMLElement>('[data-group="home-chat"]')!;
    expect(within(group).getByLabelText('3 waiting on you')).toBeTruthy();

    // Stepped through, each takes the one place in turn.
    expect(within(card()).getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', true);
    fireEvent.click(within(card()).getByRole('button', { name: 'Next' }));
    expect(card().textContent).toMatch(/2 of 3.*git push/);
    fireEvent.click(within(card()).getByRole('button', { name: 'Next' }));
    expect(card().textContent).toMatch(/3 of 3.*git log/);
    expect(within(card()).getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true);
    fireEvent.click(within(card()).getByRole('button', { name: 'Previous' }));

    // Answering a card answers the main process, and the next takes its place at once.
    fireEvent.click(within(card()).getByRole('button', { name: 'Decline' }));
    expect(window.api.decisions.decide).toHaveBeenCalledWith('d-push', { kind: 'decline' });
    await waitFor(() => expect(card().textContent).toMatch(/2 of 2.*git log/));
    fireEvent.click(within(card()).getByRole('button', { name: 'Run' }));
    expect(window.api.decisions.decide).toHaveBeenCalledWith('d-log', { kind: 'run', privately: false });
    await waitFor(() => expect(card().textContent).toContain('gh pr list'));
    expect(card().textContent).not.toMatch(/\d of \d/);
    fireEvent.click(within(card()).getByRole('button', { name: 'Run' }));
    expect(window.api.decisions.decide).toHaveBeenCalledWith('d-ask', { kind: 'run', privately: false });
    await waitFor(() => expect(document.querySelector('[data-waiting-area]')).toBeNull());
    act(() => pushDecisions([]));
    expect(useWaitingStore.getState().items).toEqual([]);
    stopListening();

    // Settled, each is a line where it was asked, and the one that ran opens to what it printed.
    // Told how they went, it reads each outcome once: an ask with no line of its own keeps the wake's.
    const outcome = (askId: string, text: string, command: string, said: string) => ({
      kind: 'decision' as const,
      text,
      command,
      outcome: said,
      askId,
    });
    adopt(
      [
        ...own('exited', 'declined', 'exited'),
        node({
          kind: 'user_message',
          id: 'wake-asks',
          text: 'the user ran `gh pr list`',
          attachments: [],
          delivery: 'prompt',
          wake: true,
          notes: [
            outcome('d-ask', 'needs your GitHub sign-in', 'gh pr list', 'Ran'),
            outcome('d-push', 'Run git push', 'git push', 'Declined'),
            outcome('d-earlier', 'Run make sign', 'make sign', 'Ran'),
          ],
        }),
      ],
      { status: 'idle' },
    );
    expect(document.querySelector('[data-chat-decision]')).toBeNull();
    expect(screen.queryByRole('button', { name: /needs your GitHub sign-in/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /git push/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Run make sign.*Ran/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Declined git push' })).toBeTruthy();
    const ran = screen.getByRole('button', { name: /^Ran gh pr list/ });
    expect(ran.textContent).not.toMatch(/exit/);
    fireEvent.click(ran);
    expect(screen.getByText('#12 Settings storage')).toBeTruthy();
    expect(screen.getByText('exit 0')).toBeTruthy();

    // Woken for it, Chat shows the request as a line, with nothing to answer it by.
    const request = useChatStore.getState().sessions['pty-12'].nodes[0] as RequestNode;
    adopt(
      [
        ...transcript(),
        node({
          kind: 'user_message',
          id: 'wake-1',
          text: 'Settings storage asked for approval',
          attachments: [],
          delivery: 'prompt',
          wake: true,
          notes: [
            {
              kind: 'event',
              text: 'Settings storage asked for approval',
              request: { session: 'pty-12', name: 'Settings storage (T-12)', node: request },
            },
          ],
        }),
      ],
      { status: 'idle' },
    );
    expect(screen.getByRole('button', { name: 'Settings storage asked for approval' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  test("a worker's ask shows in the chat that follows its task, toasted only while that is off screen, and nothing of its run once decided", async () => {
    adopt(transcript(), { status: 'idle' });
    useHomeChatStore.setState({ following: { [CURRENT]: [{ projectPath: '/code/alpha', taskNumber: 12 }] } });
    useTerminalStore.getState().addTerminal('/code/alpha', 'pty-12', {
      ...DEFAULT_DISPLAY_STATE,
      ptyId: 'pty-12',
      projectPath: '/code/alpha',
      taskId: 12,
      label: 'Settings storage',
    });
    let pushDecisions: (decisions: Decision[]) => void = () => {};
    vi.mocked(window.api.decisions.onChange).mockImplementation((listener) => {
      pushDecisions = listener;
      return () => {};
    });
    vi.mocked(window.api.decisions.list).mockResolvedValueOnce([
      { id: 'd-worker', from: 'pty-12', at: 1, kind: 'ask', ask: { command: 'npm publish', cwd: '/code/alpha' } },
    ]);
    const stopListening = listenForDecisions();
    render(
      <>
        <App />
        <WaitingToasts />
      </>,
    );
    act(() => useAppStore.getState().select({ kind: 'chat' }));

    const card = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[data-chat-decision]')];
      if (found.length !== 1) throw new Error('no card yet');
      return found[0];
    });
    expect(card.textContent).toContain('npm publish');
    expect(screen.getAllByText('npm publish')).toHaveLength(1);

    act(() => useAppStore.getState().select({ kind: 'none' }));
    await waitFor(() => expect(screen.getAllByText('npm publish')).toHaveLength(1));
    expect(document.querySelector('[data-chat-decision]')).toBeNull();

    // Run, it is the worker's to show: Chat has nothing of it while it runs or once it ends.
    act(() => useAppStore.getState().select({ kind: 'chat' }));
    const again = await waitFor(() => document.querySelector<HTMLElement>('[data-chat-decision]')!);
    fireEvent.click(within(again).getByRole('button', { name: 'Run' }));
    expect(window.api.decisions.decide).toHaveBeenCalledWith('d-worker', { kind: 'run', privately: false });
    act(() => pushDecisions([]));
    const run = { askId: 'd-worker', name: 'npm publish', command: 'npm publish', private: false, startedAt: 1 };
    act(() => useTerminalStore.getState().updateDisplay('pty-12', { askRuns: [{ ...run, status: 'running' }] }));
    await waitFor(() => expect(document.querySelector('[data-waiting-area]')).toBeNull());
    expect(screen.queryByText(/npm publish/)).toBeNull();
    act(() =>
      useTerminalStore.getState().updateDisplay('pty-12', {
        askRuns: [{ ...run, status: 'success', exitCode: 0, endedAt: 2, output: '+ pkg' }],
      }),
    );
    expect(screen.queryByText(/npm publish/)).toBeNull();
    stopListening();
  });
});

describe("Chat's list in the sidebar", () => {
  test('fades the end that has more past it, so a list left scrolled down still shows there are newer chats above', () => {
    useHomeChatStore.getState().set({
      currentId: 'home-0',
      chats: Array.from({ length: 10 }, (_, i) => ({
        id: `home-${i}`,
        title: `Conversation ${i}`,
        createdAt: '2026-11-10T00:00:00Z',
        activeAt: 10 - i,
      })),
      following: {},
    });
    // jsdom lays nothing out: ten rows of 28px in a box six rows tall.
    const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(280);
    const box = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(168);
    try {
      render(<App />);
      const list = document.querySelector<HTMLElement>('[data-chat-list]')!;
      const fade = () => list.style.maskImage;
      // At the top, only the bottom fades: there is more below, nothing above.
      expect(fade()).toContain('transparent, black 0px');
      expect(fade()).toContain('calc(100% - 28px)');

      // Scrolled partway, both ends do.
      list.scrollTop = 60;
      fireEvent.scroll(list);
      expect(fade()).toContain('transparent, black 28px');
      expect(fade()).toContain('calc(100% - 28px)');

      // At the bottom, only the top: the newer chats are above.
      list.scrollTop = 112;
      fireEvent.scroll(list);
      expect(fade()).toContain('transparent, black 28px');
      expect(fade()).not.toContain('calc(100% - 28px)');

      // Back at the top, the hint goes with it.
      list.scrollTop = 0;
      fireEvent.scroll(list);
      expect(fade()).toContain('transparent, black 0px');
    } finally {
      tall.mockRestore();
      box.mockRestore();
    }
  });
});
