import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { AutomationSheetHost, openAutomationSheet } from '../../components/automations/AutomationSheet';
import { AutomationPage } from '../../components/automations/AutomationPage';
import { ChatView } from '../../components/chat/ChatView';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useMachineStore } from '../../stores/machineStore';
import { useChatStore } from '../../stores/chatStore';
import { listenForAutomations, useAutomationStore } from '../../stores/automationStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { NO_CAPABILITIES, type ChatNode, type ChatSessionInfo } from '../../chat/model';
import type { AutomationSummary, AutomationView, RunView, SkippedView } from '../../automations/types';

vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
}));

const ALPHA = { path: '/code/alpha', name: 'Alpha' };
const HOME = '/Users/me/Ouijit/automations';

function automation(id: string, over: Partial<AutomationView> = {}): AutomationView {
  return {
    id,
    name: id,
    project: null,
    folder: `${HOME}/${id}`,
    state: 'active',
    next: null,
    last: null,
    waitingOn: null,
    failingUnseen: false,
    needsYou: false,
    triggers: [{ kind: 'schedule', every: 300, words: 'Every 5 minutes' }],
    agent: 'claude',
    sandbox: 'default',
    runsIn: 'nono',
    startIn: `${HOME}/${id}`,
    cap: 1,
    timeLimit: 600,
    command: null,
    instructions: 'Do the thing.',
    notes: '',
    reason: null,
    failures: 0,
    lastOutcome: null,
    lastSummary: null,
    ...over,
  };
}

const changed: (() => void)[] = [];

/**
 * ouid's side of `automations:*`: a draft is never listed, `confirm` makes it
 * an automation, and every change is announced on `automations:changed`.
 */
/** As ouid answers: newest first, `limit` of them, after `before` when given. */
function pageOf<T extends { id: string | number }>(rows: T[], limit = 50, before?: string | number): T[] {
  const from = before === undefined ? 0 : rows.findIndex((row) => row.id === before) + 1;
  return rows.slice(from, from + limit);
}

function fakeAutomations(
  views: AutomationView[],
  runs: Record<string, RunView[]> = {},
  skipped: Record<string, SkippedView[]> = {},
) {
  const byFolder = new Map(views.map((v) => [v.folder, v]));
  const announce = () => changed.forEach((callback) => callback());
  const api = window.api.automations;
  api.list = vi.fn(async (): Promise<AutomationSummary[]> => [...byFolder.values()].filter((v) => v.state !== 'draft'));
  api.get = vi.fn(async (folder: string) => {
    const view = byFolder.get(folder);
    if (!view) throw new Error(`No automation ${folder}`);
    return view;
  });
  api.runs = vi.fn(async (folder: string, limit?: number, before?: string) =>
    pageOf(runs[folder] ?? [], limit, before),
  );
  api.skipped = vi.fn(async (folder: string, since?: number) =>
    (skipped[folder] ?? []).filter((s) => since === undefined || s.at >= since),
  );
  api.confirm = vi.fn(async (folder: string) => {
    const view = { ...byFolder.get(folder)!, state: 'active' as const };
    byFolder.set(folder, view);
    announce();
    return view;
  });
  api.run = vi.fn(async () => ({ status: 'accepted' as const, delivery: 1 }));
  api.seen = vi.fn(async (folder: string) => {
    const view = byFolder.get(folder)!;
    byFolder.set(folder, { ...view, failingUnseen: false, needsYou: view.waitingOn !== null });
    announce();
  });
  api.onChanged = vi.fn((callback: () => void) => {
    changed.push(callback);
    return () => {};
  });
}

const run = (id: string, over: Partial<RunView> = {}): RunView => ({
  id,
  automationId: '',
  sessionId: null,
  trial: false,
  startedAt: 0,
  endedAt: 700,
  outcome: 'done',
  summary: null,
  woke: 'Schedule',
  wokeSource: 'schedule',
  wokeKey: null,
  more: 0,
  waiting: false,
  output: null,
  exitCode: null,
  caller: null,
  ...over,
});

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-automation]')].map((row) => row.textContent);
const pickView = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'View' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
};

