/**
 * Chat in a real window, against recorded conversations: what only layout and
 * real frames show. Each test's agent replays `e2e/cassettes/<name>*.json` at
 * the pace it was recorded. Re-record with Claude Code signed in:
 *
 *   RECORD_E2E_CHAT=1 npx playwright test --config e2e/playwright.config.ts e2e/chat.test.ts
 *
 * A replayed agent's own commands don't run, so where the app has to see Chat
 * do something, the test calls the API as Chat.
 */
import { test as base, type ElectronApplication, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { createTestRepo, endOuid, expect, launchApp, ouidPid } from './fixtures';
import * as fs from 'node:fs';
import * as os from 'node:os';

const execFileAsync = promisify(execFile);
const recording = process.env.RECORD_E2E_CHAT === '1';
const TIMEOUT = recording ? 300_000 : 60_000;
/** How many times faster than life the recording and the window's clock run. */
const SPEED = 20;

type Fixtures = {
  userData: string;
  electronApp: ElectronApplication;
  appPage: Page;
  testRepo: { repoPath: string; cleanup: () => void };
  scratch: string;
};

const test = base.extend<Fixtures>({
  /** A test's repo and user data, removed only once its app and ouid are gone: until then they work in it. */
  scratch: async ({}, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-'));
    await use(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  },
  testRepo: async ({ scratch }, use) => {
    await use(createTestRepo('test-project', scratch));
  },
  userData: async ({ scratch }, use) => {
    const userData = path.join(scratch, 'user-data');
    fs.mkdirSync(userData);
    await use(userData);
    await endOuid(userData);
  },
  electronApp: async ({ userData }, use, info) => {
    const app = await launchApp(
      userData,
      cassetteEnv(info.title),
      // At 120 frames a second, a clock running this fast would step 160ms between one frame and the next.
      recording ? [] : ['--disable-frame-rate-limit'],
    );
    await use(app);
    await app.close().catch(() => {});
  },
  appPage: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    // The window itself, not an emulated viewport inside it, so layout and resize behave as they do for a person.
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 640));
    await page.waitForFunction(() => window.innerWidth === 1000 && window.innerHeight === 640);
    if (!recording) await speedUp(page, SPEED);
    await use(page);
  },
});

/** The recorded conversation a test replays, named by the part of its title before the colon. */
function cassetteEnv(title: string): Record<string, string> {
  const name = `chat-${title.split(':')[0].trim().replace(/\W+/g, '-').toLowerCase()}`;
  return {
    OUIJIT_E2E_CHAT: path.join(__dirname, 'cassettes', name),
    ...(recording ? { OUIJIT_E2E_CHAT_RECORD: '1' } : { OUIJIT_E2E_SPEED: String(SPEED) }),
  };
}

const currentChat = (page: Page) => page.evaluate(async () => (await window.api.homeChat.list()).currentId);

async function chatIdle(page: Page, id: string, timeout = TIMEOUT): Promise<void> {
  await expect
    .poll(() => page.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.info.status, id), { timeout })
    .toBe('idle');
}

/**
 * Off by default; turned on from Settings, on the host so nothing needs nono,
 * and running without approvals. The sidebar only shows once there is a project.
 */
async function turnChatOn(page: Page, repo: string): Promise<string> {
  await page.evaluate(async (rp) => {
    await window.api.addProject(rp);
    (window as unknown as { __appStore: { getState: () => { setProjects: (p: unknown) => void } } }).__appStore
      .getState()
      .setProjects(await window.api.refreshProjects());
  }, repo);
  await page.evaluate(() => window.api.globalSettings.set('homeChat:sandbox', 'none'));
  const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
  const pinned = sidebar.getByRole('group', { name: 'Pinned chats' });
  await expect(pinned).toHaveCount(0);
  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByRole('switch', { name: /^Chat/ }).click();
  // Settings take the window, sidebar and all, until closed.
  await page.getByRole('button', { name: 'Close settings' }).click();
  await pinned.getByRole('button', { name: 'New chat' }).click();
  const id = await currentChat(page);
  await chatIdle(page, id);
  // Settings reach the main process: Chat came up where it was told to run.
  expect(await page.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.info.sandbox, id)).toBeNull();
  await page.evaluate((cid) => window.api.chat.setMode(cid, 'bypassPermissions'), id);
  return id;
}

/**
 * Runs the page's clock `speed` times faster, the time each frame is given and
 * its timers included. Frames stay real ones, laid out and observed in turn.
 */
