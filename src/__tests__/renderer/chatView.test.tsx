import { describe, test, expect, beforeEach, onTestFinished, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';

import { ChatView } from '../../components/chat/ChatView';
import { ChatSettingsSection } from '../../components/chat/ChatSettingsSection';
import { applyChatSettings } from '../../components/chat/chatActions';
import { useChatStore, listenForChatEvents } from '../../stores/chatStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useShortcutStore } from '../../stores/shortcutStore';
import {
  NO_CAPABILITIES,
  applyChatEvent,
  type ChatEvent,
  type ChatNode,
  type ChatSessionInfo,
  type McpAction,
  type SequencedChatEvent,
} from '../../chat/model';

// xterm cannot construct under jsdom; the chat view never touches a terminal.
vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
}));

const ID = 'pty-chat';

/**
 * The host's side of the IPC contract, kept honest: every change is an event
 * with the next sequence number, pushed to whoever listens, and a snapshot is
 * the state those events produce.
 */
function fakeHost(info: ChatSessionInfo, nodes: ChatNode[]) {
  const state = { info, nodes: [...nodes] };
  let seq = 0;
  let listener: ((id: string, event: SequencedChatEvent) => void) | null = null;
  const emit = (event: ChatEvent) => {
    applyChatEvent(state, event);
    listener?.(ID, { seq: ++seq, event });
  };
  window.api.chat.onEvent = vi.fn((callback) => {
    listener = callback;
    return () => (listener = null);
  });
  window.api.chat.snapshot = vi.fn(async () => ({ info: state.info, nodes: state.nodes, seq }));
  window.api.chat.prompt = vi.fn(async (_id, input) => {
    emit({
      type: 'node',
      node: {
        id: `user-${seq}`,
        kind: 'user_message',
        parentId: null,
        createdAt: 0,
        text: input.text,
        attachments: [],
        delivery: 'prompt',
      },
    });
    emit({ type: 'session', patch: { status: 'running' } });
    return `user-${seq}`;
  });
  window.api.chat.answer = vi.fn(async (_id, requestId, answer) => {
    const node = state.nodes.find((n) => n.id === requestId);
    if (!node || node.kind !== 'request') return false;
    emit({ type: 'node', node: { ...node, status: 'answered', answer } });
    return true;
  });
  return { emit };
}

const INFO: ChatSessionInfo = {
  id: ID,
  agent: 'claude',
  agentSessionId: 'abc',
  projectPath: '/p',
  cwd: '/p',
  worktreePath: null,
  sandbox: null,
  taskId: 1,
  status: 'idle',
  capabilities: { ...NO_CAPABILITIES, interrupt: true, commands: true, models: true, modes: true },
  models: [
    { id: 'default', label: 'Default (recommended)', standsFor: 'Sonnet' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'opus', label: 'Opus' },
  ],
  model: 'default',
  efforts: [],
  modes: [
    { id: 'default', label: 'Ask' },
    { id: 'acceptEdits', label: 'Accept edits' },
  ],
  mode: 'default',
  commands: [
    { name: 'review', description: 'Review the diff' },
    { name: 'compact', description: 'Compact the conversation' },
  ],
};

const NODES: ChatNode[] = [
  {
    id: 'u1',
    kind: 'user_message',
    parentId: null,
    createdAt: 0,
    text: 'Fix the login bug',
    attachments: [],
    delivery: 'prompt',
  },
  {
    id: 'a1',
    kind: 'assistant_message',
    parentId: null,
    createdAt: 0,
    text: 'Looking at **auth.ts** now.',
    status: 'completed',
  },
  {
    id: 't1',
    kind: 'tool_call',
    parentId: null,
    createdAt: 0,
    tool: 'command',
    name: 'Bash',
    title: 'Run the tests',
    input: {},
    command: 'npm test',
    output: '3 passing',
    files: [],
    status: 'completed',
  },
  // A turn that fans out: four subagents at once, each a few steps in. Agent 1
  // has finished; agent 2 runs in the background, so its launch call is done
  // while it is not.
  ...[1, 2, 3, 4].flatMap((n): ChatNode[] => [
    {
      id: `agent${n}`,
      kind: 'tool_call',
      parentId: null,
      createdAt: 0,
      tool: 'subagent',
      name: 'Agent',
      title: `Agent ${n}`,
      input: {},
      files: [],
      status: n <= 2 ? 'completed' : 'running',
    },
    {
      id: `task${n}`,
      kind: 'subagent',
      parentId: `agent${n}`,
      createdAt: 0,
      title: `Survey module ${n}`,
      status: n === 1 ? 'completed' : 'running',
    },
    ...[1, 2, 3].map((step): ChatNode => ({
      id: `agent${n}-step${step}`,
      kind: 'tool_call',
      parentId: `agent${n}`,
      createdAt: 0,
      tool: 'read',
      name: 'Read',
      title: `Read module${n}/file${step}.ts`,
      input: {},
      files: [],
      status: 'completed',
    })),
  ]),
];

beforeEach(async () => {
  useChatStore.setState({ sessions: {}, setup: {}, drafts: {} });
  useHomeChatStore.setState(useHomeChatStore.getInitialState());
  vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
  vi.mocked(window.api.globalSettings.set).mockResolvedValue({ success: true });
});

