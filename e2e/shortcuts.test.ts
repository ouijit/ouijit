import { test, expect, enterProject, launchApp, createTestRepo, openBoard, shellReady } from './fixtures';
import type { ElectronApplication, Page } from '@playwright/test';
import * as path from 'node:path';

/**
 * The keys the app takes, pressed in a real window over a real terminal. The
 * renderer goes by `navigator.platform`, so each platform's keys run on
 * either one.
 */
const PLATFORMS = [
  { name: 'macOS', platform: 'MacIntel', mod: 'Meta', shift: 'Shift+Meta', diff: 'Meta+d' },
  { name: 'Linux', platform: 'Linux x86_64', mod: 'Control', shift: 'Control+Shift', diff: 'Control+Shift+d' },
];

const selection = (page: Page) => page.evaluate(() => (window as any).__appStore.getState().selection);
const order = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).__terminalStore.getState().order);
const displays = (page: Page): Promise<Record<string, any>> =>
  page.evaluate(() => (window as any).__terminalStore.getState().displayStates);
const front = (page: Page) => page.locator('.project-card--active').getAttribute('data-pty-id');

async function runAs(page: Page, platform: string): Promise<void> {
  await page.addInitScript((value) => {
    Object.defineProperty(navigator, 'platform', { get: () => value });
  }, platform);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
}

async function openShortcuts(page: Page, mod: string): Promise<void> {
  await page.keyboard.press(`${mod}+,`);
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Shortcuts' }).click();
}

const key = (page: Page, label: string) => page.getByRole('button', { name: new RegExp(`^${label} shortcut: `) });
const row = (page: Page, label: string) => page.locator('[data-shortcut]').filter({ has: key(page, label) });

async function record(page: Page, label: string, press: string): Promise<void> {
  await key(page, label).click();
  await page.keyboard.press(press);
}

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('.project-card--active .terminal-xterm-container').first().click();
}

/** Runs `command` in the terminal in front, once its shell is there to take it. */
async function runInTerminal(page: Page, command: string, printed: string): Promise<void> {
  await focusTerminal(page);
  await shellReady(page);
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
  await expect(page.locator('.project-card--active .xterm-rows').first()).toContainText(printed, { timeout: 10_000 });
}