function speedUp(page: Page, speed: number): Promise<void> {
  return page.evaluate((speed) => {
    const now = performance.now.bind(performance);
    const start = now();
    const scaled = (at: number) => start + (at - start) * speed;
    performance.now = () => scaled(now());
    const { requestAnimationFrame: frame, setTimeout: timeout, setInterval: interval } = window;
    window.requestAnimationFrame = (callback) => frame.call(window, (at) => callback(scaled(at)));
    window.setTimeout = ((handler: TimerHandler, ms = 0, ...args: unknown[]) =>
      timeout(handler, ms / speed, ...args)) as typeof setTimeout;
    window.setInterval = ((handler: TimerHandler, ms = 0, ...args: unknown[]) =>
      interval(handler, ms / speed, ...args)) as typeof setInterval;
  }, speed);
}

async function send(page: Page, text: string): Promise<void> {
  const composer = page.getByPlaceholder('Send a message');
  await composer.fill(text);
  await composer.press('Enter');
}

interface Frame {
  said: number[];
  working: boolean;
  overflow: boolean;
}

/**
 * Every frame until the turn is over and all of it is on screen, and how far
 * from the bottom the page was each time its content changed size. That is
 * read in a resize observer made after the view's own, so it runs after the
 * view has followed the bottom and sees what is painted; read in an
 * animation frame, it would catch the page between the text growing and the
 * view following it, a state never drawn.
 */
function sampleFrames(page: Page, id: string) {
  return page.evaluate(
    (cid) =>
      new Promise<{ frames: Frame[]; gaps: number[] }>((resolve) => {
        const frames: Frame[] = [];
        const gaps: number[] = [];
        const turns = document.querySelector('.chat-turns') as HTMLElement;
        const scroller = turns.closest('.overflow-y-auto') as HTMLElement;
        const observer = new ResizeObserver(() => {
          if (scroller.scrollHeight > scroller.clientHeight) {
            gaps.push(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight);
          }
        });
        observer.observe(turns.parentElement!);
        let over = false;
        const tick = () => {
          frames.push({
            said: [...document.querySelectorAll('.chat-turns .chat-said-in')].map((e) => e.textContent?.length ?? 0),
            working: turns.querySelector('[aria-label="Working"]') !== null,
            overflow: scroller.scrollHeight > scroller.clientHeight,
          });
          if (!over) return void requestAnimationFrame(tick);
          observer.disconnect();
          resolve({ frames, gaps });
        };
        requestAnimationFrame(tick);

        let settledAt: number | null = null;
        const watch = async () => {
          const snapshot = await window.api.chat.snapshot(cid);
          const full = snapshot?.nodes
            .filter((n) => n.kind === 'assistant_message')
            .reduce((sum, n) => sum + ('text' in n ? n.text.length : 0), 0);
          const shown = frames.at(-1)?.said.reduce((a, b) => a + b, 0) ?? 0;
          const settled = snapshot?.info.status === 'idle' && full && shown >= full * 0.98;
          settledAt = settled ? (settledAt ?? performance.now()) : null;
          over = settledAt !== null && performance.now() - settledAt > 350;
          if (!over) setTimeout(() => void watch(), 50);
        };
        void watch();
      }),
    id,
  );
}

async function asChat(app: ElectronApplication, id: string, repo: string, args: string[]): Promise<unknown> {
  const { url, token } = await app.evaluate(async (_electron, ptyId) => {
    const api = (globalThis as { __ouijitE2EApi?: { url: string; tokenFor: (id: string) => Promise<string> } })
      .__ouijitE2EApi!;
    return { url: api.url, token: await api.tokenFor(ptyId) };
  }, id);
  const { stdout } = await execFileAsync(
    process.execPath,
    [path.resolve(__dirname, '..', 'dist-cli', 'ouijit.js'), '--project', repo, ...args],
    {
      env: { ...process.env, OUIJIT_API_URL: url, OUIJIT_API_TOKEN: token, OUIJIT_SESSION_ID: id },
    },
  );
  return JSON.parse(stdout);
}