describe('chat view', () => {
  test('the send key chosen in settings decides what Enter does, and Shift+Enter always adds a line', async () => {
    const stored = new Map<string, string>();
    vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored.get(key));
    vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
      stored.set(key, value);
      return { success: true };
    });
    // jsdom has no execCommand; this is what the browser does with the one the composer uses.
    document.execCommand = (_command, _ui, text) => {
      const field = document.activeElement as HTMLTextAreaElement;
      fireEvent.change(field, { target: { value: field.value + text } });
      return true;
    };
    onTestFinished(() => void Reflect.deleteProperty(document, 'execCommand'));
    fakeHost(INFO, []);
    useChatStore.getState().adopt(await window.api.chat.snapshot(ID)!);
    useHomeChatStore.setState({ enabled: true });
    render(
      <>
        <ChatSettingsSection />
        <ChatView cardId={ID} />
      </>,
    );
    const composer = screen.getByLabelText('Message') as HTMLTextAreaElement;
    const press = (value: string, keys: object = {}) => {
      vi.mocked(window.api.chat.prompt).mockClear();
      composer.focus();
      fireEvent.change(composer, { target: { value } });
      // False when the composer took the key, true when it was left to the textarea.
      return fireEvent.keyDown(composer, { key: 'Enter', ...keys });
    };
    const expectSent = (text: string) =>
      waitFor(() =>
        expect(window.api.chat.prompt).toHaveBeenCalledWith(ID, { text, attachments: [], typed: true }, 'auto'),
      );
    const expectLineAdded = (text: string) => {
      expect(composer.value).toBe(`${text}\n`);
      expect(window.api.chat.prompt).not.toHaveBeenCalled();
    };
    const shiftNeverSends = () => {
      expect(press('one', { shiftKey: true })).toBe(true);
      expect(window.api.chat.prompt).not.toHaveBeenCalled();
      press('two', { shiftKey: true, ctrlKey: true });
      expectLineAdded('two');
    };

    shiftNeverSends();
    press('plain');
    await expectSent('plain');
    press('with the modifier', { ctrlKey: true });
    await expectSent('with the modifier');

    fireEvent.click(screen.getByRole('button', { name: 'Choose what sends a message' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ctrl Enter' }));
    expect(screen.getByText('Enter adds a line.')).toBeTruthy();

    shiftNeverSends();
    expect(press('plain')).toBe(true);
    expect(window.api.chat.prompt).not.toHaveBeenCalled();
    press('with the modifier', { ctrlKey: true });
    await expectSent('with the modifier');
    press('/comp');
    await expectSent('/compact');

    useHomeChatStore.setState({ sendKey: 'enter' });
    await applyChatSettings();
    expect(useHomeChatStore.getState().sendKey).toBe('mod-enter');
  });

  test('renders the transcript, answers an approval, and sends what is typed — commands included', async () => {
    const host = fakeHost(INFO, NODES);
    listenForChatEvents();
    useChatStore.getState().adopt(await window.api.chat.snapshot(ID)!);
    render(<ChatView cardId={ID} />);

    expect(screen.getByText('Fix the login bug')).toBeTruthy();
    expect(screen.getByText('auth.ts').tagName).toBe('STRONG');

    // A finished turn's work is one closed line above its reply; opened, each tool call is a line of its own.
    expect(screen.queryByRole('button', { name: /Run the tests/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Ran 1 command/ }));
    expect(screen.queryByText('3 passing')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Run the tests/ }));
    expect(screen.getByText('3 passing')).toBeTruthy();
    expect(screen.getByText('$ npm test')).toBeTruthy();

    // The agent blocks on a person; answering it resolves the request on the host.
    act(() =>
      host.emit({
        type: 'node',
        node: {
          id: 'r1',
          kind: 'request',
          parentId: null,
          createdAt: 0,
          request: 'approval',
          title: "python3 - <<'EOF'\nimport shutil; shutil.rmtree('build')\nEOF",
          options: [
            { id: 'allow', label: 'Allow', kind: 'allow_once' },
            { id: 'deny', label: 'Deny', kind: 'reject_once' },
          ],
          questions: [],
          status: 'pending',
        },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(window.api.chat.answer).toHaveBeenCalledWith(ID, 'r1', { kind: 'option', optionId: 'allow' });
    // Allowed, it leaves the transcript at once: the step it gated is the record.
    await waitFor(() => expect(screen.queryByText(/shutil/)).toBeNull());
    expect(screen.queryByRole('button', { name: /Allowed$/ })).toBeNull();

    // A refusal stays as one line, naming the command by what the agent said it does.
    act(() => {
      host.emit({
        type: 'node',
        node: {
          id: 'c2',
          kind: 'tool_call',
          parentId: null,
          createdAt: 0,
          tool: 'command',
          name: 'Bash',
          title: 'List the open tasks',
          command: 'ouijit task list | jq \'[.[] | select(.status != "done")]\'',
          input: {},
          files: [],
          status: 'completed',
        },
      });
      host.emit({
        type: 'node',
        node: {
          id: 'r2',
          kind: 'request',
          parentId: null,
          createdAt: 0,
          request: 'approval',
          title: 'ouijit task list | jq \'[.[] | select(.status != "done")]\'',
          toolCallId: 'c2',
          options: [{ id: 'deny', label: 'Deny', kind: 'reject_once' }],
          questions: [],
          status: 'answered',
          answer: { kind: 'option', optionId: 'deny' },
        },
      });
    });
    const declined = await screen.findByRole('button', { name: /^List the open tasksDeclined$/ });
    fireEvent.click(declined);
    expect(screen.getByText(/select\(\.status != "done"\)/)).toBeTruthy();

    // A slash opens the agent's commands; Tab takes the highlighted one.
    const composer = screen.getByLabelText('Message');
    fireEvent.change(composer, { target: { value: '/re' } });
    expect(screen.getByRole('option', { name: /\/review/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /\/compact/ })).toBeNull();
    fireEvent.keyDown(composer, { key: 'Tab' });
    expect((composer as HTMLTextAreaElement).value).toBe('/review ');

    fireEvent.change(composer, { target: { value: 'and add a test' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        ID,
        { text: 'and add a test', attachments: [], typed: true },
        'auto',
      ),
    );
    expect(await screen.findByText('and add a test')).toBeTruthy();
    expect((composer as HTMLTextAreaElement).value).toBe('');

    // A command the chat does not list belongs to the agent's terminal: it is
    // not sent, and the composer offers the terminal instead.
    vi.mocked(window.api.chat.prompt).mockClear();
    fireEvent.change(composer, { target: { value: '/login' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    expect(await screen.findByRole('button', { name: 'Open in terminal' })).toBeTruthy();
    expect(screen.getByText(/runs in Claude Code/)).toBeTruthy();
    expect(window.api.chat.prompt).not.toHaveBeenCalled();
    // A path is text, not a command.
    fireEvent.change(composer, { target: { value: '/Users/me/notes.md looks wrong' } });
    expect(screen.queryByRole('button', { name: 'Open in terminal' })).toBeNull();

    // A command that needs nothing more runs on Enter, without being filled in first.
    vi.mocked(window.api.chat.prompt).mockClear();
    fireEvent.change(composer, { target: { value: '/comp' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        ID,
        { text: '/compact', attachments: [], typed: true },
        'auto',
      ),
    );
    // After /model, the menu offers the models; the pointer moves the highlight, and Enter runs the one picked.
    fireEvent.change(composer, { target: { value: '/model ' } });
    expect(screen.getByRole('listbox', { name: 'Choose a model' })).toBeTruthy();
    fireEvent.mouseEnter(screen.getByRole('option', { name: 'Opus' }));
    expect(screen.getByRole('option', { name: 'Opus' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        ID,
        { text: '/model opus', attachments: [], typed: true },
        'auto',
      ),
    );

    // While the agent works, the composer offers Stop.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy());
    // Escape with the menu open closes the menu; it does not stop the agent.
    const interrupts = vi.mocked(window.api.chat.interrupt).mock.calls.length;
    fireEvent.change(composer, { target: { value: '/' } });
    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeTruthy();
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(window.api.chat.interrupt).toHaveBeenCalledTimes(interrupts);
    fireEvent.change(composer, { target: { value: '' } });
    // Escape stops the agent until another key is set to, and then only that one does.
    act(() => useShortcutStore.getState().assign('stop-agent', 'Ctrl+Escape'));
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(window.api.chat.interrupt).toHaveBeenCalledTimes(interrupts);
    fireEvent.keyDown(composer, { key: 'Escape', ctrlKey: true });
    expect(window.api.chat.interrupt).toHaveBeenCalledTimes(interrupts + 1);
    // It stops even where the composer has its own use for the key.
    act(() => useShortcutStore.getState().assign('stop-agent', 'Ctrl+Alt+ArrowUp'));
    fireEvent.keyDown(composer, { key: 'ArrowUp', ctrlKey: true, altKey: true });
    expect(window.api.chat.interrupt).toHaveBeenCalledTimes(interrupts + 2);
    expect((composer as HTMLTextAreaElement).value).toBe('');
    act(() => useShortcutStore.getState().reset('stop-agent'));
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(window.api.chat.interrupt).toHaveBeenCalledTimes(interrupts + 3);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(window.api.chat.interrupt).toHaveBeenCalledTimes(interrupts + 4);
    expect(window.api.chat.interrupt).toHaveBeenCalledWith(ID);

    // An attached image shows as itself, in the composer; another file is its name.
    vi.mocked(window.api.task.saveAttachment).mockImplementation(async (_data, name) => ({
      success: true,
      path: `/data/attachments/att-${name}`,
    }));
    vi.mocked(window.api.chat.attachmentPreview).mockResolvedValue('data:image/png;base64,AAAA');
    fireEvent.drop(composer, {
      dataTransfer: { files: [new File(['png'], 'shot.png'), new File(['txt'], 'notes.txt')] },
    });
    expect((await screen.findByRole('img', { name: 'shot.png' })).getAttribute('src')).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(screen.getByText('notes.txt')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'notes.txt' })).toBeNull();
    expect(window.api.chat.attachmentPreview).toHaveBeenCalledTimes(1);
    expect(window.api.chat.attachmentPreview).toHaveBeenCalledWith('/data/attachments/att-shot.png');
    for (const name of ['shot.png', 'notes.txt'])
      fireEvent.click(screen.getByRole('button', { name: `Remove ${name}` }));

    // Subagents launched together are one line of counts, each one a line of
    // its own inside: its task, its latest step while it runs, and a count.
    expect(screen.getByText('4 subagents')).toBeTruthy();
    expect(screen.getByText('3 running · 1 done')).toBeTruthy();
    expect(screen.queryByText('Survey module 4')).toBeNull();
    fireEvent.click(screen.getByText('4 subagents'));
    expect(screen.getByText('Survey module 4')).toBeTruthy();
    expect(screen.getByText('Read module4/file3.ts')).toBeTruthy();
    expect(screen.queryByText('Read module4/file1.ts')).toBeNull();
    expect(screen.queryByText('Read module1/file3.ts')).toBeNull();
    expect(screen.getAllByText('3 steps')).toHaveLength(4);
    fireEvent.click(screen.getByText('Survey module 4'));
    expect(screen.getByText('Read module4/file1.ts')).toBeTruthy();

    // Work the agent leaves running is listed above the composer: how long it has run,
    // its latest output a click away, a stop, and a tag on the call that started it.
    const started = Date.now() - 125_000;
    vi.mocked(window.api.chat.backgroundOutput).mockResolvedValue('compiling\nready on :5173\n');
    act(() =>
      host.emit({
        type: 'session',
        patch: {
          status: 'idle',
          background: [
            { id: 'bash-1', kind: 'shell', description: 'npm run dev', startedAt: started, toolCallId: 't1' },
          ],
        },
      }),
    );
    const dev = await screen.findByRole('button', { name: /^npm run dev\s?· 2m$/ });
    fireEvent.click(dev);
    expect(await screen.findByText(/ready on :5173/)).toBeTruthy();
    expect(window.api.chat.backgroundOutput).toHaveBeenCalledWith(ID, 'bash-1');
    fireEvent.click(screen.getByRole('button', { name: 'Stop npm run dev' }));
    expect(window.api.chat.stopBackground).toHaveBeenCalledWith(ID, 'bash-1');
    // Taken at once: the row says so, with no second stop to press.
    expect(screen.getByText('Stopping')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop npm run dev' })).toBeNull();
    // Several fold behind a count, naming the newest, until opened.
    act(() =>
      host.emit({
        type: 'session',
        patch: {
          background: [1, 2, 3, 4, 5].map((n) => ({
            id: `agent-${n}`,
            kind: 'agent' as const,
            description: `Survey ${n}`,
            startedAt: started + n * 1000,
          })),
        },
      }),
    );
    expect(screen.queryByRole('button', { name: 'Stop Survey 5' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^5 in background · Survey 5/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop Survey 5' }));
    expect(window.api.chat.stopBackground).toHaveBeenCalledWith(ID, 'agent-5');
    act(() => host.emit({ type: 'session', patch: { background: [] } }));
    expect(screen.queryByRole('list', { name: 'Running in the background' })).toBeNull();

    // What the agent thought folds to a line with the rest of its work, opened as plain text.
    act(() => {
      host.emit({ type: 'session', patch: { status: 'idle' } });
      host.emit({
        type: 'node',
        node: {
          kind: 'reasoning',
          id: 'think-1',
          parentId: null,
          createdAt: Date.now() - 12_000,
          endedAt: Date.now(),
          text: 'Keeping the reply short, since they only said hi.',
          status: 'completed',
        },
      });
      host.emit({
        type: 'node',
        node: {
          kind: 'assistant_message',
          id: 'hi-1',
          parentId: null,
          createdAt: Date.now(),
          text: 'Hi.',
          status: 'completed',
        },
      });
    });
    expect(screen.queryByText('Keeping the reply short, since they only said hi.')).toBeNull();
    const thought = screen.getAllByRole('button', { name: /^Thought/ }).at(-1)!;
    // How long it thought follows the line, as every duration does.
    expect(thought.textContent).toBe('Thought · 12s');
    expect(thought.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(thought);
    expect(screen.getByText('Keeping the reply short, since they only said hi.')).toBeTruthy();

    // Model and mode share one button that names the model, the real one
    // behind an alias; the menu lists the settings, and each opens to its options.
    const settings = screen.getByRole('button', { name: 'Agent settings' });
    expect(settings.textContent).toBe('Sonnet');
    fireEvent.click(settings);
    expect(screen.queryByRole('menuitemradio', { name: 'Opus' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Model/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Opus' }));
    expect(window.api.chat.setModel).toHaveBeenCalledWith(ID, 'opus');
    fireEvent.click(settings);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Mode(?!l)/ }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Accept edits' }));
    expect(window.api.chat.setMode).toHaveBeenCalledWith(ID, 'acceptEdits');
  });
});

describe('reading back up the transcript', () => {
  test('keeps following until the reader scrolls up, then stays where they are as output arrives, and goes back down when a message is sent', () => {
    const shown: ChatNode[] = [...NODES];
    const add = (node: ChatNode) =>
      act(() => {
        shown.push(node);
        useChatStore.getState().adopt({ info: INFO, nodes: [...shown], seq: shown.length });
      });
    act(() => useChatStore.getState().adopt({ info: INFO, nodes: [...shown], seq: 0 }));
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000);
    // jsdom has no layout, so the content growing is said by hand.
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const grew = () => act(() => observers.forEach((callback) => callback([], {} as ResizeObserver)));
    try {
      const { container } = render(<ChatView cardId={ID} />);
      const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
      expect(scroller.scrollTop).toBe(2000);

      // Moved without the reader, as a resize or the card being hidden moves it, it goes on following.
      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);
      grew();
      expect(scroller.scrollTop).toBe(2000);

      fireEvent.wheel(scroller, { deltaY: -120 });
      scroller.scrollTop = 300;
      fireEvent.scroll(scroller);

      expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
      add({ kind: 'assistant_message', id: 'more', parentId: null, createdAt: 0, text: 'More.', status: 'completed' });
      height.mockReturnValue(2400);
      grew();
      expect(scroller.scrollTop).toBe(300);
      // What arrived below is marked on the way back down, which follows again once taken.
      fireEvent.click(screen.getByRole('button', { name: 'Jump to new messages' }));
      expect(scroller.scrollTop).toBe(2400);
      expect(screen.queryByRole('button', { name: /^Jump to/ })).toBeNull();
      fireEvent.wheel(scroller, { deltaY: -120 });
      scroller.scrollTop = 300;
      fireEvent.scroll(scroller);
      // A message that only wakes Chat is not the reader's.
      add({
        kind: 'user_message',
        id: 'woken',
        parentId: null,
        createdAt: 0,
        text: 'Ouijit: T-3 finished',
        attachments: [],
        delivery: 'prompt',
        wake: true,
      } as ChatNode);
      expect(scroller.scrollTop).toBe(300);

      add({
        kind: 'user_message',
        id: 'sent',
        parentId: null,
        createdAt: 0,
        text: 'And the tests?',
        attachments: [],
        delivery: 'prompt',
      });
      expect(scroller.scrollTop).toBe(2400);
    } finally {
      height.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  test('a long conversation draws its latest turns, and earlier ones as the reader scrolls up to them, where they were', () => {
    const turn = (n: number): ChatNode[] => [
      {
        kind: 'user_message',
        id: `q${n}`,
        parentId: null,
        createdAt: 0,
        text: `Question ${n}`,
        attachments: [],
        delivery: 'prompt',
      },
      {
        kind: 'assistant_message',
        id: `a${n}`,
        parentId: null,
        createdAt: 0,
        text: `Answer ${n}`,
        status: 'completed',
      },
    ];
    const shown = Array.from({ length: 100 }, (_, n) => turn(n)).flat();
    const adopt = () => act(() => useChatStore.getState().adopt({ info: INFO, nodes: [...shown], seq: shown.length }));
    adopt();
    // jsdom has no layout: each turn drawn is 40px tall, unless held still.
    let still: number | null = null;
    const drawn = () => document.querySelectorAll('.chat-turns > div').length * 40;
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => still ?? drawn());
    const screenHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const grew = () => act(() => observers.forEach((callback) => callback([], {} as ResizeObserver)));
    try {
      const { container } = render(<ChatView cardId={ID} />);
      const scroller = container.querySelector<HTMLElement>('.overflow-y-auto')!;
      expect(screen.getByText('Answer 99')).toBeTruthy();
      expect(screen.getByText('Answer 70')).toBeTruthy();
      expect(screen.queryByText('Answer 69')).toBeNull();

      // Scrolled up near the top, the page before is drawn above, and the reader stays on what they were reading.
      expect(height.getMockImplementation()!.call(scroller)).toBe(1200);
      fireEvent.wheel(scroller, { deltaY: -120 });
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);
      expect(screen.getByText('Answer 40')).toBeTruthy();
      expect(screen.queryByText('Answer 39')).toBeNull();
      expect(scroller.scrollTop).toBe(2400 - 1100);
      grew();
      expect(scroller.scrollTop).toBe(1300);
      expect(screen.queryByRole('button', { name: 'Jump to new messages' })).toBeNull();

      // A page that takes no room leaves nothing behind to move the reader later.
      still = 2400;
      fireEvent.wheel(scroller, { deltaY: -120 });
      scroller.scrollTop = 600;
      fireEvent.scroll(scroller);
      expect(screen.getByText('Answer 10')).toBeTruthy();
      expect(scroller.scrollTop).toBe(600);
      still = null;
      grew();
      expect(scroller.scrollTop).toBe(600);

      // What arrives meanwhile takes nothing away from above them.
      shown.push(turn(100)[1]);
      adopt();
      expect(screen.getByText('Answer 10')).toBeTruthy();

      // Back at the bottom, it moves on with the conversation, so it stays as quick to draw.
      fireEvent.click(screen.getByRole('button', { name: /^Jump to/ }));
      for (let n = 101; n < 140; n++) shown.push(...turn(n));
      adopt();
      expect(screen.getByText('Answer 139')).toBeTruthy();
      expect(screen.queryByText('Answer 100')).toBeNull();
    } finally {
      height.mockRestore();
      screenHeight.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('a long fold', () => {
  test('an opened fold too tall for the screen fades out, and Show more lets it down a step at a time', async () => {
    fakeHost(INFO, NODES);
    listenForChatEvents();
    useChatStore.getState().adopt(await window.api.chat.snapshot(ID)!);
    const tall = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
    try {
      render(<ChatView cardId={ID} />);
      fireEvent.click(screen.getByRole('button', { name: /^Ran 1 command/ }));
      const shown = () => screen.getByRole('button', { name: /Run the tests/ }).closest('[style]') as HTMLElement;
      expect(shown().style.maxHeight).toBe('480px');
      expect(shown().style.maskImage).toContain('linear-gradient');
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      expect(shown().style.maxHeight).toBe('960px');
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
      expect(shown().style.maskImage).toBe('');
    } finally {
      tall.mockRestore();
    }
  });
});

describe('a fold opened while the agent works', () => {
  test('shows the newest steps and follows them until the reader scrolls up, with earlier ones a screenful at a time', async () => {
    const steps: ChatNode[] = [];
    const step = (n: number): ChatNode => ({
      id: `s${n}`,
      kind: 'tool_call',
      parentId: null,
      createdAt: 0,
      tool: 'command',
      name: 'Bash',
      title: `Step ${n}`,
      input: {},
      command: `echo ${n}`,
      output: '',
      files: [],
      status: 'completed',
    });
    const show = (status: ChatSessionInfo['status'], extra: ChatNode[] = []) =>
      act(() =>
        useChatStore.getState().adopt({ info: { ...INFO, status }, nodes: [NODES[0], ...steps, ...extra], seq: 0 }),
      );
    // jsdom has no layout: each step is as tall as this says, and the chat is far taller than its screen.
    let stepHeight = 100;
    let chatHeight = 5000;
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.parentElement?.classList.contains('justify-end') ? steps.length * stepHeight : chatHeight;
    });
    const screenHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
    const drawnHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(500);
    // Every button sits just above the bottom of the 500px screen.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.tagName === 'BUTTON' ? new DOMRect(0, 420, 400, 20) : new DOMRect(0, 0, 400, 500);
    });
    const observers = new Set<ResizeObserverCallback>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {
          observers.add(callback);
        }
        observe() {}
        disconnect() {
          observers.delete(this.callback);
        }
      },
    );
    const resized = () => act(() => observers.forEach((callback) => callback([], {} as ResizeObserver)));
    const arrive = (count: number) => {
      for (let n = 0; n < count; n++) steps.push(step(steps.length + 1));
      show('running');
      resized();
    };
    const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    const line = () => screen.getByRole('status', { name: 'Working' }).querySelector('button')!;
    const box = () =>
      screen.getByRole('button', { name: /^Step 1\b/ }).closest<HTMLElement>('.overflow-hidden.flex-col')!;
    const hiddenAbove = () => parseFloat((box().firstElementChild as HTMLElement).style.marginTop) * -1;
    const earlier = () => screen.queryByRole('button', { name: 'Show earlier' });
    try {
      arrive(15);
      const { container } = render(<ChatView cardId={ID} />);
      const scroller = container.querySelector<HTMLElement>('.chat-scrollable')!;
      const scrollUp = () => {
        fireEvent.wheel(scroller, { deltaY: -120 });
        scroller.scrollTop = 3000;
        fireEvent.scroll(scroller);
      };

      // Following, it stays one screenful tall with its end in view, whatever arrives.
      fireEvent.click(line());
      expect(earlier()).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
      arrive(5);
      expect(box().style.maxHeight).toBe('480px');

      // Scrolled up, what they were reading stays where it was: 2000px less a screenful is still above it.
      scrollUp();
      arrive(5);
      expect(box().style.maxHeight).toBe('');
      expect(hiddenAbove()).toBe(2000 - 480);
      arrive(5);
      expect(hiddenAbove()).toBe(2000 - 480);

      fireEvent.click(earlier()!);
      expect(hiddenAbove()).toBe(2000 - 960);
      for (let n = 0; n < 3; n++) fireEvent.click(earlier()!);
      expect(earlier()).toBeNull();
      expect(box().style.maskImage).toBe('');

      // Steps that get shorter, as in a wider chat, leave the newest in view rather than nothing.
      fireEvent.click(line());
      fireEvent.click(line());
      arrive(0);
      expect(hiddenAbove()).toBe(3000 - 480);
      stepHeight = 50;
      resized();
      expect(hiddenAbove()).toBe(1500 - 480);
      stepHeight = 100;
      resized();

      // A little shorter, as when a command's running output goes, moves nothing.
      scrollUp();
      stepHeight = 97;
      const heldBefore = hiddenAbove();
      resized();
      expect(hiddenAbove()).toBe(heldBefore);
      stepHeight = 100;
      resized();

      // Opened again at the bottom it follows again, until a step in it is opened.
      fireEvent.click(line());
      fireEvent.click(screen.getByRole('button', { name: /^Jump to/ }));
      fireEvent.click(line());
      expect(box().style.maxHeight).toBe('480px');
      // How far the chat moves as a button shows `by` more below itself and then a step arrives.
      const opens = async (button: HTMLElement, by: number) => {
        const at = scroller.scrollTop;
        fireEvent.click(button);
        chatHeight += by;
        resized();
        await nextFrame();
        chatHeight += 100;
        resized();
        return scroller.scrollTop - at;
      };
      // The line itself names the step too, once it has held the one before long enough to read.
      const last = () => within(box()).getByRole('button', { name: /^Step 30\b/ });
      const toBottom = () => {
        scroller.scrollTop = chatHeight - 500;
        fireEvent.scroll(scroller);
      };
      // What it opened is brought up into view, and further ones too, but never past the button itself.
      toBottom();
      expect(await opens(last(), 300)).toBe(300 - 60);
      expect(await opens(last(), 200)).toBe(200 - 60);
      expect(await opens(last(), 900)).toBe(420);
      expect(hiddenAbove()).toBe(3000 - 480);

      // Asked for from the bottom, earlier steps show where the reader is rather than off the top.
      toBottom();
      expect(await opens(earlier()!, 480)).toBe(0);
      expect(hiddenAbove()).toBe(3000 - 960);

      // Too little opened to leave the bottom, the chat still follows what comes next.
      toBottom();
      expect(await opens(last(), 20)).toBeGreaterThan(0);

      // The turn ending moves nothing, even on a line still following; opened after it, the fold starts at the first step.
      const reply: ChatNode = {
        id: 'done',
        kind: 'assistant_message',
        parentId: null,
        createdAt: 0,
        text: 'All done.',
        status: 'completed',
      };
      fireEvent.click(line());
      fireEvent.click(line());
      show('idle', [reply]);
      expect(box().style.maxHeight).toBe('480px');
      const finished = () => screen.getByRole('button', { name: /^Ran 30 commands/ });
      fireEvent.click(finished());
      fireEvent.click(finished());
      expect(earlier()).toBeNull();
      expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
    } finally {
      height.mockRestore();
      screenHeight.mockRestore();
      drawnHeight.mockRestore();
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('stopping a turn', () => {
  test('shows at once: what was streaming lands whole, the working line says Stopping, and the stop button goes', async () => {
    const reply = 'Here is the plan, still arriving a few characters at a time when the user pressed stop.';
    const text = `${reply}\n\nFirst the query, then the component.`;
    const live = (patch: Partial<ChatSessionInfo>, extra: ChatNode[] = []) =>
      act(() =>
        useChatStore
          .getState()
          .adopt({ info: { ...INFO, status: 'running', ...patch }, nodes: [...NODES, ...extra], seq: 0 }),
      );
    live({});
    render(<ChatView cardId={ID} />);
    live({}, [
      {
        id: 'u9',
        kind: 'user_message',
        parentId: null,
        createdAt: 0,
        text: 'Keep going',
        attachments: [],
        delivery: 'prompt',
      },
      { id: 'a9', kind: 'assistant_message', parentId: null, createdAt: 0, text, status: 'running' },
    ]);
    expect(screen.queryByText(reply)).toBeNull();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();

    live({ stopping: true }, [
      {
        id: 'u9',
        kind: 'user_message',
        parentId: null,
        createdAt: 0,
        text: 'Keep going',
        attachments: [],
        delivery: 'prompt',
      },
      { id: 'a9', kind: 'assistant_message', parentId: null, createdAt: 0, text, status: 'running' },
    ]);
    expect(screen.getByText(reply)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });
});

describe('compacting from chat', () => {
  test('says so below the last turn until the compaction lands', () => {
    const live = (patch: Partial<ChatSessionInfo>, extra: ChatNode[] = []) =>
      act(() => useChatStore.getState().adopt({ info: { ...INFO, ...patch }, nodes: [...NODES, ...extra], seq: 0 }));
    live({ status: 'idle' });
    render(<ChatView cardId={ID} />);
    live({ status: 'running', compacting: Date.now() });
    expect(screen.getByRole('status', { name: 'Working' }).textContent).toContain('Compacting');
    expect(screen.queryByText('Thinking')).toBeNull();

    live({ status: 'idle', compacting: null }, [
      { id: 'c1', kind: 'compaction', parentId: null, createdAt: 0, trigger: 'manual' },
    ]);
    expect(screen.queryByText('Compacting')).toBeNull();
    expect(screen.getByText('Context compacted')).toBeTruthy();
  });
});

describe('a background shell', () => {
  test('lives in the bar while it runs, with the step that started it reading as any step; on ending says how there a moment, then in the transcript for good, never both at once', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] });
    const at = Date.now();
    const call: ChatNode = {
      id: 'tool-build',
      kind: 'tool_call',
      parentId: null,
      createdAt: at,
      endedAt: at + 2_000,
      tool: 'command',
      title: 'Build the app',
      command: 'npm run make',
      status: 'completed',
      files: [],
      output: '',
    };
    const task = { id: 'b1', kind: 'shell' as const, description: 'Build the app', startedAt: at, toolCallId: call.id };
    const live = (patch: Partial<ChatSessionInfo>, extra: ChatNode[] = []) =>
      act(() =>
        useChatStore
          .getState()
          .adopt({ info: { ...INFO, status: 'idle', ...patch }, nodes: [...NODES, call, ...extra], seq: 0 }),
      );
    live({ background: [task] });
    render(<ChatView cardId={ID} />);
    // The step that started it is what the agent did, the same before and after the task ends.
    fireEvent.click(screen.getAllByRole('button', { name: /^Ran / }).at(-1)!);
    const step = () =>
      within(document.querySelector<HTMLElement>('.chat-turns')!)
        .getAllByRole('button', { name: /^Build the app/ })
        .find((button) => !button.closest('ul'))?.textContent;
    expect(step()).toBe('Build the app · 2s');

    const ended: ChatNode = {
      id: 'ended-b1',
      kind: 'notice',
      parentId: null,
      createdAt: at + 180_000,
      level: 'error',
      text: 'Build the app',
      ended: { taskId: 'b1', status: 'failed', ms: 180_000 },
    };
    const inTranscript = (name: string) =>
      [...document.querySelectorAll('.chat-turns div')].some(
        (el) => !el.closest('ul') && new RegExp(`^${name}\\s?· \\d+m$`).test(el.textContent ?? ''),
      );
    const inBar = () => screen.queryByRole('list', { name: 'Running in the background' });
    // The ending can arrive while the task is still listed; the bar has it, so the transcript waits.
    live({ background: [task] }, [ended]);
    expect(inTranscript('Build the app')).toBe(false);
    // Woken by the ending, the agent replies in the same turn.
    const reply: ChatNode = {
      id: 'reply-b1',
      kind: 'assistant_message',
      parentId: null,
      createdAt: at + 181_000,
      text: 'The build failed.',
      status: 'completed',
    };
    live({ background: [] }, [ended, reply]);
    expect(inBar()!.textContent).toMatch(/^Build the app\s?· 3m$/);
    expect(screen.queryByRole('button', { name: 'Stop Build the app' })).toBeNull();
    expect(inTranscript('Build the app')).toBe(false);

    // A moment later it folds away, and only then is the transcript's row there: the mark, the name, the time.
    act(() => vi.advanceTimersByTime(1600));
    expect(inBar()).toBeTruthy();
    expect(inTranscript('Build the app')).toBe(false);
    act(() => vi.advanceTimersByTime(200));
    expect(inBar()).toBeNull();
    expect(inTranscript('Build the app')).toBe(true);
    // It sits where it ended: before the reply it woke the agent for.
    const line = [...document.querySelectorAll('.chat-turns div')].find((el) =>
      /^Build the app\s?· 3m$/.test(el.textContent ?? ''),
    )!;
    expect(
      line.compareDocumentPosition(screen.getByText('The build failed.')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The reply ends the turn, so the work before it folds again.
    fireEvent.click(screen.getAllByRole('button', { name: /^Ran / }).at(-1)!);
    expect(step()).toBe('Build the app · 2s');

    // One the user stopped goes as soon as it ends: they already know how.
    const server = { id: 's1', kind: 'shell' as const, description: 'Dev server', startedAt: at };
    live({ background: [server] }, [ended, reply]);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Dev server' }));
    const stopped: ChatNode = {
      id: 'ended-s1',
      kind: 'notice',
      parentId: null,
      createdAt: at + 60_000,
      level: 'info',
      text: 'Dev server',
      ended: { taskId: 's1', status: 'stopped', ms: 60_000 },
    };
    live({ background: [] }, [ended, reply, stopped]);
    expect(inTranscript('Dev server')).toBe(false);
    act(() => vi.advanceTimersByTime(250));
    expect(inBar()).toBeNull();
    expect(inTranscript('Dev server')).toBe(true);
    vi.useRealTimers();
  });
});

describe('a message sent mid-turn', () => {
  test('waits under the step the agent is on, then the turn reads as if never broken', async () => {
    const user = (id: string, text: string, delivery: 'prompt' | 'steer'): ChatNode => ({
      id,
      kind: 'user_message',
      parentId: null,
      createdAt: 0,
      text,
      attachments: [],
      delivery,
    });
    const step = (id: string, status: 'running' | 'completed' = 'completed'): ChatNode => ({
      id,
      kind: 'tool_call',
      parentId: null,
      createdAt: 0,
      tool: 'command',
      name: 'Bash',
      title: 'Run the tests',
      input: {},
      command: 'npm test',
      output: '3 passing',
      files: [],
      status,
    });
    const remark = 'Using the store flag here instead.';
    const before = [
      user('m1', 'Merge the settings', 'prompt'),
      step('m2'),
      { id: 'm3', kind: 'assistant_message', parentId: null, createdAt: 0, text: remark, status: 'completed' },
    ] as ChatNode[];
    const live = (status: ChatSessionInfo['status'], nodes: ChatNode[]) =>
      act(() => useChatStore.getState().adopt({ info: { ...INFO, status }, nodes, seq: 0 }));

    // The agent reads it only once its step ends: until then the step stays live above it, and it says it waits.
    live('running', [...before, step('m4', 'running'), user('m5', 'Pull main too', 'steer')]);
    render(<ChatView cardId={ID} />);
    expect(screen.getAllByRole('status', { name: 'Working' })).toHaveLength(1);
    expect(screen.getByRole('status', { name: 'Working' }).textContent).toContain('Run the tests');
    // Not yet sent, it says so when hovered.
    expect(screen.queryByText('Waiting for the current step')).toBeNull();
    fireEvent.mouseEnter(screen.getByText('Pull main too'));
    expect(await screen.findByText('Waiting for the current step')).toBeTruthy();
    fireEvent.mouseLeave(screen.getByText('Pull main too'));

    // Once it moves on, it has been read; finished, a remark before it folds as it would in an unbroken turn.
    live('idle', [
      ...before,
      step('m4'),
      user('m5', 'Pull main too', 'steer'),
      step('m6'),
      { id: 'm7', kind: 'assistant_message', parentId: null, createdAt: 0, text: 'Done.', status: 'completed' },
    ]);
    expect(screen.queryByText('Waiting for the current step')).toBeNull();
    expect(screen.getByText('Sent mid-turn')).toBeTruthy();
    expect(screen.queryByText(remark)).toBeNull();
    expect(screen.getByText('Done.')).toBeTruthy();
  });
});

describe('messages no person sent here', () => {
  test("fold to a line under the sender's icon that opens in place, with Ouijit's news a line of whom it is about", () => {
    const sent = (id: string, text: string, from?: string): ChatNode => ({
      id,
      kind: 'user_message',
      parentId: null,
      createdAt: 0,
      text,
      attachments: [],
      delivery: 'prompt',
      ...(from && { from }),
    });
    act(() =>
      useHomeChatStore.getState().set({
        currentId: 'home-other',
        chats: [{ id: 'home-plan', title: 'Plan the week', createdAt: '', activeAt: 0, working: false }],
        following: {},
      }),
    );
    act(() => useChatStore.getState().adopt({ info: { ...INFO, id: 'task-chat', taskId: 12 }, nodes: [], seq: 0 }));
    act(() =>
      useChatStore.getState().adopt({
        info: { ...INFO, status: 'idle', capabilities: { ...INFO.capabilities, rewind: true } },
        nodes: [
          sent('m1', 'Add retry to the upload client'),
          sent('m2', 'Only retry 5xx: the rest are ours.\nLeave 4xx to the caller.', 'home-plan'),
          sent('m3', 'Retries are in.', 'task-chat'),
          {
            ...sent('m4', 'Ouijit: Fix login, chat task-chat, finished its turn.'),
            wake: true,
            notes: [{ kind: 'event', text: 'Fix login finished its turn', who: 'Fix login', subject: '/p#12' }],
          },
        ],
        seq: 0,
      }),
    );
    render(<ChatView cardId={ID} />);

    const line = screen.getByRole('button', { name: /Only retry 5xx: the rest are ours\./ });
    expect(screen.queryByText('Leave 4xx to the caller.')).toBeNull();
    fireEvent.click(line);
    expect(screen.getByText('Leave 4xx to the caller.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);

    expect(screen.getByRole('button', { name: /T-12\s*Retries are in\./ })).toBeTruthy();
    const news = screen.getByRole('button', { name: /T-12\s*Finished its turn/ });
    expect(news.getAttribute('title')).toBe('Fix login');
    expect(screen.queryByText(/Fix login finished/)).toBeNull();
  });
});

describe("a reply's copy button", () => {
  test('sits under the reply it copies, above a background task that ended after it', () => {
    const reply = 'The slideshow is up at localhost:4173.';
    act(() =>
      useChatStore.getState().adopt({
        info: INFO,
        nodes: [
          {
            id: 'c1',
            kind: 'user_message',
            parentId: null,
            createdAt: 0,
            text: 'Show me',
            attachments: [],
            delivery: 'prompt',
          },
          { id: 'c2', kind: 'assistant_message', parentId: null, createdAt: 1, text: reply, status: 'completed' },
          {
            id: 'c3',
            kind: 'notice',
            parentId: null,
            createdAt: 2,
            level: 'info',
            text: "Restart the slideshow's local server",
            ended: { taskId: 's1', status: 'stopped', ms: 900_000 },
          },
        ] as ChatNode[],
        seq: 0,
      }),
    );
    render(<ChatView cardId={ID} />);
    const copy = screen.getAllByRole('button', { name: 'Copy' }).at(-1)!;
    const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByText(reply), copy)).toBe(true);
    expect(before(copy, screen.getByText("Restart the slideshow's local server"))).toBe(true);
  });
});

describe('what a sent message carried', () => {
  test('images show as themselves, open full size a set at a time, and other files as a card with their size', async () => {
    const DIR = '/Users/test/Pictures';
    const attachment = (name: string, mimeType: string) => ({ path: `${DIR}/${name}`, name, mimeType });
    const sent = (id: string, text: string, attachments: ReturnType<typeof attachment>[]): ChatNode => ({
      id,
      kind: 'user_message',
      parentId: null,
      createdAt: 0,
      text,
      attachments,
      delivery: 'prompt',
    });
    // Main reads an image into a data URL, and nothing for one moved since; a size for a file still there.
    vi.mocked(window.api.chat.attachmentPreview).mockImplementation(async (path) =>
      path.endsWith('moved.png') ? null : `data:image/jpeg;base64,${btoa(path)}`,
    );
    vi.mocked(window.api.chat.attachmentSize).mockImplementation(async (path) =>
      path.endsWith('.pdf') ? 2_516_582 : null,
    );
    act(() =>
      useChatStore.getState().adopt({
        info: INFO,
        nodes: [
          sent('a1', 'i like this one', [attachment('svema_23.jpg', 'image/jpeg')]),
          sent('a2', '', [
            attachment('roll-1.jpg', 'image/jpeg'),
            attachment('roll-2.png', 'image/png'),
            attachment('moved.png', 'image/png'),
            attachment('contact-sheet.pdf', 'application/pdf'),
          ]),
        ],
        seq: 0,
      }),
    );
    render(<ChatView cardId={ID} />);

    // The image is in the message, not a paperclip and its name.
    const single = await screen.findByRole('img', { name: 'svema_23.jpg' });
    expect(single.getAttribute('src')).toBe(`data:image/jpeg;base64,${btoa(`${DIR}/svema_23.jpg`)}`);
    expect(screen.getByText('i like this one')).toBeTruthy();
    expect(await screen.findByRole('img', { name: 'roll-1.jpg' })).toBeTruthy();
    expect(await screen.findByRole('img', { name: 'roll-2.png' })).toBeTruthy();

    // A file is a card with what it is; an image gone since is one too, saying so.
    expect(await screen.findByText('2.4 MB')).toBeTruthy();
    expect(screen.getByText('contact-sheet.pdf')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'moved.png' })).toBeNull();
    expect(screen.getByText('moved.png')).toBeTruthy();
    expect(screen.getAllByText('No longer there')).toHaveLength(1);

    // Opened, an image shows full size, and the arrows step through the rest of its message.
    fireEvent.click(screen.getByRole('button', { name: 'Open roll-2.png' }));
    const viewer = screen.getByRole('dialog', { name: 'Image' });
    const full = () => viewer.querySelector('img')!.getAttribute('src');
    expect(full()).toBe(`data:image/jpeg;base64,${btoa(`${DIR}/roll-2.png`)}`);
    expect(within(viewer).getByText('2 of 2')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(full()).toBe(`data:image/jpeg;base64,${btoa(`${DIR}/roll-1.jpg`)}`);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Image' })).toBeNull();
  });
});

describe("the context's fill", () => {
  test('is a ring that says how full on hover, and plain tokens where the agent reports no window', async () => {
    const live = (usage: ChatSessionInfo['usage']) =>
      act(() => useChatStore.getState().adopt({ info: { ...INFO, status: 'idle', usage }, nodes: NODES, seq: 0 }));
    live({ contextTokens: 780_000, contextWindow: 1_000_000 });
    render(<ChatView cardId={ID} />);
    const ring = screen.getByRole('img', { name: '78% of context used' });
    fireEvent.mouseEnter(ring);
    expect(await screen.findByText('780k of 1m tokens')).toBeTruthy();

    live({ contextTokens: 12_000 });
    expect(screen.queryByRole('img', { name: /of context used/ })).toBeNull();
    expect(screen.getByText('12k tokens')).toBeTruthy();
  });
});

describe('editing a message already sent', () => {
  test('copies, loads into the composer, fades what it replaces, and rewinds only once the edit is sent', async () => {
    const user = (id: string, text: string): ChatNode => ({
      id,
      kind: 'user_message',
      parentId: null,
      createdAt: 0,
      text,
      attachments: [],
      delivery: 'prompt',
    });
    const reply = (id: string, text: string): ChatNode => ({
      id,
      kind: 'assistant_message',
      parentId: null,
      createdAt: 0,
      text,
      status: 'completed',
    });
    const nodes = [
      user('e1', 'Run the tests'),
      reply('e2', 'All pass.'),
      user('e3', 'Open a PR'),
      reply('e4', 'Opened #352.'),
    ];
    const live = (rewind: boolean) =>
      act(() =>
        useChatStore.getState().adopt({
          info: { ...INFO, capabilities: { ...INFO.capabilities, rewind } },
          nodes,
          seq: 0,
        }),
      );
    live(true);
    render(<ChatView cardId={ID} />);
    const composer = screen.getByLabelText('Message') as HTMLTextAreaElement;
    const turnOf = (text: string) => screen.getByText(text).closest('.min-w-0.flex.flex-col.gap-3')!;

    // Each side's words copy as they were written: what was sent, and a finished reply whole.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    fireEvent.click(within(turnOf('Open a PR')).getAllByRole('button', { name: 'Copy' })[0]);
    expect(writeText).toHaveBeenLastCalledWith('Open a PR');
    fireEvent.click(within(turnOf('Opened #352.')).getAllByRole('button', { name: 'Copy' }).at(-1)!);
    expect(writeText).toHaveBeenLastCalledWith('Opened #352.');

    // ↑ in an empty composer picks up the last message; Esc puts back what was there.
    fireEvent.keyDown(composer, { key: 'ArrowUp' });
    expect(composer.value).toBe('Open a PR');
    expect(screen.getByText('Editing · sending replaces it and everything after')).toBeTruthy();
    expect(turnOf('Opened #352.').className).toContain('opacity-40');
    expect(turnOf('All pass.').className).not.toContain('opacity-40');
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(composer.value).toBe('');
    expect(screen.queryByText(/^Editing/)).toBeNull();

    // An earlier one, from its own Edit: a half-written draft waits aside until the edit is done.
    fireEvent.change(composer, { target: { value: 'half a thought' } });
    fireEvent.click(within(turnOf('Run the tests')).getByRole('button', { name: 'Edit' }));
    expect(composer.value).toBe('Run the tests');
    expect(window.api.chat.rewind).not.toHaveBeenCalled();
    fireEvent.change(composer, { target: { value: 'Run only the unit tests' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(window.api.chat.rewind).toHaveBeenCalledWith(ID, 'e1'));
    await waitFor(() =>
      expect(window.api.chat.prompt).toHaveBeenCalledWith(
        ID,
        expect.objectContaining({ text: 'Run only the unit tests' }),
        expect.anything(),
      ),
    );
    // Sent, the half-written draft comes back.
    await waitFor(() => expect(composer.value).toBe('half a thought'));
    fireEvent.change(composer, { target: { value: '' } });

    // An agent that cannot rewind offers no Edit, and ↑ only brings the last message back as a new draft.
    live(false);
    expect(within(turnOf('Open a PR')).queryByRole('button', { name: 'Edit' })).toBeNull();
    fireEvent.keyDown(composer, { key: 'ArrowUp' });
    expect(composer.value).toBe('Open a PR');
    expect(screen.queryByText(/^Editing/)).toBeNull();
  });
});

describe('the composer after the card around it changes size', () => {
  test('fits its text again once a panel beside it closes, rather than keeping the height it had squeezed', () => {
    // jsdom has no layout: the field's width and the height its text needs at that width stand in for it.
    let width = 600;
    const observers: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, 'scrollHeight', 'get')
      .mockImplementation(() => (width < 100 ? 208 : 54));
    act(() => useChatStore.getState().adopt({ info: INFO, nodes: NODES, seq: 0 }));
    render(<ChatView cardId={ID} />);
    const composer = screen.getByLabelText('Message') as HTMLTextAreaElement;
    const resized = () => act(() => observers.forEach((callback) => callback([], {} as ResizeObserver)));

    // A panel opening squeezes the card, and the empty field's placeholder wraps.
    width = 40;
    resized();
    expect(composer.style.height).toBe('208px');

    // The panel closes and the field is wide again: it fits to one line.
    width = 600;
    resized();
    expect(composer.style.height).toBe('54px');

    clientWidth.mockRestore();
    scrollHeight.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('MCP servers', () => {
  test('from none, a server is added through the form, and each listed server offers what it needs', async () => {
    fakeHost({ ...INFO, mcp: { servers: [] } }, []);
    const actions: McpAction[] = [];
    window.api.chat.mcp = vi.fn(async (_id, action: McpAction) => {
      actions.push(action);
      if (action.kind === 'add') {
        useChatStore.getState().apply(ID, {
          seq: 1,
          event: {
            type: 'session',
            patch: {
              mcp: {
                servers: [
                  { name: 'linear', scope: 'user', state: 'needs-auth' },
                  { name: 'postgres', scope: 'project', state: 'failed', error: 'Connection closed' },
                  { name: 'repo', scope: 'project', state: 'needs-approval' },
                ],
              },
            },
          },
        });
      }
    });
    listenForChatEvents();
    useChatStore.getState().adopt(await window.api.chat.snapshot(ID)!);
    render(<ChatView cardId={ID} />);

    fireEvent.click(screen.getByRole('button', { name: 'MCP servers' }));
    const menu = () => within(document.querySelector('[role="menu"]') as HTMLElement);
    expect(menu().getByText('No MCP servers')).toBeTruthy();
    fireEvent.click(menu().getByRole('button', { name: 'Add server' }));
    expect(menu().getByText('Saved in your Claude Code settings.')).toBeTruthy();
    fireEvent.click(menu().getByRole('radio', { name: 'This project' }));
    expect(menu().getByText('Saved to .mcp.json in this folder.')).toBeTruthy();
    fireEvent.click(menu().getByRole('radio', { name: 'Just me' }));
    fireEvent.change(menu().getByLabelText('Name'), { target: { value: 'linear' } });
    fireEvent.change(menu().getByLabelText(/Command or URL/), { target: { value: 'npx -y "@acme/linear mcp"' } });
    fireEvent.click(menu().getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(menu().getByText('Your Claude Code settings')).toBeTruthy());
    expect(actions.find((a) => a.kind === 'add')).toEqual({
      kind: 'add',
      spec: { name: 'linear', command: 'npx', args: ['-y', '@acme/linear mcp'] },
      scope: 'user',
    });
    // The failed one says why, and the chip counts it.
    expect(menu().getByText('Connection closed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'MCP servers' }).textContent).toBe('1 failed');

    fireEvent.click(menu().getByRole('button', { name: 'Sign in' }));
    fireEvent.click(menu().getByRole('button', { name: 'Approve' }));
    // Remove is in each row's context menu, by right-click or, from the keyboard, Shift+F10.
    expect(menu().queryByRole('button', { name: /Remove/ })).toBeNull();
    fireEvent.contextMenu(menu().getByText('postgres'));
    const remove = screen.getByRole('button', { name: 'Remove' });
    fireEvent.mouseDown(remove);
    fireEvent.click(remove);
    await waitFor(() => expect(document.querySelector('.context-menu')).toBeNull());
    fireEvent.keyDown(menu().getByText('repo').closest('[tabindex]')!, { key: 'F10', shiftKey: true });
    expect(document.activeElement?.textContent).toBe('Remove');
    // Opening the list asks the agent again, so it shows the servers as they are now.
    expect(actions[0]).toEqual({ kind: 'refresh' });
    await waitFor(() => expect(actions).toHaveLength(5));
    expect(actions.slice(2)).toEqual([
      { kind: 'sign-in', name: 'linear' },
      { kind: 'approve', name: 'repo' },
      { kind: 'remove', name: 'postgres', scope: 'project' },
    ]);

    // In a sandbox, a host it turns away is named, with where to allow it.
    const sandboxed = (provider: 'nono' | 'custom') =>
      act(() =>
        useChatStore.getState().apply(ID, {
          seq: useChatStore.getState().sessions[ID].seq + 1,
          event: {
            type: 'session',
            patch: {
              sandbox: { provider, settings: '' },
              mcp: {
                servers: [
                  {
                    name: 'posthog',
                    scope: 'user',
                    state: 'failed',
                    error:
                      'Proxy refused to open a tunnel: 403 Forbidden: host oauth.posthog.com:443 is not in the allowlist',
                  },
                  {
                    name: 'docs',
                    scope: 'user',
                    state: 'failed',
                    error: 'nono v0.82.0 Capabilities:\n────\nr+w ~/.claude',
                  },
                ],
              },
            },
          },
        }),
      );
    sandboxed('nono');
    expect(
      menu().getByText(
        (_, el) =>
          el?.textContent === 'The sandbox blocks oauth.posthog.com. Add it to allow_domain in the sandbox profile.' &&
          el.children.length > 0,
      ),
    ).toBeTruthy();
    expect(menu().getByText('It stopped as the sandbox started it.')).toBeTruthy();
    expect(menu().queryByText(/Capabilities/)).toBeNull();
    fireEvent.click(menu().getAllByRole('button', { name: 'Open profile' })[0]);
    expect(window.api.sandbox.openNonoProfile).toHaveBeenCalledWith('/p');
    sandboxed('custom');
    expect(
      menu().getByText(
        (_, el) =>
          el?.textContent === "The sandbox blocks oauth.posthog.com. Allow it in the sandbox command's rules." &&
          el.children.length > 0,
      ),
    ).toBeTruthy();
    expect(menu().queryByRole('button', { name: 'Open profile' })).toBeNull();
  });
});

describe('asks a turn has settled', () => {
  test('fold into its work, so they never pile up and the working line stays last; one still waiting stands apart', () => {
    const ask = (id: string, request: 'questions' | 'approval', status: 'pending' | 'answered'): ChatNode => ({
      id,
      kind: 'request',
      parentId: null,
      createdAt: 0,
      request,
      title: `Ask ${id}`,
      options: [
        { id: 'go', label: 'Go on', kind: 'other' },
        { id: 'no', label: 'Decline', kind: 'reject_once' },
      ],
      questions: [],
      status,
      ...(status === 'answered' && { answer: { kind: 'option', optionId: request === 'approval' ? 'no' : 'go' } }),
    });
    const live = (status: ChatSessionInfo['status'], extra: ChatNode[]) =>
      act(() =>
        useChatStore.getState().adopt({ info: { ...INFO, status }, nodes: [...NODES.slice(0, 3), ...extra], seq: 0 }),
      );
    const settled = [
      ask('q1', 'questions', 'answered'),
      ask('q2', 'questions', 'answered'),
      ask('r1', 'approval', 'answered'),
    ];
    live('running', settled);
    render(<ChatView cardId={ID} />);
    for (const id of ['q1', 'q2', 'r1']) expect(screen.queryByText(`Ask ${id}`)).toBeNull();
    const turn = screen.getByRole('status', { name: 'Working' }).closest('.group\\/turn')!;
    expect(turn.lastElementChild!.contains(screen.getByRole('status', { name: 'Working' }))).toBe(true);

    live('awaiting', [...settled, ask('q3', 'questions', 'pending')]);
    expect(screen.getByText('Ask q3')).toBeTruthy();

    live('idle', [...settled, ask('q3', 'questions', 'answered')]);
    expect(screen.queryByText('Ask q3')).toBeNull();
    expect(screen.getByText(/answered 3 questions, answered 1 request/i)).toBeTruthy();
  });
});

describe('a turn the agent is retrying', () => {
  test('says so on its working line, which stays below what the turn has to show', () => {
    const live = (patch: Partial<ChatSessionInfo>, extra: ChatNode[]) =>
      act(() =>
        useChatStore.getState().adopt({ info: { ...INFO, ...patch }, nodes: [...NODES.slice(0, 3), ...extra], seq: 0 }),
      );
    const warning: ChatNode = {
      id: 'n1',
      kind: 'notice',
      parentId: null,
      createdAt: 0,
      level: 'warning',
      text: 'The sandbox blocked a write',
    };
    live(
      {
        status: 'running',
        retrying: { reason: 'Our servers are currently overloaded.\nTry later.', attempt: 2, since: Date.now() },
      },
      [warning],
    );
    render(<ChatView cardId={ID} />);
    const working = screen.getByRole('status', { name: 'Working' });
    expect(working.textContent).toContain('Retrying · Our servers are currently overloaded. · attempt 2');
    const turn = working.closest('.group\\/turn')!;
    expect(turn.lastElementChild!.contains(working)).toBe(true);
    expect(turn.textContent).toContain('The sandbox blocked a write');

    live({ status: 'idle', retrying: null }, [warning]);
    expect(screen.queryByRole('status', { name: 'Working' })).toBeNull();
    expect(screen.queryByText(/Retrying/)).toBeNull();
  });
});

describe('updates Chat is woken for one after another', () => {
  test('keep every reply where it was, and gather the updates Chat said nothing to onto the one it answered', () => {
    const message = (id: string, text: string, wake = false): ChatNode => ({
      kind: 'user_message',
      id,
      parentId: null,
      createdAt: 0,
      text: wake ? `Ouijit: ${text}` : text,
      attachments: [],
      delivery: 'prompt',
      ...(wake && { wake: true, notes: [{ kind: 'event' as const, text }] }),
    });
    const reply = (id: string, text: string): ChatNode => ({
      kind: 'assistant_message',
      id,
      parentId: null,
      createdAt: 0,
      text,
      status: 'completed',
    });
    const update = (n: number, said: string) => [
      message(`w${n}`, `PR ${n} review finished its turn`, true),
      reply(`r${n}`, said),
    ];
    const live = (status: ChatSessionInfo['status'], nodes: ChatNode[]) =>
      act(() => useChatStore.getState().adopt({ info: { ...INFO, status }, nodes, seq: 0 }));
    const asked = [message('u1', 'Review PRs 1 to 3'), reply('a1', 'Started three reviews.')];
    const three = [...update(1, 'PR 1 looks fine.'), ...update(2, 'PR 2 has one bug.'), ...update(3, 'PR 3 is ready.')];
    live('idle', [...asked, ...three]);
    render(<ChatView cardId={ID} />);

    // A newer update hides nothing above it.
    const order = ['PR 1 looks fine.', 'PR 2 has one bug.', 'PR 3 is ready.'].map((text) => screen.getByText(text));
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: /earlier update/ })).toBeNull();
    live('running', [...asked, ...three, message('w4', 'PR 4 review finished its turn', true)]);
    expect(screen.getByText('PR 1 looks fine.')).toBeTruthy();

    // Updates with nothing said between them read as a line each, on the update Chat answered.
    live('idle', [
      ...asked,
      message('w5', 'PR 5 review finished its turn', true),
      message('w6', 'PR 6 moved to In review', true),
      reply('r6', 'PR 5 and 6 are both ready.'),
    ]);
    const lines = ['PR 5 review finished its turn', 'PR 6 moved to In review', 'PR 5 and 6 are both ready.'].map(
      (text) => screen.getByText(text),
    );
    for (let i = 1; i < lines.length; i++) {
      expect(lines[i - 1].compareDocumentPosition(lines[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});
