/**
 * Launching into a profile with something in it: projects with tasks,
 * terminals, chats whose agents take seconds to start again, and a machine
 * whose every message takes a while each way, with terminals of its own. The
 * app is relaunched onto ouid still running, then onto ouid cold, as after a
 * reboot or an update, which resumes the chats and dials the machine, not
 * answering yet, while the window comes up.
 */
import { test, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { QUITTING_MS, cliFor, createTestRepo, endOuid, expect, launchApp, standinMachine } from './fixtures';

/** How long the page may take to show the app, from when it has loaded and ouid has answered. */
const SHOWN_WITHIN_MS = 1000;
const AGENT_START_MS = 3000;
const SSH_LATENCY_MS = 150;

function slowAgentCassettes(dir: string): string {
  const turn = JSON.parse(fs.readFileSync(path.join(__dirname, 'cassettes', 'chat-turn.json'), 'utf8'));
  // Its handshake alone, answered as slowly as Claude Code behind a shell wrapper starts.
  const handshake = turn.entries.slice(0, 5).map((entry: { dir: string; t: number }, i: number) => ({
    ...entry,
    t: entry.dir === 'in' ? entry.t : Math.round((AGENT_START_MS * (i - 1)) / 3),
  }));
  for (let i = 0; i < 20; i++) {
    const name = i === 0 ? 'launch.json' : `launch.${i + 1}.json`;
    fs.writeFileSync(path.join(dir, name), JSON.stringify({ ...turn, entries: handshake }));
  }
  return path.join(dir, 'launch');
}

type LaunchTimes = { restoringAt: number; restoredAt: number };

const launchState = (page: Page) =>
  page.evaluate(() => {
    const store = (window as unknown as { __launchStore?: { getState(): { phase: string; times: LaunchTimes } } })
      .__launchStore;
    const state = store?.getState();
    return { phase: state?.phase ?? 'loading', times: state?.times };
  });

async function shown(page: Page): Promise<LaunchTimes> {
  await expect.poll(() => launchState(page).then((s) => s.phase), { timeout: 30_000 }).toBe('ready');
  const { times } = await launchState(page);
  return times!;
}

/** The cards in the window for terminals and chats in projects whose path starts so. */
const cardsUnder = (page: Page, prefix: string) =>
  page.evaluate(
    (start) =>
      Object.values(
        (
          window as unknown as {
            __terminalStore: { getState(): { displayStates: Record<string, { projectPath: string }> } };
          }
        ).__terminalStore.getState().displayStates,
      ).filter((card) => card.projectPath.startsWith(start)).length,
    prefix,
  );

const chatStatus = (page: Page, id: string) =>
  page.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.info.status, id);

test('launch: the app is shown as soon as ouid answers, its terminals, chats and machine filling in after', async () => {
  test.setTimeout(QUITTING_MS);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-launch-')));
  const userData = path.join(root, 'user-data');
  const machine = standinMachine(root);
  const there = machine.project;
  const cassettes = path.join(root, 'cassettes');
  fs.mkdirSync(cassettes);
  const env = {
    ...machine.env,
    OUIJIT_E2E_CHAT: slowAgentCassettes(cassettes),
  };
  const repos = ['api', 'web', 'docs', 'infra'].map((name) => createTestRepo(name));

  let app = await launchApp(userData, env);
  try {
    let page = await app.firstWindow();
    await shown(page);
    const cli = cliFor(userData);
    const chats: string[] = [];
    for (const [i, { repoPath }] of repos.entries()) {
      expect(await page.evaluate((p) => window.api.addProject(p), repoPath)).toMatchObject({ success: true });
      await cli('task create "Plan the next step"', { project: repoPath });
      if (i === 0) await cli('task create-and-start "Fix the build" --skip-hook', { project: repoPath });
      if (i < 3) {
        const { task } = await cli<{ task: { taskNumber: number } }>(
          'task create-and-start "Ask the agent" --skip-hook',
          { project: repoPath },
        );
        const opened = await cli<{ sessionId: string }>(`chat open --task ${task.taskNumber} --sandbox host`, {
          project: repoPath,
        });
        chats.push(opened.sessionId);
      }
    }
    for (const id of chats) await expect.poll(() => chatStatus(page, id), { timeout: 30_000 }).toBe('idle');

    await machine.add(page);
    expect(await page.evaluate((p) => window.api.addProject(p), there)).toMatchObject({ success: true });
    await page.evaluate(() => window.api.refreshProjects());
    for (let i = 0; i < 3; i++) {
      expect(
        await page.evaluate((p) => window.api.pty.spawn({ cwd: p, projectPath: p, cols: 80, rows: 24 }), there),
      ).toMatchObject({ success: true });
    }

    machine.latency(SSH_LATENCY_MS);

    // Quit, with ouid and the machine left running.
    await app.close();
    app = await launchApp(userData, env);
    page = await app.firstWindow();
    let times = await shown(page);
    expect(times.restoredAt - times.restoringAt).toBeLessThan(SHOWN_WITHIN_MS);
    machine.latency(0);
    await expect.poll(() => cardsUnder(page, there), { timeout: 30_000 }).toBe(3);

    // Quit, and stop ouid too: the next launch finds it cold, resuming the chats it ran, and the machine not answering.
    await app.close();
    await endOuid(userData);
    machine.unreachable(true);
    app = await launchApp(userData, env);
    page = await app.firstWindow();
    times = await shown(page);
    expect(times.restoredAt - times.restoringAt).toBeLessThan(SHOWN_WITHIN_MS);
    expect(await machine.status(page)).not.toBe('connected');
    for (const { repoPath } of repos) await expect(page.getByText(path.basename(repoPath)).first()).toBeVisible();
    await expect(page.getByText('service').first()).toBeVisible();
    machine.unreachable(false);
    for (const id of chats) await expect.poll(() => chatStatus(page, id), { timeout: 30_000 }).toBe('idle');
    await expect.poll(() => machine.status(page), { timeout: 90_000 }).toBe('connected');
    await expect.poll(() => cardsUnder(page, there), { timeout: 30_000 }).toBe(3);
  } finally {
    await app.close().catch(() => undefined);
    await endOuid(userData);
    // The machine's ouid and its terminals' holders outlive the app's, as they would on a real machine.
    await machine.end();
    for (const repo of repos) repo.cleanup();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
