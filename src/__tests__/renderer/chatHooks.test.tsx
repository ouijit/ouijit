import { beforeEach, expect, test, vi } from 'vitest';
import { settled } from '../../sandbox/agentAccess';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RunHookDialog } from '../../components/dialogs/RunHookDialog';
import { beginTransition } from '../../services/taskStartService';
import { terminalInstances } from '../../components/terminal/terminalRegistry';
import { closeProjectTerminal } from '../../components/terminal/terminalActions';
import { useProjectStore } from '../../stores/projectStore';
import { useProjectDataStore } from '../../stores/projectDataStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { useChatStore } from '../../stores/chatStore';
import { NO_CAPABILITIES, type ChatSessionInfo, type ChatSnapshot } from '../../chat/model';
import type { ChatStartOptions } from '../../chat/startOptions';
import type { TaskStatus, TaskWithWorkspace } from '../../types';

vi.mock('electron-log/renderer', () => ({
  default: { scope: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) },
}));

// xterm cannot construct under jsdom. The stand-in keeps panels as a card does, so a runner can be seen to end.
const runnerExits = vi.hoisted(() => new Map<string, (code: number) => void>());
vi.mock('../../components/terminal/terminalReact', async () => {
  const { useTerminalStore } =
    await vi.importActual<typeof import('../../stores/terminalStore')>('../../stores/terminalStore');
  const { terminalInstances } = await vi.importActual<typeof import('../../components/terminal/terminalRegistry')>(
    '../../components/terminal/terminalRegistry',
  );
  class FakeTerminal {
    ptyId: string;
    projectPath: string;
    label: string;
    taskId: number | null;
    surface: string;
    chatAgent?: string;
    sandbox?: unknown;
    worktreePath?: string;
    worktreeBranch?: string;
    panels: Array<Record<string, unknown>> = [];
    runnerSpawning = new Set<string>();
    runnerChildren = new Map();
    constructor(opts: Record<string, unknown>) {
      this.ptyId = (opts.ptyId as string) ?? '';
      this.projectPath = opts.projectPath as string;
      this.label = opts.label as string;
      this.taskId = (opts.taskId as number | null) ?? null;
      this.surface = (opts.surface as string) ?? 'terminal';
      this.chatAgent = opts.chatAgent as string | undefined;
      this.sandbox = opts.sandbox;
      this.worktreePath = opts.worktreePath as string | undefined;
      this.worktreeBranch = opts.worktreeBranch as string | undefined;
    }
    private sync() {
      useTerminalStore.getState().updateDisplay(this.ptyId, { panels: this.panels as never });
    }
    addRunnerPanel(script: { name: string; command: string; source: string; sandbox?: string }) {
      const id = `panel-${this.panels.length + 1}`;
      this.panels.push({
        id,
        kind: 'runner',
        scriptName: script.name,
        scriptCommand: script.command,
        source: script.source,
        ...(script.sandbox && script.sandbox !== 'none' && { sandbox: script.sandbox }),
        status: 'idle',
      });
      this.sync();
      return id;
    }
    updatePanel(id: string, patch: Record<string, unknown>) {
      this.panels = this.panels.map((panel) => (panel.id === id ? { ...panel, ...patch } : panel));
      this.sync();
    }
    closePanel(id: string) {
      this.panels = this.panels.filter((panel) => panel.id !== id);
      this.sync();
    }
    setRunnerChild(id: string, child: unknown) {
      this.runnerChildren.set(id, child);
    }
    bind(ptyId: string, handlers: { onExit(code: number, killed: boolean): void }) {
      runnerExits.set(ptyId, (code) => handlers.onExit(code, false));
    }
    setPanelFullWidth() {}
    openTerminal() {}
    bindChat() {}
    refreshGitStatus() {}
    setAgentStatus() {}
    setProjectNameGetter() {}
    focus() {}
    fit() {}
    dispose() {
      terminalInstances.delete(this.ptyId);
    }
  }
  return { OuijitTerminal: FakeTerminal, resolveTerminalLabel: (name?: string) => name ?? 'Shell' };
});

const PROJECT = '/code/alpha';

function task(taskNumber: number, status: TaskStatus, surface?: 'terminal' | 'chat'): TaskWithWorkspace {
  return {
    taskNumber,
    name: `Task ${taskNumber}`,
    prompt: `Do the work of task ${taskNumber}`,
    status,
    order: 0,
    createdAt: '2026-12-01T00:00:00Z',
    worktreePath: `/wt/T-${taskNumber}`,
    branch: `task-${taskNumber}`,
    ...(surface && { surface }),
  };
}

