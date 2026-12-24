import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MainView } from '../../components/MainView';
import { AppGeneralSettings } from '../../components/settings/AppSettingsSections';
import { useAppStore } from '../../stores/appStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useProjectStore } from '../../stores/projectStore';
import {
  getProjectConfig,
  loadProjectConfig,
  saveTaskOpening,
  useProjectDataStore,
} from '../../stores/projectDataStore';
import { opensAsChat } from '../../services/chatSettings';

vi.mock('../../components/terminal/terminalReact', () => ({
  OuijitTerminal: class {},
  resolveTerminalLabel: () => '',
  refreshTerminalsGitStatus: vi.fn(),
  refreshTerminalGitStatus: vi.fn(),
  hydrateTerminalFont: vi.fn(),
  setTerminalFontFamily: vi.fn(),
  setTerminalFontSize: vi.fn(),
}));

const ALPHA = { name: 'alpha', path: '/p/alpha' };
const BETA = { name: 'beta', path: '/p/beta' };

test("is one page: App's sections and a project's, one at a time; each project chooses how its tasks open, and sets its terminal and chat hooks side by side", async () => {
  const stored: Record<string, string> = { 'chat:enabled': '1' };
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored[key]);
  vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
    stored[key] = value;
    return { success: true };
  });
  useHomeChatStore.setState({ enabled: true });
  useProjectDataStore.setState({ configByProject: {} });
  useAppStore.setState({ projects: [ALPHA, BETA] });
  useAppStore.getState().select({ kind: 'page', projectPath: ALPHA.path, page: 'board' });
  useAppStore.getState().select({ kind: 'app-settings' });
  render(<MainView />);
  const nav = screen.getByRole('navigation', { name: 'Settings' });
  const heading = () => screen.getByRole('heading', { level: 1 }).textContent;

  // App opens on General; another App section replaces it rather than following it down the page.
  expect(heading()).toBe('General');
  expect(screen.getByText('Projects folder')).toBeTruthy();
  fireEvent.click(within(nav).getByRole('button', { name: 'Appearance' }));
  expect(heading()).toBe('Appearance');
  expect(screen.queryByText('Projects folder')).toBeNull();
  expect(screen.getByText('Font family')).toBeTruthy();

  // The project side is about the project settings were opened from, and a section of it is that project's page.
  fireEvent.click(within(nav).getByRole('button', { name: 'Tasks' }));
  expect(useAppStore.getState().selection).toEqual({ kind: 'page', projectPath: ALPHA.path, page: 'settings' });
  expect(heading()).toBe('Tasks');
  await loadProjectConfig(ALPHA.path);

  // Terminal hooks and chat hooks are two lists of the same four moves, whichever way new tasks open.
  const part = (title: string) => screen.getByRole('heading', { name: title }).closest('section')!;
  const rows = (title: string) =>
    within(part(title))
      .getAllByText(/^Runs when/)
      .map((description) => [description.previousSibling?.textContent, description.textContent]);
  const MOVES = [
    ['Start', 'Runs when a task moves to In Progress'],
    ['Continue', 'Runs when reopening an In Progress task'],
    ['Review', 'Runs when a task moves to In Review'],
    ['Done', 'Runs when a task moves to Done'],
  ];
  await waitFor(() => expect(rows('Terminal hooks')).toEqual(MOVES));
  expect(rows('Chat hooks')).toEqual(MOVES);
  expect(within(part('Chat hooks')).getByText('$OUIJIT_TASK_DESCRIPTION')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Choose where new tasks open' }));
  // With Chat on, a project's tasks open as chats until it picks Terminal.
  fireEvent.click(screen.getByRole('menuitem', { name: 'Terminal' }));
  await waitFor(() => expect(getProjectConfig(ALPHA.path)?.taskOpening.surface).toBe('terminal'));
  expect(rows('Terminal hooks')).toEqual(MOVES);
  expect(await opensAsChat(ALPHA.path, undefined)).toBe(false);
  expect(await opensAsChat(BETA.path, undefined)).toBe(true);

  // The project's agent follows the app's task agent until it picks its own.
  expect(screen.getByRole('button', { name: 'Choose the task chat agent' }).textContent).toContain(
    'App default (Claude Code)',
  );
  // Pi's approvals are one app-wide setting, so picking Pi here doesn't offer them as if they were this project's.
  fireEvent.click(screen.getByRole('button', { name: 'Choose the task chat agent' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /^Pi/ }));
  await waitFor(() => expect(getProjectConfig(ALPHA.path)?.taskOpening.agent).toBe('pi'));
  expect(screen.queryByText('Ask before Pi runs tools')).toBeNull();

  // A chat hook is edited as a script and a message, the message previewed for a sample task.
  const edit = (label: string) => {
    const row = within(part('Chat hooks')).getByText(label).closest('div.group') as HTMLElement;
    fireEvent.click(within(row).getByRole('button'));
  };
  edit('Review');
  fireEvent.change(await screen.findByLabelText('Script'), { target: { value: 'npm test' } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Check $OUIJIT_TASK_NAME' } });
  expect(screen.getByTestId('chat-hook-message-preview').textContent).toBe('Check Add a dark mode toggle');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(getProjectConfig(ALPHA.path)?.taskOpening.chatHooks.review).toEqual({
      script: 'npm test',
      message: 'Check $OUIJIT_TASK_NAME',
    }),
  );
  expect(await within(part('Chat hooks')).findByText('Check $OUIJIT_TASK_NAME')).toBeTruthy();
  expect(within(part('Chat hooks')).getByText('npm test')).toBeTruthy();
  // A chat hook set to run somewhere of its own says where, as a terminal hook does.
  const opening = getProjectConfig(ALPHA.path)!.taskOpening;
  await saveTaskOpening(ALPHA.path, {
    ...opening,
    chatHooks: { ...opening.chatHooks, review: { ...opening.chatHooks.review, sandbox: 'nono' } },
  });
  expect(await within(part('Chat hooks')).findByText('Sandbox')).toBeTruthy();
  expect(window.api.hooks.save).not.toHaveBeenCalled();

  // Done closes the task's chats, so its chat hook is a script only.
  await waitFor(() => expect(screen.queryByLabelText('Script')).toBeNull());
  edit('Done');
  expect(await screen.findByLabelText('Script')).toBeTruthy();
  expect(screen.queryByLabelText('Message')).toBeNull();

  // App and the project each have a General; App's is App's.
  const [appGeneral, projectGeneral] = within(nav).getAllByRole('button', { name: 'General' });
  fireEvent.click(projectGeneral);
  expect(screen.getByText('Experimental')).toBeTruthy();
  fireEvent.click(appGeneral);
  expect(useAppStore.getState().selection).toEqual({ kind: 'app-settings' });
  expect(screen.getByText('Projects folder')).toBeTruthy();
});