for (const { name, platform, mod, shift, diff } of PLATFORMS) {
  test(`every action runs on its key, over a focused terminal, with ${name}'s keys`, async ({ appPage, testRepo }) => {
    test.setTimeout(90_000);
    const { repoPath } = testRepo;
    await appPage.evaluate(async (rp) => {
      await window.api.addProject(rp);
      await window.api.task.create(rp, 'First');
      await window.api.task.create(rp, 'Second');
      await window.api.hooks.save(rp, { id: 'run', type: 'run', name: 'Run', command: 'sleep 60' });
      await window.api.globalSettings.set(`experimental:${rp}`, JSON.stringify({ github: true }));
    }, repoPath);
    await runAs(appPage, platform);
    await enterProject(appPage, repoPath);

    // A modifier alone runs nothing, with actions that have no key among them.
    await appPage.keyboard.press(mod);
    expect(await order(appPage)).toEqual([]);

    // The actions that start with no key get one.
    await openShortcuts(appPage, mod);
    expect((await selection(appPage)).kind).toBe('app-settings');
    await record(appPage, 'Pull requests', `${mod}+Alt+p`);
    await record(appPage, 'New project terminal', `${mod}+Alt+o`);
    await record(appPage, 'Shell beside the terminal', `${mod}+j`);
    await expect(appPage.locator('[data-recording]')).toHaveCount(0);
    await appPage.keyboard.press('Escape');

    // New terminal, then the rest pressed with a terminal focused.
    const opened = async (press: string) => {
      const before = (await order(appPage)).length;
      await appPage.keyboard.press(press);
      await expect.poll(async () => (await order(appPage)).length, { timeout: 10_000 }).toBe(before + 1);
      const [id] = await order(appPage);
      await expect.poll(() => front(appPage), { timeout: 10_000 }).toBe(id);
      await focusTerminal(appPage);
      return id;
    };
    const first = await opened(`${mod}+i`);
    const shell = await opened(`${mod}+Alt+o`);
    expect((await displays(appPage))[shell]).toMatchObject({ taskId: null, projectPath: repoPath });

    await appPage.keyboard.press(diff);
    await expect.poll(async () => (await displays(appPage))[shell].diffPanelOpen).toBe(true);
    await appPage.keyboard.press(diff);
    await expect.poll(async () => (await displays(appPage))[shell].diffPanelOpen).toBe(false);

    // The shell sits beside the terminal, both on screen, and the runner is a panel of its own.
    const panels = async () => (await displays(appPage))[shell].panels.map((p: any) => (p.shell ? 'shell' : p.kind));
    await appPage.keyboard.press(`${mod}+j`);
    await expect.poll(panels).toEqual(['shell']);
    const terminals = appPage.locator('.project-card--active .xterm');
    await expect(terminals).toHaveCount(2);
    for (const terminal of await terminals.all()) {
      await expect.poll(async () => (await terminal.boundingBox())?.width ?? 0).toBeGreaterThan(100);
    }
    // What is typed next goes to the shell just opened.
    await expect(terminals.nth(1).locator('.xterm-helper-textarea')).toBeFocused();
    await focusTerminal(appPage);
    await appPage.keyboard.press(`${mod}+p`);
    await expect.poll(panels).toEqual(['shell', 'runner']);

    await focusTerminal(appPage);
    await appPage.keyboard.press(`${mod}+w`);
    await expect.poll(() => order(appPage)).toEqual([first]);

    // The palette opens and closes over the terminal, and a new task is written over it.
    await focusTerminal(appPage);
    await appPage.keyboard.press(`${mod}+k`);
    await expect(appPage.getByTestId('command-palette')).toBeVisible();
    await appPage.keyboard.press(`${mod}+k`);
    await expect(appPage.getByTestId('command-palette')).toHaveCount(0);
    await appPage.keyboard.press(`${mod}+n`);
    await expect(appPage.getByTestId('composer-sheet')).toBeVisible();
    await appPage.keyboard.press('Escape');
    await expect(appPage.getByTestId('composer-sheet')).toHaveCount(0);

    // Between places, and back and forward over them.
    await focusTerminal(appPage);
    await appPage.keyboard.press(`${mod}+t`);
    await expect.poll(async () => (await selection(appPage)).page).toBe('board');
    await appPage.keyboard.press(`${mod}+Alt+p`);
    await expect.poll(async () => (await selection(appPage)).page).toBe('pull-requests');
    await appPage.keyboard.press(`${mod}+[`);
    await expect.poll(async () => (await selection(appPage)).page).toBe('board');
    await appPage.keyboard.press(`${mod}+]`);
    await expect.poll(async () => (await selection(appPage)).page).toBe('pull-requests');

    // Next and previous, over tasks with something open.
    await appPage.keyboard.press(`${mod}+t`);
    for (const [task, taskId] of [
      ['First', 1],
      ['Second', 2],
    ] as const) {
      await appPage.locator('.kanban-card', { hasText: task }).first().click({ button: 'right' });
      await appPage.locator('.context-menu--visible').getByRole('button', { name: 'Start', exact: true }).click();
      await expect
        .poll(async () => Object.values(await displays(appPage)).some((d) => d.taskId === taskId), { timeout: 15_000 })
        .toBe(true);
      await expect(appPage.locator('.project-card--active .terminal-xterm-container')).toBeVisible();
      if (task === 'First') await appPage.keyboard.press(`${mod}+t`);
    }
    const shownTask = async () => (await displays(appPage))[(await front(appPage)) ?? '']?.taskId;
    await expect.poll(shownTask).toBe(2);
    await focusTerminal(appPage);
    await appPage.keyboard.press(`${shift}+]`);
    await expect.poll(shownTask).toBe(1);
    await appPage.keyboard.press(`${shift}+[`);
    await expect.poll(shownTask).toBe(2);
  });

  test(`keys no action has reach the terminal, with ${name}'s keys`, async ({ appPage, testRepo }) => {
    test.setTimeout(60_000);
    await runAs(appPage, platform);
    await enterProject(appPage, testRepo.repoPath);
    await appPage.keyboard.press(`${mod}+i`);
    await expect(appPage.locator('.project-card--active .xterm')).toBeVisible({ timeout: 10_000 });
    // Raw, so each key the terminal gets is printed by name.
    await runInTerminal(appPage, 'stty raw -echo; echo REA""DY; cat -v', 'READY');
    const [id] = await order(appPage);
    const rows = appPage.locator('.project-card--active .xterm-rows').first();

    for (const letter of ['d', 'b', 's']) await appPage.keyboard.press(`Control+${letter}`);
    await expect(rows).toContainText('^D^B^S');
    expect((await displays(appPage))[id].diffPanelOpen).toBe(false);

    // One an action has does not, until the action gives it up; its new key takes over.
    await appPage.keyboard.press(`${mod}+k`);
    await expect(appPage.getByTestId('command-palette')).toBeVisible();
    await appPage.keyboard.press('Escape');
    await openShortcuts(appPage, mod);
    await record(appPage, 'Command palette', 'Control+g');
    if (mod === 'Control') {
      await expect(row(appPage, 'Command palette').getByRole('status')).toContainText('used by the canvas');
      await appPage.keyboard.press('Control+y');
    }
    await expect(appPage.locator('[data-recording]')).toHaveCount(0);
    await appPage.keyboard.press('Escape');
    await focusTerminal(appPage);
    await appPage.keyboard.press('Control+k');
    await expect(rows).toContainText('^D^B^S^K');
    await appPage.keyboard.press(mod === 'Control' ? 'Control+y' : 'Control+g');
    await expect(appPage.getByTestId('command-palette')).toBeVisible();
    expect(await rows.textContent()).not.toMatch(/\^[GY]/);
  });
}