/** The main process as the window sees it: tasks that remember their surface, and chats a task's latest is found among. */
function fakeMain(tasks: TaskWithWorkspace[]) {
  const byNumber = new Map(tasks.map((t) => [t.taskNumber, t]));
  const chats: ChatSessionInfo[] = [];
  vi.mocked(window.api.task.getByNumber).mockImplementation(async (_p, n) => byNumber.get(n) ?? null);
  vi.mocked(window.api.task.getAll).mockImplementation(async () => [...byNumber.values()]);
  vi.mocked(window.api.task.setSurface).mockImplementation(async (_p, n, surface) => {
    byNumber.set(n, { ...byNumber.get(n)!, surface });
    return { success: true };
  });
  const snapshot = (info: ChatSessionInfo): ChatSnapshot => ({ info, nodes: [], seq: 0 });
  vi.mocked(window.api.chat.start).mockImplementation(async (options: ChatStartOptions) => {
    const known = chats.find((c) => c.id === options.id);
    const info: ChatSessionInfo = known ?? {
      id: options.id!,
      role: 'card',
      label: options.label ?? '',
      agent: options.agent,
      projectPath: options.projectPath,
      cwd: options.cwd,
      worktreePath: options.worktreePath ?? null,
      sandbox:
        typeof options.sandbox === 'object'
          ? options.sandbox
          : options.sandbox && options.sandbox !== 'none'
            ? { provider: options.sandbox, settings: options.projectPath }
            : null,
      taskId: options.taskId ?? null,
      status: 'idle',
      capabilities: NO_CAPABILITIES,
      models: [],
      efforts: [],
      modes: [],
      commands: [],
    };
    if (!known) chats.push(info);
    info.status = 'idle';
    return snapshot(info);
  });
  vi.mocked(window.api.chat.snapshot).mockImplementation(async (id) => {
    const info = chats.find((c) => c.id === id);
    return info ? snapshot({ ...info, status: 'exited' }) : null;
  });
  vi.mocked(window.api.chat.latestForTask).mockImplementation(async (_p, n) => {
    const info = chats.filter((c) => c.taskId === n).at(-1);
    return info ? snapshot(info) : null;
  });
  vi.mocked(window.api.chat.emptyForTask).mockImplementation(async (_p, n) => {
    const sent = vi.mocked(window.api.chat.prompt).mock.calls.map(([id]) => id);
    return chats.find((c) => c.taskId === n && !sent.includes(c.id)) ?? null;
  });
  return { live: (n: number) => byNumber.get(n)!, chats };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(check()).toBe(true);
}

beforeEach(() => {
  vi.clearAllMocks();
  useTerminalStore.setState({ terminalsByProject: {}, displayStates: {}, order: [] });
  useProjectDataStore.setState({ configByProject: {} });
  terminalInstances.clear();
});

