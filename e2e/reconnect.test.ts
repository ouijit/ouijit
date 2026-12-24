/**
 * The window after ouid goes away and comes back, with chats running, a
 * terminal open and a task followed: killed, replaced as an update replaces
 * it, and dropped while the app is still launching. Each time the window has
 * to show what ouid has, without an error on the way.
 */
import { test, type ElectronApplication, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  QUITTING_MS,
  cliFor,
  createTestRepo,
  endOuid,
  expect,
  isRunning,
  launchApp,
  ouidPid,
  skipOuidWait,
  removeWrittenTo,
} from './fixtures';
import { setUserDataPath, getOuidSocketPath } from '../src/paths';
import { connectSocket } from '../src/ouid/wire';

const execFileAsync = promisify(execFile);

/** Every agent start answers its handshake and nothing more, however many times ouid starts them again. */
function idleAgentCassettes(dir: string): string {
  const turn = JSON.parse(fs.readFileSync(path.join(__dirname, 'cassettes', 'chat-turn.json'), 'utf8'));
  const handshake = { ...turn, entries: turn.entries.slice(0, 5) };
  for (let i = 0; i < 60; i++) {
    fs.writeFileSync(path.join(dir, i === 0 ? 'idle.json' : `idle.${i + 1}.json`), JSON.stringify(handshake));
  }
  return path.join(dir, 'idle');
}

type Store<T> = { getState(): T; subscribe(listener: (state: T, prev: T) => void): () => void };
type E2EWindow = Window & {
  __appStore: Store<{ select(selection: { kind: 'chat' }): void }>;
  __launchStore: Store<{ phase: string }>;
  __homeChatStore: Store<{ chats: { id: string }[]; following: Record<string, unknown[]> }>;
  __terminalStore: Store<{ displayStates: Record<string, unknown> }>;
  __projectStore: Store<{ toasts: { id: string; type: string; message: string }[] }>;
  __errorToasts?: string[];
};

/** Error toasts from here on, kept after they fade. */
async function watchErrorToasts(page: Page): Promise<void> {
  await page.waitForFunction(() => !!(window as unknown as E2EWindow).__projectStore);
  await page.evaluate(() => {
    const w = window as unknown as E2EWindow;
    if (w.__errorToasts) return;
    const errors: string[] = [];
    w.__errorToasts = errors;
    w.__projectStore.subscribe((state, prev) => {
      const before = new Set(prev.toasts.map((t) => t.id));
      for (const toast of state.toasts) if (toast.type === 'error' && !before.has(toast.id)) errors.push(toast.message);
    });
  });
}

const errorToasts = (page: Page) => page.evaluate(() => (window as unknown as E2EWindow).__errorToasts ?? []);

/** What ouid has, and what the window shows of it. */
const sides = (page: Page) =>
  page.evaluate(async () => {
    const w = window as unknown as E2EWindow;
    const [home, ptys, live] = await Promise.all([
      window.api.homeChat.list(),
      window.api.pty.getActiveSessions(),
      window.api.chat.listLive(),
    ]);
    const shownChats = w.__homeChatStore.getState();
    const cards = Object.keys(w.__terminalStore.getState().displayStates);
    return {
      server: {
        chats: home.chats.map((c) => c.id).sort(),
        following: home.following,
        sessions: [
          ...ptys.filter((s) => !s.isRunner).map((s) => s.ptyId),
          ...live.filter((c) => c.role !== 'home').map((c) => c.id),
        ].sort(),
      },
      window: {
        chats: shownChats.chats.map((c) => c.id).sort(),
        following: shownChats.following,
        sessions: cards.sort(),
      },
    };
  });

async function expectInSync(page: Page, followed: string): Promise<void> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  await expect
    .poll(
      async () => {
        const { server, window } = await sides(page);
        return {
          chats: same(window.chats, server.chats) || { server: server.chats, window: window.chats },
          following: same(window.following, server.following) || { server: server.following, window: window.following },
          missing: server.sessions.filter((id) => !window.sessions.includes(id)),
          serverSessions: server.sessions.length >= 3 || server.sessions,
        };
      },
      { timeout: 30_000 },
    )
    .toEqual({ chats: true, following: true, missing: [], serverSessions: true });
  await page.evaluate(() => (window as unknown as E2EWindow).__appStore.getState().select({ kind: 'chat' }));
  await expect(page.getByLabel('Following')).toContainText(followed, { timeout: 30_000 });
  expect(await errorToasts(page)).toEqual([]);
}

/** The ouid that took over from `was`. A socket a killed ouid left may accept and never answer, so each ask is cut short. */
async function nextOuid(app: ElectronApplication, userData: string, was: number): Promise<number> {
  await expect.poll(() => isRunning(was), { timeout: 30_000 }).toBe(false);
  await skipOuidWait(app);
  const asked = () =>
    Promise.race([ouidPid(userData), new Promise<number>((resolve) => setTimeout(() => resolve(was), 3000))]).catch(
      () => was,
    );
  let pid = was;
  await expect.poll(async () => (pid = await asked()), { timeout: 60_000 }).not.toBe(was);
  return pid;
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
    { env: { ...process.env, OUIJIT_API_URL: url, OUIJIT_API_TOKEN: token, OUIJIT_SESSION_ID: id } },
  );
  return JSON.parse(stdout);
}