test('a setting changed before the stored ones are read keeps the change, and the next click undoes it', async () => {
  const stored: Record<string, string> = {};
  const reads: Array<() => void> = [];
  const held = <T,>(value: T) => new Promise<T>((resolve) => reads.push(() => resolve(value)));
  vi.mocked(window.api.globalSettings.get).mockImplementation((key) => held(stored[key]));
  vi.mocked(window.api.getDefaultProjectsFolder).mockImplementation(() => held('/p'));
  vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
    stored[key] = value;
    return { success: true };
  });
  render(<AppGeneralSettings />);
  const sound = screen.getByRole('switch', { name: /Play a sound when a task is ready/ });
  const shown = () => sound.getAttribute('aria-checked');

  fireEvent.click(sound);
  expect(shown()).toBe('false');
  reads.forEach((answer) => answer());
  expect(await screen.findByText('/p')).toBeTruthy();
  expect(shown()).toBe('false');

  fireEvent.click(sound);
  expect(shown()).toBe('true');
  expect(stored.disableReadyAudio).toBe('0');
});

test('a setting that is not saved goes back to what is stored, and says so', async () => {
  vi.mocked(window.api.globalSettings.get).mockResolvedValue(undefined);
  const set = vi.mocked(window.api.globalSettings.set);
  useProjectStore.setState({ toasts: [] });
  render(<AppGeneralSettings />);
  const switches = screen.getAllByRole('switch');
  const shown = () => switches.map((each) => each.getAttribute('aria-checked'));
  const stored = shown();

  set.mockResolvedValue({ success: false });
  switches.forEach((each) => fireEvent.click(each));
  expect(shown()).not.toEqual(stored);
  await waitFor(() => expect(shown()).toEqual(stored));
  expect(useProjectStore.getState().toasts).toHaveLength(switches.length);

  set.mockRejectedValue(new Error('disk full'));
  fireEvent.click(switches[0]);
  await waitFor(() => expect(useProjectStore.getState().toasts).toHaveLength(switches.length + 1));
  expect(shown()).toEqual(stored);
});
