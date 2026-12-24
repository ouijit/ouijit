import { QUITTING_MS, endOuid, firstPage, launchApp, test, expect, projectRowButton } from './fixtures';
import type { Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** Adds the test repo and opens its settings from its row's menu in the sidebar. */
async function openProjectSettings(appPage: Page, repoPath: string): Promise<void> {
  await appPage.evaluate(async (rp: string) => {
    await window.api.addProject(rp);
    const projects = await window.api.refreshProjects();
    (window as unknown as { __appStore: { getState: () => any } }).__appStore.getState().setProjects(projects);
  }, repoPath);
  await (await projectRowButton(appPage, repoPath, /^More for /)).click();
  await appPage.locator('.context-menu--visible').getByRole('button', { name: 'Settings' }).click();
  await expect(appPage.getByRole('navigation', { name: 'Settings' })).toBeVisible({ timeout: 10_000 });
}

test("settings: a project's settings lead to App's from the same list, and the ready-audio toggle persists", async ({
  appPage,
  testRepo,
}) => {
  await openProjectSettings(appPage, testRepo.repoPath);

  // App's General is the first General in the list; the project's is under it.
  await appPage.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'General' }).first().click();

  await expect(appPage.getByRole('heading', { name: 'General' })).toBeVisible({ timeout: 10_000 });
  const selection = await appPage.evaluate(
    () => (window as unknown as { __appStore: { getState: () => any } }).__appStore.getState().selection,
  );
  expect(selection).toEqual({ kind: 'app-settings' });

  // The ready-audio toggle defaults to on (no persisted value yet).
  const soundRow = appPage.locator('label', { hasText: 'Play a sound when a task is ready' });
  const soundSwitch = soundRow.getByRole('switch');
  await expect(soundSwitch).toHaveAttribute('aria-checked', 'true');

  // Turning it off persists disableReadyAudio = '1' through the IPC boundary.
  await soundSwitch.click();
  await expect(soundSwitch).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => appPage.evaluate(() => window.api.globalSettings.get('disableReadyAudio'))).toBe('1');

  // Turning it back on clears it.
  await soundSwitch.click();
  await expect(soundSwitch).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => appPage.evaluate(() => window.api.globalSettings.get('disableReadyAudio'))).toBe('0');
});

/** App › General with the rows a Mac has, on either platform. */
async function openGeneral(page: Page): Promise<void> {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await page.reload();
  await page.waitForFunction(() => (window as any).__appStore);
  await page.evaluate(() => (window as any).__appStore.getState().select({ kind: 'app-settings' }));
  await expect(page.getByRole('switch', { name: /^Start at login/ })).toBeVisible({ timeout: 10_000 });
}

test('settings: every General switch keeps its change across a restart of the app and its server', async ({
  electronApp,
  appPage,
  userDataDir,
}) => {
  test.setTimeout(QUITTING_MS);
  const shown = (page: Page) =>
    page.getByRole('switch').evaluateAll((all) => all.map((each) => each.getAttribute('aria-checked')));
  const agents = path.join(userDataDir, 'home', 'Library', 'LaunchAgents');
  const loginItems = () => (fs.existsSync(agents) ? fs.readdirSync(agents) : []);

  await openGeneral(appPage);
  const before = await shown(appPage);
  expect(before).toHaveLength(5);
  const flipped = before.map((checked) => (checked === 'true' ? 'false' : 'true'));
  for (const each of await appPage.getByRole('switch').all()) await each.click();
  // Opened again, it shows what was stored.
  await openGeneral(appPage);
  await expect.poll(() => shown(appPage)).toEqual(flipped);
  if (process.platform === 'darwin') {
    expect(loginItems()).toHaveLength(1);
    expect(fs.readFileSync(path.join(agents, loginItems()[0]), 'utf8')).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
  }

  await electronApp.close();
  await endOuid(userDataDir);
  const relaunched = await launchApp(userDataDir);
  try {
    const page = await firstPage(relaunched);
    await openGeneral(page);
    await expect.poll(() => shown(page)).toEqual(flipped);
    await page.getByRole('switch', { name: /^Start at login/ }).click();
    if (process.platform === 'darwin') await expect.poll(loginItems).toEqual([]);
  } finally {
    await relaunched.close().catch(() => undefined);
  }
});