test('turn: one line while Chat works, then what it says in order, its work folded, and the page kept at the bottom', async ({
  appPage,
  testRepo,
}) => {
  test.setTimeout(TIMEOUT);
  const id = await turnChatOn(appPage, testRepo.repoPath);
  // The command menu floats above the composer; it never stretches it.
  const composerHeight = () =>
    appPage.getByLabel('Message').evaluate((e) => e.closest('.glass-bevel')!.getBoundingClientRect().height);
  const resting = await composerHeight();
  await appPage.getByLabel('Message').fill('/');
  await expect(appPage.getByRole('listbox', { name: 'Commands' })).toBeVisible();
  expect(await composerHeight()).toBe(resting);
  await appPage.getByLabel('Message').fill('');
  const sampled = sampleFrames(appPage, id);
  await send(
    appPage,
    'Write two paragraphs about sandboxes for coding agents as a message. Then run `ouijit project list`. Then, under a "## Review" heading, write three paragraphs about reviewing an agent\'s work.',
  );
  const { frames, gaps } = await sampled;

  // Something is on screen from the start: the line saying what it is on, before a word of the reply.
  const firstSaid = frames.findIndex((f) => f.said.length > 0);
  expect(firstSaid).toBeGreaterThan(0);
  expect(frames.slice(0, firstSaid).some((f) => f.working)).toBe(true);

  // A later part never shows while an earlier one is still arriving, and no part ever shrinks:
  // one drawn whole and then started over would.
  const finals = frames.at(-1)!.said;
  expect(finals.length).toBeGreaterThanOrEqual(2);
  for (const [n, frame] of frames.entries()) {
    for (let i = 0; i < frame.said.length - 1; i++) expect(frame.said[i]).toBe(finals[i]);
    const before = frames[n - 1]?.said ?? [];
    frame.said.forEach((length, i) => expect(length).toBeGreaterThanOrEqual(before[i] ?? 0));
  }

  // It arrives over time and evenly, not in one frame or a chunk at a time.
  const totals = frames.map((f) => f.said.reduce((a, b) => a + b, 0));
  const growth = totals.map((n, i) => n - (totals[i - 1] ?? 0)).filter((grew) => grew > 0);
  expect(growth.length).toBeGreaterThan(20);
  expect(Math.max(...growth)).toBeLessThan(100);

  // Once it outgrows the window, the page stays at the bottom every time it grows.
  expect(frames.some((f) => f.overflow)).toBe(true);
  expect(gaps.length).toBeGreaterThan(10);
  expect(gaps.filter((gap) => gap >= 2)).toEqual([]);

  // The command is a closed line; a heading reads as bold text at body size, not a change of size.
  await expect(appPage.getByRole('button', { name: /Ran \d+ commands?/ })).toHaveAttribute('aria-expanded', 'false');
  const sizes = await appPage.evaluate(() => {
    const heading = document.querySelector('.chat-turns h2');
    const paragraph = document.querySelector('.chat-turns .chat-said-in p');
    return heading && paragraph ? [getComputedStyle(heading).fontSize, getComputedStyle(paragraph).fontSize] : null;
  });
  expect(sizes).not.toBeNull();
  expect(sizes![0]).toBe(sizes![1]);
  await expect(appPage.locator('[aria-label="Working"]')).toHaveCount(0);
});

test('turn: quitting the app mid-turn leaves ouid and the turn running, and the relaunched app finds both', async ({
  electronApp,
  appPage,
  testRepo,
  userData,
}, info) => {
  test.setTimeout(TIMEOUT * 2);
  const id = await turnChatOn(appPage, testRepo.repoPath);
  const ouid = await ouidPid(userData);
  await send(
    appPage,
    'Write two paragraphs about sandboxes for coding agents as a message. Then run `ouijit project list`. Then, under a "## Review" heading, write three paragraphs about reviewing an agent\'s work.',
  );
  await expect
    .poll(() => appPage.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.info.status, id))
    .not.toBe('idle');
  await electronApp.close();

  const relaunched = await launchApp(userData, cassetteEnv(info.title));
  try {
    const page = await relaunched.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    expect(await ouidPid(userData)).toBe(ouid);
    await chatIdle(page, id);
    const nodes = await page.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.nodes ?? [], id);
    const said = nodes
      .filter((n) => n.kind === 'assistant_message')
      .map((n) => ('text' in n ? n.text : ''))
      .join('\n');
    expect(said).toContain('Review');
    expect(JSON.stringify(nodes)).not.toMatch(/interrupted/i);
    expect(await ouidPid(userData)).toBe(ouid);
  } finally {
    await relaunched.close().catch(() => {});
  }
});