test('a task started as a chat in a terminal project keeps its chat hooks through review, on its own chat, while a terminal task gets the terminal review hook', async () => {
  const stored: Record<string, string> = {
    'chat:enabled': '1',
    [`chat:taskStart:${PROJECT}`]: JSON.stringify({
      surface: 'terminal',
      chatHooks: {
        start: { script: '', message: 'Begin: $OUIJIT_TASK_DESCRIPTION' },
        review: { script: 'npm test', message: 'Check $OUIJIT_TASK_NAME against its description', sandbox: 'nono' },
      },
    }),
  };
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored[key]);
  vi.mocked(window.api.hooks.get).mockResolvedValue({
    start: { id: 's', type: 'start', name: 'Agent', command: 'claude "$OUIJIT_TASK_DESCRIPTION"' },
    review: { id: 'r', type: 'review', name: 'Review', command: 'claude review' },
  });
  const main = fakeMain([task(7, 'todo'), task(8, 'in_progress', 'terminal'), task(9, 'in_progress', 'chat')]);

  // Started as Chat starts it, the task opens as a chat, sent its chat start hook's message, and remembers so.
  beginTransition(PROJECT, {
    origStatus: 'todo',
    newStatus: 'in_progress',
    task: main.live(7),
    surface: 'chat',
    hookControl: { mode: 'run' },
  });
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 1);
  const [chatId] = main.chats.map((c) => c.id);
  expect(vi.mocked(window.api.chat.prompt).mock.lastCall?.slice(0, 2)).toEqual([
    chatId,
    { text: 'Begin: Do the work of task 7', attachments: [], typed: false },
  ]);
  expect(main.live(7).surface).toBe('chat');
  expect(vi.mocked(window.api.pty.spawn)).not.toHaveBeenCalled();

  // To review: the dialog offers the chat hook's script and message, not the project's terminal review hook,
  // in the hook's own sandbox.
  beginTransition(PROJECT, { origStatus: 'in_progress', newStatus: 'in_review', task: main.live(7) });
  await until(() => useProjectStore.getState().runHookQueue.length === 1);
  const offered = useProjectStore.getState().runHookQueue[0];
  expect(offered.hook).toMatchObject({
    command: 'npm test',
    message: 'Check $OUIJIT_TASK_NAME against its description',
  });
  expect(offered.sandbox).toBe('nono');
  vi.mocked(window.api.pty.spawn).mockResolvedValueOnce({ success: true, ptyId: 'runner-1' });
  useProjectStore.getState().resolveRunHookRequest(offered.id, {
    command: 'npm test',
    message: offered.hook.message,
    foreground: false,
    sandbox: offered.sandbox,
  });

  // The script runs in a runner on that chat's card, and the message waits for it to succeed.
  await until(() => runnerExits.has('runner-1'));
  expect(vi.mocked(window.api.pty.spawn).mock.lastCall?.[0]).toMatchObject({
    command: 'npm test',
    sandbox: 'nono',
    parentPtyId: chatId,
    env: expect.objectContaining({ OUIJIT_HOOK_TYPE: 'review' }),
  });
  expect(window.api.chat.prompt).toHaveBeenCalledTimes(1);
  runnerExits.get('runner-1')!(0);
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 2);
  expect(vi.mocked(window.api.chat.prompt).mock.lastCall?.slice(0, 2)).toEqual([
    chatId,
    { text: 'Check Task 7 against its description', attachments: [], typed: false },
  ]);
  expect(useTerminalStore.getState().terminalsByProject[PROJECT]).toEqual([chatId]);

  // Its agent stopped, review again starts it back up in the same card; with the card closed, it reopens the
  // same chat in one card. Either way the message goes to that chat.
  stored[`chat:taskStart:${PROJECT}`] = JSON.stringify({
    surface: 'terminal',
    chatHooks: { review: { script: '', message: 'Once more' } },
  });
  const reviewAgain = async () => {
    useProjectDataStore.setState({ configByProject: {} });
    vi.mocked(window.api.chat.start).mockClear();
    const sent = vi.mocked(window.api.chat.prompt).mock.calls.length;
    beginTransition(PROJECT, {
      origStatus: 'in_progress',
      newStatus: 'in_review',
      task: main.live(7),
      hookControl: { mode: 'run' },
    });
    await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === sent + 1);
    expect(vi.mocked(window.api.chat.prompt).mock.lastCall?.slice(0, 2)).toEqual([
      chatId,
      { text: 'Once more', attachments: [], typed: false },
    ]);
    expect(vi.mocked(window.api.chat.start).mock.calls.map(([options]) => options.id)).toEqual([chatId]);
    expect(useTerminalStore.getState().terminalsByProject[PROJECT]).toEqual([chatId]);
  };
  const session = useChatStore.getState().sessions[chatId];
  useChatStore.getState().adopt({ ...session, info: { ...session.info, status: 'exited' } });
  await reviewAgain();
  closeProjectTerminal(chatId);
  await reviewAgain();
  expect(main.chats).toHaveLength(1);

  // A chat task with no chat yet gets a new one for its review, in the review hook's sandbox.
  stored[`chat:taskStart:${PROJECT}`] = JSON.stringify({
    surface: 'terminal',
    chatHooks: { review: { script: '', message: 'Look it over', sandbox: 'nono' } },
  });
  useProjectDataStore.setState({ configByProject: {} });
  const sentBefore = vi.mocked(window.api.chat.prompt).mock.calls.length;
  beginTransition(PROJECT, {
    origStatus: 'in_progress',
    newStatus: 'in_review',
    task: main.live(9),
    hookControl: { mode: 'run' },
  });
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === sentBefore + 1);
  const reviewChat = main.chats.find((c) => c.taskId === 9)!;
  expect(reviewChat.sandbox).toEqual({ provider: 'nono', settings: PROJECT });

  expect(vi.mocked(window.api.chat.prompt).mock.lastCall?.slice(0, 2)).toEqual([
    reviewChat.id,
    { text: 'Look it over', attachments: [], typed: false },
  ]);

  // A sandboxed agent's review leaves alone a chat with a login its own sandbox does not have.
  reviewChat.sandbox = { provider: 'nono', settings: PROJECT, agents: ['antigravity'] };
  beginTransition(PROJECT, {
    origStatus: 'in_progress',
    newStatus: 'in_review',
    task: main.live(9),
    hookControl: { mode: 'run' },
    sandbox: settled({ provider: 'nono', settings: PROJECT }),
  });
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === sentBefore + 2);
  expect(vi.mocked(window.api.chat.prompt).mock.lastCall?.[0]).not.toBe(reviewChat.id);

  // A task that opened in a terminal still gets the project's terminal review hook.
  beginTransition(PROJECT, { origStatus: 'in_progress', newStatus: 'in_review', task: main.live(8) });
  await until(() => useProjectStore.getState().runHookQueue.length === 1);
  const terminalReview = useProjectStore.getState().runHookQueue[0];
  expect(terminalReview.hook).toMatchObject({ command: 'claude review' });
  expect(terminalReview.hook.message).toBeUndefined();
  useProjectStore.getState().resolveRunHookRequest(terminalReview.id, null);
});