beforeEach(() => {
  useTerminalStore.setState(useTerminalStore.getInitialState(), true);
  useUIStore.setState(useUIStore.getInitialState(), true);
  useMachineStore.setState({ machines: [], sheet: null, addRequested: 0 });
  useChatStore.setState(useChatStore.getInitialState(), true);
  useHomeChatStore.setState({ enabled: true, chats: [], pinnedIds: [] });
  useAutomationStore.setState({ automations: [], loaded: false, secrets: {} });
  useAppStore.setState({ projects: [ALPHA], taskCacheByProject: {}, viewByProject: {} });
  useAppStore.getState().select({ kind: 'none' });
});

afterEach(() => vi.useRealTimers());

describe('automations in the app', () => {
  test('each is listed where it belongs: its view, its project, its machine, Inbox while a run waits on you or until a failing one is dismissed, and the band when pinned', async () => {
    const brief = automation('brief', { name: 'Morning brief' });
    const ci = automation('ci', { name: 'Watch CI', state: 'paused' });
    const review = automation('review', {
      name: 'Review PRs',
      project: ALPHA.path,
      folder: `${ALPHA.path}/.ouijit/automations/review`,
      waitingOn: 'run-x',
      needsYou: true,
    });
    const broke = automation('broke', {
      name: 'Disk space',
      state: 'degraded',
      failures: 1,
      failingUnseen: true,
      needsYou: true,
    });
    // As a machine on an older build lists one whose run said it needed you.
    const stale = automation('stale', { name: 'Old needs', needsYou: true });
    fakeAutomations([brief, ci, review, broke, stale]);
    listenForAutomations();
    await act(async () => {
      for (const callback of changed) callback();
    });
    await waitFor(() => expect(useAutomationStore.getState().automations).toHaveLength(5));

    useUIStore.setState({ sidebarView: 'automations' });
    render(
      <>
        <Sidebar onAddProject={() => {}} onCloneSelect={() => {}} />
        <AutomationSheetHost />
      </>,
    );
    // Those without a project first, then each project's under its heading.
    expect(rows()).toEqual([
      expect.stringContaining('Morning brief'),
      expect.stringContaining('Watch CI'),
      expect.stringContaining('Disk space'),
      expect.stringContaining('Old needs'),
      expect.stringContaining('Review PRs'),
    ]);

    fireEvent.click(screen.getByText('Morning brief'));
    expect(useAppStore.getState().selection).toEqual({ kind: 'automation', folder: brief.folder, run: null });

    // The view's + opens the sheet.
    fireEvent.click(screen.getByRole('button', { name: 'New automation' }));
    expect(await screen.findByRole('button', { name: 'Run a trial' })).toBeTruthy();

    await pickView('Projects');
    const alpha = document.querySelector<HTMLElement>(`[data-project-path="${ALPHA.path}"]`)!.parentElement!;
    expect(within(alpha).getByText('Review PRs')).toBeTruthy();
    expect(rows()).toEqual([expect.stringContaining('Review PRs')]);

    await pickView('Machines');
    const here = document.querySelector<HTMLElement>('[data-machine="local"]')!.parentElement!;
    expect(within(here).getByText('Morning brief')).toBeTruthy();
    expect(within(here).getByText('Watch CI')).toBeTruthy();

    // Inbox: a run waiting on an answer, which only answering clears, and a failing one until it's dismissed.
    await pickView('Inbox');
    expect(rows()).toEqual([expect.stringContaining('Review PRs'), expect.stringContaining('Disk space')]);
    fireEvent.click(screen.getByRole('button', { name: 'More for Review PRs' }));
    expect(await screen.findByText('Pause')).toBeTruthy();
    expect(screen.queryByText('Dismiss')).toBeNull();
    fireEvent.mouseDown(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'More for Disk space' }));
    fireEvent.click(await screen.findByText('Dismiss'));
    await waitFor(() => expect(rows()).toEqual([expect.stringContaining('Review PRs')]));
    expect(window.api.automations.seen).toHaveBeenCalledWith(broke.folder);

    // Pinned, it moves to the band and out of the lists.
    act(() => useHomeChatStore.setState({ pinnedIds: [`automation:${brief.folder}`] }));
    const band = document.querySelector<HTMLElement>('[data-band]')!;
    expect(within(band).getByText('Morning brief')).toBeTruthy();
    await pickView('Automations');
    expect(rows()).toEqual([
      expect.stringContaining('Morning brief'),
      expect.stringContaining('Watch CI'),
      expect.stringContaining('Disk space'),
      expect.stringContaining('Old needs'),
      expect.stringContaining('Review PRs'),
    ]);
    expect(document.querySelectorAll('[data-automation][data-pinned]')).toHaveLength(1);
  });

  test("Chat's draft shows as a card to create or edit, and once created settles to a line that opens it", async () => {
    const draft = automation('pr-review', { name: 'Review meza PRs', state: 'draft' });
    const trial: RunView = {
      id: 'run-1',
      automationId: draft.id,
      sessionId: 'pty-run',
      trial: true,
      startedAt: 0,
      endedAt: 1000,
      outcome: 'done',
      summary: 'Found #418 and staged 2 draft comments on it.',
      woke: 'Trial run',
      wokeSource: 'manual',
      wokeKey: null,
      more: 0,
      waiting: false,
      output: null,
      exitCode: null,
      caller: null,
    };
    fakeAutomations([draft], { [draft.folder]: [trial] });
    listenForAutomations();
    const info: ChatSessionInfo = {
      id: 'chat',
      agent: 'claude',
      agentSessionId: null,
      projectPath: '/p',
      cwd: '/p',
      worktreePath: null,
      sandbox: null,
      taskId: null,
      status: 'idle',
      capabilities: NO_CAPABILITIES,
      models: [],
      model: null,
      efforts: [],
      modes: [],
      mode: null,
      commands: [],
    };
    const nodes: ChatNode[] = [
      {
        id: 'u1',
        kind: 'user_message',
        parentId: null,
        createdAt: 0,
        text: 'watch meza PRs and review the ones that need me',
        attachments: [],
        delivery: 'prompt',
      },
      {
        id: 't1',
        kind: 'tool_call',
        parentId: null,
        createdAt: 0,
        tool: 'command',
        name: 'Bash',
        title: 'Draft the automation',
        input: {},
        command: `ouijit automation create "Review meza PRs" --instructions - --every 5m --trial <<'EOF'\nReview them.\nEOF`,
        output: JSON.stringify({ id: draft.id, folder: draft.folder, state: 'draft' }),
        files: [],
        status: 'completed',
      },
      {
        id: 'a1',
        kind: 'assistant_message',
        parentId: null,
        createdAt: 0,
        text: 'Here’s a draft.',
        status: 'completed',
      },
    ];
    window.api.chat.snapshot = vi.fn(async () => ({ info, nodes, seq: 0 }));
    useChatStore.getState().adopt((await window.api.chat.snapshot('chat'))!);
    render(
      <>
        <ChatView cardId="chat" />
        <AutomationSheetHost />
      </>,
    );

    const card = (await screen.findByText('Review meza PRs')).closest<HTMLElement>('[data-automation-draft]')!;
    expect(within(card).getByText('Every 5 minutes')).toBeTruthy();
    expect(
      within(card).getByText(
        '~/Ouijit/automations/pr-review on This computer, with Claude Code, in Sandbox (the default)',
      ),
    ).toBeTruthy();
    expect(await within(card).findByText(trial.summary!)).toBeTruthy();

    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByDisplayValue('Review meza PRs')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(window.api.automations.delete).not.toHaveBeenCalled();

    fireEvent.click(within(card).getByRole('button', { name: 'Create' }));
    const created = await screen.findByRole('button', { name: 'Created Review meza PRs' });
    expect(document.querySelector('[data-automation-draft]')).toBeNull();
    fireEvent.click(created);
    expect(useAppStore.getState().selection).toEqual({ kind: 'automation', folder: draft.folder, run: null });
  });

  test('a command shows in the sheet, on the page and in its runs: alone, its output’s last line; before an agent, a check that found nothing; and a sheet opened as another closes stays', async () => {
    const disk = automation('disk', { name: 'Disk space', command: 'df -h / | tail -1', instructions: '' });
    const red = automation('red', { name: 'Fix red main', command: 'gh run list --json databaseId' });
    fakeAutomations([disk, red], {
      [disk.folder]: [
        run('d1', { summary: '42% used, 9G free', output: '42% used, 9G free\n', exitCode: 0 }),
        run('d2', { outcome: 'failed', summary: 'Exited 3: / is 93% full', output: '/ is 93% full\n', exitCode: 3 }),
      ],
      [red.folder]: [
        run('r1', { summary: 'Nothing to do', output: '', exitCode: 0 }),
        run('r2', { sessionId: 'auto-r2', summary: 'Made T-702', output: '{"databaseId":4471}\n', exitCode: 0 }),
      ],
    });

    const page = render(<AutomationPage folder={disk.folder} />);
    expect(await screen.findByText('df -h / | tail -1')).toBeTruthy();
    expect(screen.queryByText('Instructions')).toBeNull();
    expect(screen.queryByText('Agent')).toBeNull();
    expect(screen.queryByText('Notes')).toBeNull();
    const line = (text: string) => screen.getByText(text).className;
    expect(line('42% used, 9G free')).toContain('font-mono');
    expect(line('Exited 3: / is 93% full')).toContain('font-mono');
    expect(document.querySelector('[data-run="d1"]')!.textContent).toContain('0.7s');
    page.unmount();

    render(<AutomationPage folder={red.folder} />);
    expect(await screen.findByText('Runs first. The agent wakes only when it prints something.')).toBeTruthy();
    expect(screen.getByText('Instructions')).toBeTruthy();
    expect(screen.getByText('Agent')).toBeTruthy();
    expect(line('Nothing to do')).toContain('text-text-tertiary');
    expect(line('Made T-702')).not.toContain('font-mono');

    window.api.automations.create = vi.fn(async (body: Record<string, unknown>) => ({
      ...automation('new'),
      ...(body as Partial<AutomationView>),
    }));
    render(<AutomationSheetHost />);
    act(() => openAutomationSheet());
    const sheet = (await screen.findByText('New automation')).closest<HTMLElement>('[data-automation-sheet]')!;
    const create = within(sheet).getByRole<HTMLButtonElement>('button', { name: 'Create' });
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Name' }), { target: { value: 'Disk space' } });
    expect(within(sheet).getByText('Needs a command, instructions, or both.')).toBeTruthy();
    expect(create.disabled).toBe(true);
    fireEvent.change(within(sheet).getByRole('textbox', { name: /Instructions/ }), {
      target: { value: 'Clear the cache if it is full.' },
    });
    expect(within(sheet).getByText('Runs an agent.')).toBeTruthy();
    expect(within(sheet).getByText('Agent')).toBeTruthy();
    fireEvent.change(within(sheet).getByRole('textbox', { name: /Instructions/ }), { target: { value: '' } });
    fireEvent.change(within(sheet).getByRole('textbox', { name: /Command/ }), { target: { value: 'df -h /' } });
    expect(within(sheet).getByText('Runs the command.')).toBeTruthy();
    expect(create.disabled).toBe(false);
    expect(within(sheet).queryByText('Agent')).toBeNull();
    fireEvent.change(within(sheet).getByRole('textbox', { name: /Instructions/ }), {
      target: { value: 'Clear the cache if it is full.' },
    });
    expect(
      within(sheet).getByText('The agent wakes only when the command prints something, and reads what it printed.'),
    ).toBeTruthy();
    expect(within(sheet).getByText('Agent')).toBeTruthy();
    fireEvent.click(create);
    await waitFor(() =>
      expect(window.api.automations.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Disk space',
          command: 'df -h /',
          instructions: 'Clear the cache if it is full.',
        }),
        undefined,
      ),
    );

    act(() => openAutomationSheet());
    await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
    expect(screen.getByText('New automation')).toBeTruthy();
  });

  test('a long history shows its newest runs a page more at a time, calls that ran nothing among them, and long text folds until shown', async () => {
    // Its times are words for how long ago they were, so the day has to be the same at every hour it runs.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 22, 12));
    const hour = 3_600_000;
    const now = Date.now();
    const history = Array.from({ length: 40 }, (_, i) =>
      run(`r${i}`, { startedAt: now - i * hour, endedAt: now - i * hour + 20_000, summary: `Pass ${i}` }),
    );
    const call = (id: number, hoursAgo: number, over: Partial<SkippedView>): SkippedView => ({
      id,
      at: now - hoursAgo * hour,
      words: 'A pull request changed',
      key: `meza#${id}`,
      reason: 'capped',
      original: null,
      ...over,
    });
    const turnedAway = [
      call(9, 0.5, { reason: 'duplicate', original: { at: now - hour, ran: true } }),
      call(8, 2.4, {}),
      call(7, 2.5, {}),
      call(6, 2.6, {}),
      call(5, 30.5, { reason: 'duplicate', original: { at: now - 31 * hour, ran: false } }),
    ];
    const sentinel = automation('sentinel', {
      name: 'Meza PR sentinel',
      triggers: [{ kind: 'event', on: 'pr-changed', words: 'A pull request in meza changes' }],
      cap: 30,
      instructions: 'Review what changed.\n'.repeat(20),
      notes: 'Reviewed through #561.\n'.repeat(40),
    });
    fakeAutomations([sentinel], { [sentinel.folder]: history }, { [sentinel.folder]: turnedAway });
    // jsdom lays nothing out: a block is as tall as its text is long.
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.textContent?.length ?? 0;
    });
    render(<AutomationPage folder={sentinel.folder} />);

    const runRows = () => [...document.querySelectorAll<HTMLElement>('[data-run]')];
    const rows = () => [...document.querySelectorAll<HTMLElement>('[data-run], [data-skipped]')];
    await waitFor(() => expect(runRows()).toHaveLength(10));
    await waitFor(() => expect(rows()).toHaveLength(12));
    expect(screen.queryByRole('heading', { name: 'Deliveries' })).toBeNull();
    const runsPart = screen.getByRole('heading', { name: 'Runs' }).parentElement!;
    expect(runRows()[0].textContent).toMatch(/^\d{1,2}:\d{2}Schedule/);
    // By time among the runs; three capped calls in a row are one row.
    expect(rows()[1].textContent).toMatch(/A pull request changedmeza#9Skipped: duplicate of the \d{1,2}:\d{2} run$/);
    expect(rows()[1].tagName).toBe('DIV');
    expect(rows()[4].textContent).toMatch(/meza#8\+2Skipped: over its limit of 30 runs an hour \(set in Edit\)$/);
    // One older than the runs shown waits for them.
    expect(screen.queryByText(/duplicate of the call at/)).toBeNull();

    fireEvent.click(within(runsPart).getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(runRows()).toHaveLength(35));
    expect(window.api.automations.runs).toHaveBeenLastCalledWith(sentinel.folder, 26, 'r9');
    // A day or more back, a row says which day.
    expect(runRows()[30].textContent).toMatch(/^[A-Za-z]{3} \d{1,2}:\d{2}Schedule/);
    await waitFor(() =>
      expect(rows()[33].textContent).toMatch(/Skipped: duplicate of the call at [A-Za-z]{3} \d{1,2}:\d{2}$/),
    );
    fireEvent.click(within(runsPart).getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(runRows()).toHaveLength(40));
    expect(within(runsPart).queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(window.api.automations.skipped).toHaveBeenLastCalledWith(sentinel.folder, undefined);

    // A change elsewhere reloads what is shown, no more and no less.
    await act(async () => {
      for (const callback of changed) callback();
    });
    await waitFor(() => expect(window.api.automations.runs).toHaveBeenLastCalledWith(sentinel.folder, 41, undefined));
    expect(runRows()).toHaveLength(40);

    const instructionsPart = screen.getByRole('heading', { name: 'Instructions' }).parentElement!;
    const folded = () => instructionsPart.querySelector<HTMLElement>('[style*="max-height"]')!.style.maxHeight;
    expect(folded()).toBe('160px');
    fireEvent.click(within(instructionsPart).getByRole('button', { name: 'Show more' }));
    expect(folded()).toBe('640px');
    expect(within(instructionsPart).queryByRole('button', { name: 'Show more' })).toBeNull();
    const notesPart = screen.getByRole('heading', { name: 'Notes' }).parentElement!;
    expect(within(notesPart).getByRole('button', { name: 'Show more' })).toBeTruthy();
    height.mockRestore();
  });
});