async function stopForUpdate(userData: string): Promise<void> {
  setUserDataPath(fs.realpathSync(userData));
  const connection = await connectSocket(getOuidSocketPath(), { timeoutMs: 2000 });
  await connection.invoke('ouid:stop-for-update', []).catch(() => undefined);
  connection.close();
}

/**
 * Closes the window and opens it again as the Dock does, its page's request
 * left unanswered as Chromium's network service is killed. Killing it alone
 * strands a load only some of the time.
 */
async function reopenCutOff(app: ElectronApplication): Promise<Page> {
  const opened = app.waitForEvent('window');
  await app.evaluate(({ app: electron, BrowserWindow, session }) => {
    // On Linux the app quits with its last window.
    electron.removeAllListeners('window-all-closed').on('window-all-closed', () => {});
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    const { webRequest } = session.defaultSession;
    webRequest.onBeforeRequest({ urls: ['file://*/*'] }, () => {
      webRequest.onBeforeRequest(null);
      const network = electron.getAppMetrics().find((process) => process.serviceName?.includes('NetworkService'));
      process.kill(network!.pid, 'SIGKILL');
    });
    electron.emit('activate');
  });
  return opened;
}

const chatStatus = (page: Page, id: string) =>
  page.evaluate(async (cid) => (await window.api.chat.snapshot(cid))?.info.status, id);

test('reconnect: after ouid is killed, replaced for an update, dropped mid-launch, or its window cut off as it loads, the window shows what ouid has', async () => {
  test.setTimeout(QUITTING_MS);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-reconnect-')));
  const userData = path.join(root, 'user-data');
  const cassettes = path.join(root, 'cassettes');
  fs.mkdirSync(cassettes);
  const env = { OUIJIT_E2E_CHAT: idleAgentCassettes(cassettes) };
  const repo = createTestRepo('reconnect');

  let app = await launchApp(userData, env);
  try {
    let page = await app.firstWindow();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as E2EWindow).__launchStore?.getState().phase), {
        timeout: 30_000,
      })
      .toBe('ready');
    await watchErrorToasts(page);
    const cli = cliFor(userData);
    expect(await page.evaluate((p) => window.api.addProject(p), repo.repoPath)).toMatchObject({ success: true });
    await page.evaluate(async () => {
      await window.api.globalSettings.set('homeChat:sandbox', 'none');
      (window as unknown as { __appStore: { getState(): { setProjects(p: unknown): void } } }).__appStore
        .getState()
        .setProjects(await window.api.refreshProjects());
    });

    // Chat on, from Settings.
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' });
    await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('switch', { name: /^Chat/ }).click();
    await page.getByRole('button', { name: 'Close settings' }).click();
    const home = await page.evaluate(async () => (await window.api.homeChat.list()).currentId);
    await expect.poll(() => chatStatus(page, home), { timeout: 30_000 }).toBe('idle');

    // Two task chats and a terminal beside Chat, and Chat following one of the tasks.
    const tasks: number[] = [];
    for (const name of ['Fix the build', 'Write the docs']) {
      const { task } = await cli<{ task: { taskNumber: number } }>(`task create-and-start "${name}" --skip-hook`, {
        project: repo.repoPath,
      });
      const { sessionId } = await cli<{ sessionId: string }>(`chat open --task ${task.taskNumber} --sandbox host`, {
        project: repo.repoPath,
      });
      await expect.poll(() => chatStatus(page, sessionId), { timeout: 30_000 }).toBe('idle');
      tasks.push(task.taskNumber);
    }
    await cli('terminal open --sandbox host', { project: repo.repoPath });
    await asChat(app, home, repo.repoPath, ['chat', 'follow', String(tasks[0])]);
    await expectInSync(page, 'Fix the build');

    // Killed: the app starts another.
    let pid = await ouidPid(userData);
    process.kill(pid, 'SIGKILL');
    pid = await nextOuid(app, userData, pid);
    await expectInSync(page, 'Fix the build');

    // Replaced as an update replaces it: told to stop once its chats are done, and started again.
    await stopForUpdate(userData);
    pid = await nextOuid(app, userData, pid);
    await expectInSync(page, 'Fix the build');

    // Its window opened again, and the load cut off.
    page = await reopenCutOff(app);
    await watchErrorToasts(page);
    await expectInSync(page, 'Fix the build');

    // Dropped while the relaunched app is still putting the window back.
    await app.close();
    app = await launchApp(userData, env);
    page = await app.firstWindow();
    await watchErrorToasts(page);
    await page.waitForFunction(
      () => (window as unknown as E2EWindow).__launchStore?.getState().phase !== 'connecting',
      undefined,
      { polling: 'raf', timeout: 30_000 },
    );
    process.kill(pid, 'SIGKILL');
    await nextOuid(app, userData, pid);
    await expectInSync(page, 'Fix the build');
  } finally {
    await app.close().catch(() => undefined);
    await endOuid(userData);
    const log = path.join(userData, 'ouid', 'ouid.log');
    if (fs.existsSync(log)) await test.info().attach('ouid.log', { path: log });
    repo.cleanup();
    await removeWrittenTo(root);
  }
});