test('decision: an ask made while Chat is still writing shows as a card, and Chat hears how you decided', async ({
  appPage,
  electronApp,
  testRepo,
}) => {
  test.setTimeout(TIMEOUT);
  const id = await turnChatOn(appPage, testRepo.repoPath);
  await send(
    appPage,
    'Write three paragraphs on why some commands should only run with the user watching, as one message. Do not run any commands. Then end your turn.',
  );

  // While its words are still arriving, Chat asks to run a command on your computer.
  await expect
    .poll(() => appPage.locator('.chat-turns .chat-said-in').count(), { timeout: TIMEOUT })
    .toBeGreaterThan(0);
  expect(await asChat(electronApp, id, testRepo.repoPath, ['ask', 'run', '--', 'echo', 'hi'])).toMatchObject({
    status: 'pending',
  });
  const card = appPage.locator('[data-chat-decision]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('echo hi');

  // Declined, Chat is told, in a line that says what you did.
  await card.getByRole('button', { name: 'Decline' }).click();
  await expect(card).toHaveCount(0);
  await expect(appPage.getByRole('button', { name: 'Declined echo hi' })).toBeVisible({ timeout: TIMEOUT });
  await chatIdle(appPage, id);
});

test('switching: going to another conversation and back shows the first one whole, without streaming it again, and what it had open beside it', async ({
  appPage,
  electronApp,
  testRepo,
}) => {
  test.setTimeout(TIMEOUT);
  const first = await turnChatOn(appPage, testRepo.repoPath);
  const sampled = sampleFrames(appPage, first);
  await send(appPage, 'Reply with three sentences about git worktrees.');
  const { frames } = await sampled;
  const shown = frames.at(-1)!.said.reduce((a, b) => a + b, 0);
  expect(shown).toBeGreaterThan(100);

  // What the conversation opens with the CLI sits beside it in a card of its
  // own, under a tab naming it; hidden, the title bar keeps its icon, a way back to it.
  const folder = await appPage.evaluate(async (cid) => (await window.api.chat.snapshot(cid))!.info.cwd, first);
  fs.writeFileSync(path.join(folder, 'calendar.md'), '# Content calendar\n\nWeek one: the sandbox post.\n');
  expect(
    await asChat(electronApp, first, testRepo.repoPath, [
      'panel',
      'open',
      'markdown',
      path.join(folder, 'calendar.md'),
    ]),
  ).toMatchObject({
    panels: [{ kind: 'markdown', label: 'calendar.md', active: true }],
  });
  const tab = appPage.getByRole('tab', { name: 'calendar.md' });
  await expect(tab).toBeVisible();
  await expect(appPage.getByRole('heading', { name: 'Content calendar' })).toBeVisible();
  await expect(appPage.getByPlaceholder('Send a message')).toBeVisible();
  await appPage.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(tab).toHaveCount(0);
  await appPage.getByRole('button', { name: 'calendar.md' }).click();
  await expect(tab).toBeVisible();

  // A new tab becomes what is typed into it: here a file in the conversation's folder.
  fs.writeFileSync(path.join(folder, 'notes.md'), '# Notes\n');
  await appPage.getByRole('button', { name: 'New tab', exact: true }).click();
  const newTab = appPage.getByLabel('Open a shell or a file, or enter a URL');
  await expect(newTab).toBeFocused();
  await newTab.fill('notes');
  await expect(appPage.getByRole('option', { name: /notes\.md/ })).toBeVisible();
  await newTab.press('Enter');
  await expect(appPage.getByRole('tab', { name: 'notes.md' })).toBeVisible();
  await expect(appPage.getByRole('heading', { name: 'Notes' })).toBeVisible();
  await expect(newTab).toHaveCount(0);
  await expect(tab).toBeVisible();

  const sidebar = appPage.getByRole('complementary', { name: 'Sidebar' });
  await sidebar.getByRole('button', { name: 'New chat' }).click({ force: true });
  await expect.poll(() => currentChat(appPage)).not.toBe(first);
  await chatIdle(appPage, await currentChat(appPage));
  // A new conversation has nothing open beside it.
  await expect(appPage.getByRole('tab', { name: 'calendar.md' })).toHaveCount(0);

  // Watched from before the click: at this speed a reveal could be over by the time it is answered.
  const watched = appPage.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const out: number[] = [];
        const tick = () => {
          const said = [...document.querySelectorAll('.chat-turns .chat-said-in')];
          if (said.length > 0) out.push(said.reduce((n, e) => n + (e.textContent?.length ?? 0), 0));
          if (out.length < 60) requestAnimationFrame(tick);
          else resolve(out);
        };
        requestAnimationFrame(tick);
      }),
  );
  await sidebar.getByRole('button', { name: /^Reply with three sentences/ }).click();
  await expect.poll(() => currentChat(appPage)).toBe(first);
  const lengths = await watched;
  expect(lengths.filter((n) => n !== shown)).toEqual([]);

  // Its panel came back with it, and comes back with the window too.
  await expect(appPage.getByRole('tab', { name: 'calendar.md' })).toBeVisible();
  await appPage.reload();
  await appPage
    .getByRole('complementary', { name: 'Sidebar' })
    .getByRole('button', { name: /^Reply with three sentences/ })
    .click();
  await expect(appPage.getByRole('tab', { name: 'calendar.md' })).toBeVisible();
});
