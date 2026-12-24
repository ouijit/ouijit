import { test, expect, enterProject, shellReady, type Cli } from './fixtures';
import type { Page } from '@playwright/test';
import * as path from 'node:path';

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

const selection = (appPage: Page) => appPage.evaluate(() => (window as any).__appStore.getState().selection);

/**
 * The pixel centre of `text`'s first cell in the front terminal. xterm draws
 * links itself, so there is no element to click: the cell comes from the
 * screen's size divided into its rows, and the width xterm measured for one
 * character.
 */
async function cellOf(appPage: Page, text: string): Promise<{ x: number; y: number } | null> {
  return appPage.evaluate((text) => {
    const xterm = document.querySelector('.project-card--active .xterm');
    if (!xterm) return null;
    const screen = xterm.querySelector('.xterm-screen')!.getBoundingClientRect();
    const rows = Array.from(xterm.querySelectorAll('.xterm-rows > div'));
    const measure = xterm.querySelector('.xterm-char-measure-element')!;
    const cellWidth = measure.getBoundingClientRect().width / measure.textContent!.length;
    const cols = Math.round(screen.width / cellWidth);
    const cellHeight = screen.height / rows.length;
    // The output line, not the command line that echoed it: that one starts with the prompt.
    const row = rows.findIndex((r) => r.textContent!.startsWith(text));
    if (row < 0) return null;
    const col = Math.min(4, cols - 1);
    return {
      x: screen.left + (col + 0.5) * (screen.width / cols),
      y: screen.top + (row + 0.5) * cellHeight,
    };
  }, text);
}

test('clicking an ouijit:// link printed in a terminal opens what it names', async ({ appPage, testRepo }) => {
  await enterProject(appPage, testRepo.repoPath);
  await appPage.keyboard.press(`${modifier}+i`);
  await expect(appPage.locator('.project-card--active .xterm')).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await selection(appPage)).kind, { timeout: 10_000 }).toBe('terminal');
  await shellReady(appPage);

  const link = `ouijit://${path.basename(testRepo.repoPath)}/board`;
  // The quotes keep the link out of the typed command line, so only the output matches.
  await appPage.keyboard.type(`echo ouijit:/""/${path.basename(testRepo.repoPath)}/board`);
  await appPage.keyboard.press('Enter');
  // xterm drops the link under the pointer when its row is drawn again, so the output and the prompt after it come first.
  await expect(appPage.locator('.project-card--active .xterm-rows')).toContainText(
    new RegExp(`${link}\\s*\\S*[$%#>]\\s*$`),
  );

  let cell: { x: number; y: number } | null = null;
  await expect.poll(async () => (cell = await cellOf(appPage, link)), { timeout: 10_000 }).not.toBeNull();
  // Only entering another cell makes xterm look for a link again.
  let x = cell!.x;
  await expect
    .poll(async () => {
      x = x === cell!.x ? x + 20 : cell!.x;
      await appPage.mouse.move(x, cell!.y);
      return appPage.locator('.project-card--active .xterm-cursor-pointer').count();
    })
    .toBe(1);
  await appPage.mouse.click(x, cell!.y);

  await expect
    .poll(() => selection(appPage), { timeout: 5_000 })
    .toEqual({
      kind: 'page',
      projectPath: testRepo.repoPath,
      page: 'board',
    });
  await expect(appPage.locator('.kanban-board')).toBeVisible();
});

const taskTerminals = async (cli: Cli, repoPath: string, taskNumber: number): Promise<string[]> =>
  (await cli<Array<{ sessionId: string; taskNumber?: number | null }>>('session list', { project: repoPath }))
    .filter((t) => t.taskNumber === taskNumber)
    .map((t) => t.sessionId);

const status = (appPage: Page, ptyId: string) =>
  appPage.evaluate((id) => (window as any).__terminalStore.getState().displayStates[id]?.status, ptyId);

test('a background done hook closes its terminal once its command succeeds, and keeps it open when it fails', async ({
  appPage,
  testRepo,
  cli,
}) => {
  const repoPath = testRepo.repoPath;
  await appPage.clock.install();
  await enterProject(appPage, repoPath);

  const runDoneHook = async (name: string, command: string): Promise<{ taskNumber: number; ptyId: string }> => {
    await cli(`hook set done --name Done --command "${command}"`, { project: repoPath });
    const { task } = await cli<{ task: { taskNumber: number } }>(`task create "${name}"`, { project: repoPath });
    await cli(`task start ${task.taskNumber} --skip-hook`, { project: repoPath });
    // The start terminal has to be in the list first, or it reads as the hook's.
    await expect.poll(() => taskTerminals(cli, repoPath, task.taskNumber), { timeout: 10_000 }).toHaveLength(1);
    const before = await taskTerminals(cli, repoPath, task.taskNumber);
    await cli(`task set-status ${task.taskNumber} done --run-hook`, { project: repoPath });
    let ptyId: string | undefined;
    await expect
      .poll(
        async () => (ptyId = (await taskTerminals(cli, repoPath, task.taskNumber)).find((id) => !before.includes(id))),
        { timeout: 15_000 },
      )
      .toBeTruthy();
    return { taskNumber: task.taskNumber, ptyId: ptyId! };
  };

  const passed = await runDoneHook('Tidy on success', 'true');
  await expect.poll(() => status(appPage, passed.ptyId), { timeout: 10_000 }).toBe('success');
  await appPage.clock.fastForward(4_000);
  await expect
    .poll(async () => (await taskTerminals(cli, repoPath, passed.taskNumber)).includes(passed.ptyId), {
      timeout: 8_000,
    })
    .toBe(false);

  const failed = await runDoneHook('Stay on failure', 'false');
  await expect.poll(() => status(appPage, failed.ptyId), { timeout: 10_000 }).toBe('error');
  // Past AUTO_CLOSE_GRACE_MS (3s), when a successful one would have closed.
  await appPage.clock.fastForward(4_000);
  expect(await taskTerminals(cli, repoPath, failed.taskNumber)).toContain(failed.ptyId);
});

test('an exit code and a title still count when the output splits them across reads', async ({ appPage, testRepo }) => {
  await enterProject(appPage, testRepo.repoPath);
  await appPage.keyboard.press(`${modifier}+i`);
  await expect(appPage.locator('.project-card--active .xterm')).toBeVisible({ timeout: 10_000 });
  const ptyId = await appPage.evaluate(() => (window as any).__terminalStore.getState().order[0] as string);
  const display = () => appPage.evaluate((id) => (window as any).__terminalStore.getState().displayStates[id], ptyId);
  await expect.poll(async () => (await display())?.status, { timeout: 10_000 }).toBe('ready');

  // Longer apart than the window reads its output in batches.
  await appPage.locator('.project-card--active .xterm').click();
  await appPage.keyboard.type(
    `printf '\\033]0;half'; sleep 1; printf 'way\\007\\033]133;D;'; sleep 1; printf '9\\007'; read`,
  );
  await appPage.keyboard.press('Enter');
  await expect.poll(async () => (await display())?.status, { timeout: 10_000 }).toBe('error');
  expect((await display())?.lastOscTitle).toBe('halfway');
});
