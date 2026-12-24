import { test, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createTestRepo, endOuid, endStandin, expect, launchApp, skipOuidWait, standinSsh } from './fixtures';

const shownOrder = (page: Page, paths: string[]) =>
  page.evaluate(
    (known) =>
      [...document.querySelectorAll<HTMLElement>('[data-group]')]
        .map((el) => el.dataset.group!)
        .filter((group) => known.includes(group)),
    paths,
  );

async function drag(page: Page, from: string, to: string): Promise<void> {
  const source = (await page.locator(`[data-group="${from}"]`).boundingBox())!;
  const target = (await page.locator(`[data-group="${to}"]`).boundingBox())!;
  await page.mouse.move(source.x + 40, source.y + source.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(source.x + 40, source.y + ((target.y + 2 - source.y) * i) / 10);
  }
  await page.mouse.up();
}

test('project order: a drag in the sidebar holds across a server restart and a relaunch, with a machine project listed', async () => {
  test.setTimeout(240_000);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-order-')));
  const userData = path.join(root, 'user-data');
  const remoteHome = path.join(root, 'remote-home');
  fs.mkdirSync(remoteHome);
  const env = {
    OUIJIT_SSH: standinSsh(root),
    FAKE_REMOTE_HOME: remoteHome,
    FAKE_SSH_SLOW: path.join(root, 'slow'),
    FAKE_SSH_LATENCY_MS: '0',
    FAKE_NODE: process.execPath,
  };
  // Added out of alphabetical order, so a list sorted by name instead shows.
  const repos = ['charlie', 'alpha', 'bravo'].map((name) => createTestRepo(name));
  const [charlie, alpha, bravo] = repos.map((repo) => repo.repoPath);
  const there = `ssh://standin${path.join(remoteHome, 'service')}`;
  const all = [charlie, alpha, bravo, there];

  let app = await launchApp(userData, env);
  try {
    let page = await app.firstWindow();
    await page.evaluate(() => window.api.machines.add('standin'));
    const standin = () =>
      page.evaluate(async () => (await window.api.machines.list()).find((m) => m.host === 'standin'));
    await expect.poll(async () => (await standin())?.adding?.consent !== undefined, { timeout: 30_000 }).toBe(true);
    await page.evaluate(() => window.api.machines.install('standin'));
    await expect.poll(async () => (await standin())?.status, { timeout: 90_000 }).toBe('connected');
    fs.mkdirSync(path.join(remoteHome, 'service'));
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', {
      cwd: path.join(remoteHome, 'service'),
    });
    for (const project of all) {
      expect(await page.evaluate((p) => window.api.addProject(p), project)).toMatchObject({ success: true });
    }
    await page.evaluate(async () =>
      (window as unknown as { __appStore: { getState(): { setProjects(p: unknown): void } } }).__appStore
        .getState()
        .setProjects(await window.api.refreshProjects()),
    );
    await expect.poll(() => shownOrder(page, all)).toEqual([charlie, alpha, bravo, there]);

    await drag(page, bravo, charlie);
    const dragged = [bravo, charlie, alpha, there];
    await expect.poll(() => shownOrder(page, all)).toEqual(dragged);

    // The server goes and comes back under the open window, which loads the projects again.
    await endOuid(userData);
    await skipOuidWait(app);
    await expect.poll(async () => (await standin())?.status, { timeout: 90_000 }).toBe('connected');
    await expect.poll(() => shownOrder(page, all), { timeout: 30_000 }).toEqual(dragged);

    await app.close();
    app = await launchApp(userData, env);
    page = await app.firstWindow();
    await expect.poll(() => shownOrder(page, all), { timeout: 30_000 }).toEqual(dragged);

    const db = new Database(path.join(userData, 'ouijit.db'), { readonly: true });
    const orders = (db.prepare('SELECT sort_order FROM projects').all() as { sort_order: number }[]).map(
      (row) => row.sort_order,
    );
    db.close();
    expect(new Set(orders).size).toBe(orders.length);
  } finally {
    await app.close().catch(() => undefined);
    await endOuid(userData);
    // The machine's ouid and its terminals' holders outlive the app's, as they would on a real machine.
    await endStandin(remoteHome);
    for (const repo of repos) repo.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