test('a chat task runs its start hook on a new chat with the app’s task agent, picks its last chat back up when reopened to run its continue hook there, and starts afresh where that chat was another agent’s', async () => {
  const opening = (start: string) =>
    JSON.stringify({
      surface: 'chat',
      chatHooks: {
        start: { script: start, message: 'Begin $OUIJIT_TASK_NAME' },
        continue: { script: '', message: 'Carry on' },
      },
    });
  const stored: Record<string, string> = {
    'chat:enabled': '1',
    'chat:taskAgent': 'pi',
    [`chat:taskStart:${PROJECT}`]: opening('npm ci'),
  };
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored[key]);
  vi.mocked(window.api.hooks.get).mockResolvedValue({});
  const main = fakeMain([task(7, 'todo')]);
  const answer = async (hookType: string) => {
    await until(() => useProjectStore.getState().runHookQueue.length === 1);
    const offered = useProjectStore.getState().runHookQueue[0];
    expect(offered.hookType).toBe(hookType);
    useProjectStore.getState().resolveRunHookRequest(offered.id, {
      command: offered.hook.command,
      message: offered.hook.message,
      foreground: false,
      sandbox: 'none',
    });
    return offered.hook;
  };
  const lastSent = () => vi.mocked(window.api.chat.prompt).mock.lastCall?.slice(0, 2);

  beginTransition(PROJECT, { origStatus: 'todo', newStatus: 'in_progress', task: main.live(7) });
  expect(await answer('start')).toMatchObject({ command: 'npm ci', message: 'Begin $OUIJIT_TASK_NAME' });
  vi.mocked(window.api.pty.spawn).mockResolvedValueOnce({ success: true, ptyId: 'runner-start' });
  await until(() => runnerExits.has('runner-start'));
  runnerExits.get('runner-start')!(0);
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 1);
  const [first] = main.chats;
  expect(lastSent()).toEqual([first.id, { text: 'Begin Task 7', attachments: [], typed: false }]);
  expect(first.agent).toBe('pi');
  expect(main.live(7).surface).toBe('chat');

  beginTransition(PROJECT, { origStatus: 'in_review', newStatus: 'in_progress', task: main.live(7) });
  // A hook that is only a message runs nothing on this machine, so it goes without asking.
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 2);
  expect(useProjectStore.getState().runHookQueue).toHaveLength(0);
  expect(lastSent()).toEqual([first.id, { text: 'Carry on', attachments: [], typed: false }]);
  expect(main.chats).toHaveLength(1);

  stored[`chat:taskStart:${PROJECT}`] = opening('');
  useProjectDataStore.setState({ configByProject: {} });
  beginTransition(PROJECT, {
    origStatus: 'in_review',
    newStatus: 'in_progress',
    task: main.live(7),
    hookControl: { mode: 'run' },
    agent: 'codex',
  });
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 3);
  expect(main.chats.map((c) => c.agent)).toEqual(['pi', 'codex']);
  expect(lastSent()).toEqual([main.chats[1].id, { text: 'Begin Task 7', attachments: [], typed: false }]);

  // A continue hook set to run elsewhere doesn't pick up a chat that started on the host: the start hook runs on a new chat there.
  stored[`chat:taskStart:${PROJECT}`] = JSON.stringify({
    surface: 'chat',
    chatHooks: {
      start: { script: '', message: 'Begin $OUIJIT_TASK_NAME' },
      continue: { script: '', message: 'Carry on', sandbox: 'nono' },
    },
  });
  useProjectDataStore.setState({ configByProject: {} });
  beginTransition(PROJECT, {
    origStatus: 'in_review',
    newStatus: 'in_progress',
    task: main.live(7),
    hookControl: { mode: 'run' },
    agent: 'codex',
  });
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 4);
  expect(main.chats).toHaveLength(3);
  expect(main.chats[2].sandbox).toEqual({ provider: 'nono', settings: PROJECT });
  expect(lastSent()).toEqual([main.chats[2].id, { text: 'Begin Task 7', attachments: [], typed: false }]);
});

