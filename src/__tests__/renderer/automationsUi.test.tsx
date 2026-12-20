import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Sidebar } from '../../components/SidebarReact';
import { AutomationSheetHost } from '../../components/automations/AutomationSheet';
import { ChatView } from '../../components/chat/ChatView';
import { useAppStore } from '../../stores/appStore';
import { useUIStore } from '../../stores/uiStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useMachineStore } from '../../stores/machineStore';
import { useChatStore } from '../../stores/chatStore';
import { listenForAutomations, useAutomationStore } from '../../stores/automationStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { NO_CAPABILITIES, type ChatNode, type ChatSessionInfo } from '../../chat/model';
import type { AutomationSummary, AutomationView, RunView } from '../../automations/types';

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
    needsYou: false,
    waitingOn: null,
    failingUnseen: false,
    triggers: [{ kind: 'schedule', every: 300, words: 'Every 5 minutes' }],
    agent: 'claude',
    sandbox: 'default',
    runsIn: 'nono',
    startIn: `${HOME}/${id}`,
    cap: 1,
    timeLimit: 600,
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
function fakeAutomations(views: AutomationView[], runs: Record<string, RunView[]> = {}) {
  const byFolder = new Map(views.map((v) => [v.folder, v]));
  const announce = () => changed.forEach((callback) => callback());
  const api = window.api.automations;
  api.list = vi.fn(async (): Promise<AutomationSummary[]> => [...byFolder.values()].filter((v) => v.state !== 'draft'));
  api.get = vi.fn(async (folder: string) => {
    const view = byFolder.get(folder);
    if (!view) throw new Error(`No automation ${folder}`);
    return view;
  });
  api.runs = vi.fn(async (folder: string) => runs[folder] ?? []);
  api.confirm = vi.fn(async (folder: string) => {
    const view = { ...byFolder.get(folder)!, state: 'active' as const };
    byFolder.set(folder, view);
    announce();
    return view;
  });
  api.run = vi.fn(async () => ({ status: 'accepted' as const, delivery: 1 }));
  api.onChanged = vi.fn((callback: () => void) => {
    changed.push(callback);
    return () => {};
  });
}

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

describe('automations in the app', () => {
  test('each is listed where it belongs: its view, its project, its machine, Inbox when it needs you, and the band when pinned', async () => {
    const brief = automation('brief', { name: 'Morning brief' });
    const ci = automation('ci', { name: 'Watch CI', state: 'paused' });
    const review = automation('review', {
      name: 'Review PRs',
      project: ALPHA.path,
      folder: `${ALPHA.path}/.ouijit/automations/review`,
      needsYou: true,
    });
    fakeAutomations([brief, ci, review]);
    listenForAutomations();
    await act(async () => {
      for (const callback of changed) callback();
    });
    await waitFor(() => expect(useAutomationStore.getState().automations).toHaveLength(3));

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

    await pickView('Inbox');
    expect(rows()).toEqual([expect.stringContaining('Review PRs')]);

    // Pinned, it moves to the band and out of the lists.
    act(() => useHomeChatStore.setState({ pinnedIds: [`automation:${brief.folder}`] }));
    const band = document.querySelector<HTMLElement>('[data-band]')!;
    expect(within(band).getByText('Morning brief')).toBeTruthy();
    await pickView('Automations');
    expect(rows()).toEqual([
      expect.stringContaining('Morning brief'),
      expect.stringContaining('Watch CI'),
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
      outcome: 'reported',
      summary: 'Found #418 and staged 2 draft comments on it.',
      reportPath: null,
      woke: 'Trial run',
      wokeSource: 'manual',
      wokeKey: null,
      more: 0,
      opened: false,
      waiting: false,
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
});