test('Settings records a key, moves one from another action, resets, and keeps only the changes across a restart', async ({
  appPage,
  electronApp,
  testRepo,
  userDataDir,
}) => {
  test.setTimeout(60_000);
  const mac = process.platform === 'darwin';
  const mod = mac ? 'Meta' : 'Control';
  const diff = mac ? 'Meta+d' : 'Control+Shift+d';
  const shown = mac ? '⌘ D' : 'Ctrl+Shift+D';
  let relaunched: ElectronApplication | undefined;
  try {
    await enterProject(appPage, testRepo.repoPath);
    await openShortcuts(appPage, mod);
    const resets = (page: Page) => page.getByRole('button', { name: /^Reset / });
    await expect(resets(appPage)).toHaveCount(0);

    // Clicking low on another row's key moves the recording there, though the rows shift as it does.
    await key(appPage, 'Board').click();
    const { width, height } = (await key(appPage, 'Settings').boundingBox())!;
    await key(appPage, 'Settings').click({ position: { x: width / 2, y: height - 2 } });
    await expect(key(appPage, 'Settings')).toHaveText('Press keys');
    await expect(appPage.locator('[data-recording]')).toHaveCount(1);
    await appPage.keyboard.press('Escape');

    await record(appPage, 'Board', 'F6');
    await expect(key(appPage, 'Board')).toHaveText('F6');

    await record(appPage, 'Shell beside the terminal', diff);
    const shell = row(appPage, 'Shell beside the terminal');
    await expect(shell.getByRole('status')).toHaveText(`${shown} is used by Diff.`);
    await expect(key(appPage, 'Diff')).toHaveText(shown);
    await shell.getByRole('button', { name: 'Use it here' }).click();
    await expect(key(appPage, 'Shell beside the terminal')).toHaveText(shown);
    await expect(key(appPage, 'Diff')).toHaveText('Set');
    await expect(resets(appPage)).toHaveCount(3);

    await row(appPage, 'Board').getByRole('button', { name: 'Reset Board' }).click();
    await expect(key(appPage, 'Board')).toHaveText(mac ? '⌘ T' : 'Ctrl+T');
    // Answered after the writes sent before it.
    await appPage.evaluate(() => window.api.globalSettings.get('ui:shortcuts'));
    await electronApp.close();

    relaunched = await launchApp(userDataDir);
    const page = await relaunched.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    // It opens where it closed.
    await page.getByRole('button', { name: 'Close settings' }).click();
    await openBoard(page, testRepo.repoPath);
    await page.keyboard.press(`${mod}+i`);
    await expect(page.locator('.project-card--active .xterm')).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press(diff);
    const [id] = await order(page);
    await expect.poll(async () => (await displays(page))[id].panels.length).toBe(1);
    expect((await displays(page))[id].diffPanelOpen).toBe(false);
    await openShortcuts(page, mod);
    await expect(key(page, 'Shell beside the terminal')).toHaveText(shown);
    await expect(key(page, 'Diff')).toHaveText('Set');
    await expect(key(page, 'Board')).toHaveText(mac ? '⌘ T' : 'Ctrl+T');
    await expect(resets(page)).toHaveCount(2);
  } finally {
    await relaunched?.close().catch(() => {});
  }
});

test("a chat's agent stops on Esc, or only on the key set instead", async ({ userDataDir }) => {
  test.setTimeout(60_000);
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const repo = createTestRepo();
  const app = await launchApp(userDataDir, { OUIJIT_E2E_CHAT: path.join(__dirname, 'cassettes', 'chat-turn') });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await enterProject(page, repo.repoPath);
    await page.evaluate(() => window.api.globalSettings.set('homeChat:sandbox', 'none'));
    await openShortcuts(page, mod);
    await record(page, 'Stop the agent', `${mod}+Escape`);
    await expect(key(page, 'Stop the agent')).toHaveText(/Esc$/);
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('switch', { name: /^Chat/ }).click();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await page
      .getByRole('complementary', { name: 'Sidebar' })
      .getByRole('group', { name: 'Pinned chats' })
      .getByRole('button', { name: 'New chat' })
      .click();
    const id = await page.evaluate(async () => (await window.api.homeChat.list()).currentId);
    const info = () => page.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.info, id);
    await expect.poll(async () => (await info())?.status, { timeout: 20_000 }).toBe('idle');
    const composer = page.getByPlaceholder('Send a message');
    await composer.fill('Write two paragraphs about sandboxes.');
    await composer.press('Enter');

    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    await expect(stop).toBeVisible();
    await composer.press('Escape');
    expect((await info())?.stopping ?? false).toBe(false);
    await composer.press(`${mod}+Escape`);
    await expect.poll(async () => (await info())?.stopping ?? false).toBe(true);
    await expect(stop).toHaveCount(0);
  } finally {
    await app.close().catch(() => {});
    repo.cleanup();
  }
});