test('a chat task gets no second chat by starting: a CLI start with nothing to send opens none, and a start where an empty chat waits sends its hook there', async () => {
  const stored: Record<string, string> = {
    'chat:enabled': '1',
    [`chat:taskStart:${PROJECT}`]: JSON.stringify({
      surface: 'chat',
      chatHooks: { start: { script: '', message: 'Begin $OUIJIT_TASK_NAME' } },
    }),
  };
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored[key]);
  vi.mocked(window.api.hooks.get).mockResolvedValue({});
  const main = fakeMain([task(8, 'todo')]);
  const settled = async () => {
    await until(() => useProjectStore.getState().startingTaskNumbers.has(8));
    await until(() => !useProjectStore.getState().startingTaskNumbers.has(8));
  };
  const cards = () => Object.values(useTerminalStore.getState().displayStates).filter((d) => d.taskId === 8);

  // From the CLI with --skip-hook, nothing would be sent, so no chat opens for the next chat open to sit beside.
  beginTransition(PROJECT, {
    origStatus: 'todo',
    newStatus: 'in_progress',
    task: main.live(8),
    hookControl: { mode: 'skip' },
    emptyChat: false,
  });
  await settled();
  expect(main.chats).toEqual([]);
  expect(cards()).toEqual([]);
  expect(main.live(8).surface).toBe('chat');

  // From the board with the hook skipped, the user has a chat to type into.
  beginTransition(PROJECT, {
    origStatus: 'todo',
    newStatus: 'in_progress',
    task: main.live(8),
    hookControl: { mode: 'skip' },
  });
  await settled();
  expect(main.chats).toHaveLength(1);
  expect(window.api.chat.prompt).not.toHaveBeenCalled();

  // Started again with its hook, the message goes to that empty chat rather than a new one.
  beginTransition(PROJECT, {
    origStatus: 'todo',
    newStatus: 'in_progress',
    task: main.live(8),
    hookControl: { mode: 'run' },
  });
  await until(() => vi.mocked(window.api.chat.prompt).mock.calls.length === 1);
  expect(main.chats).toHaveLength(1);
  expect(vi.mocked(window.api.chat.prompt).mock.lastCall?.slice(0, 2)).toEqual([
    main.chats[0].id,
    { text: 'Begin Task 8', attachments: [], typed: false },
  ]);
  expect(cards()).toHaveLength(1);
});

test("a chat hook's prompt shows the script it runs and the message it sends, filled in for the task moved, and runs with a message alone", async () => {
  const onClose = vi.fn();
  const prompt = (hook: { command: string; message: string }) =>
    render(
      <RunHookDialog
        projectPath={PROJECT}
        hookType="review"
        hook={{ id: 'chat-review', type: 'review', name: 'Review', ...hook }}
        sandbox="none"
        task={task(7, 'in_progress', 'chat')}
        onClose={onClose}
      />,
    );

  prompt({ command: 'npm test', message: 'Check $OUIJIT_TASK_NAME on $OUIJIT_TASK_BRANCH' });
  expect(
    screen.getByText('Runs when a task moves to In Review: the script on its chat, then the message'),
  ).toBeTruthy();
  expect((screen.getByLabelText('Script') as HTMLTextAreaElement).value).toBe('npm test');
  expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe(
    'Check $OUIJIT_TASK_NAME on $OUIJIT_TASK_BRANCH',
  );
  expect(screen.getByTestId('chat-hook-message-preview').textContent).toBe('Check Task 7 on task-7');
  cleanup();

  prompt({ command: '', message: 'Carry on' });
  expect((screen.getByLabelText('Script') as HTMLTextAreaElement).value).toBe('');
  fireEvent.click(screen.getByTestId('dialog-run'));
  await waitFor(() =>
    expect(onClose).toHaveBeenCalledWith({ command: '', foreground: false, sandbox: 'none', message: 'Carry on' }),
  );
});
