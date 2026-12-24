import {
  test as base,
  expect as baseExpect,
  _electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, execSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { connectSocket } from '../src/ouid/wire';
import { getOuidSocketPath, setUserDataPath } from '../src/paths';
import { MAIN, launchableElectron } from './launchable.cjs';
import { TEMPLATE_REPO } from './templateRepo';

const execFileAsync = promisify(execFile);

/** `expect`, polling sooner: Playwright waits 100, 250, 500, then 1000ms between tries. */
export const expect = new Proxy(baseExpect, {
  get: (target, name) =>
    name === 'poll'
      ? (actual: () => unknown, options?: { timeout?: number; intervals?: number[] }) =>
          target.poll(actual, { intervals: [10, 10, 20, 20, 40], ...options })
      : Reflect.get(target, name),
});

const runDir = process.env.OUIJIT_E2E_RUN_DIR ?? os.tmpdir();

/** A git repo of the test's own, copied from one made once for the run. */
export function createTestRepo(name = 'test-project', parent = runDir): { repoPath: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(parent, 'ouijit-e2e-'));
  const repoPath = path.join(tmpDir, name);
  fs.cpSync(path.join(runDir, TEMPLATE_REPO), repoPath, { recursive: true });
  return {
    repoPath,
    cleanup: () => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

/** A button on a project's row, which shows once the row is hovered. */
export async function projectRowButton(appPage: Page, repoPath: string, name: string | RegExp): Promise<Locator> {
  const project = appPage.locator(`[data-project-path="${repoPath}"]`);
  await project.hover();
  return project.getByRole('button', { name });
}

/** Opens a registered project's board from its row in the sidebar. */
export async function openBoard(appPage: Page, repoPath: string): Promise<void> {
  await (await projectRowButton(appPage, repoPath, 'Board')).click();
  await expect(appPage.locator('.kanban-board')).toBeVisible({ timeout: 10_000 });
}

/** Waits for the shell in front to draw its prompt, which overwrites whatever was typed before it. */
export async function shellReady(appPage: Page): Promise<void> {
  const rows = appPage.locator('.project-card--active .xterm-rows').first();
  await expect.poll(async () => (await rows.textContent())?.trim(), { timeout: 10_000 }).toMatch(/[$%#>]$/);
}

/** Registers a project and opens its board. */
export async function enterProject(appPage: Page, repoPath: string): Promise<void> {
  await appPage.evaluate(async (rp: string) => {
    await window.api.addProject(rp);
    const projects = await window.api.refreshProjects();
    (window as any).__appStore.getState().setProjects(projects);
  }, repoPath);
  await openBoard(appPage, repoPath);
}

interface ApiCredentials {
  url: string;
  token: string;
}

function apiCredentialsPath(userDataDir: string): string {
  return path.join(userDataDir, 'e2e-api.json');
}

async function apiCredentials(userDataDir: string): Promise<ApiCredentials> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(apiCredentialsPath(userDataDir))) {
      return JSON.parse(fs.readFileSync(apiCredentialsPath(userDataDir), 'utf8'));
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('The app never exposed its API credentials');
}

/**
 * Runs the built `ouijit` CLI against the app under test and returns its JSON.
 * `args` goes through a shell, so quote it the way you would at a prompt.
 */
export type Cli = <T = unknown>(args: string, options?: { project?: string }) => Promise<T>;

// Extend Playwright test with Ouijit-specific fixtures
type OuijitFixtures = {
  electronApp: ElectronApplication;
  cli: Cli;
  appPage: Page;
  testRepo: { repoPath: string; cleanup: () => void };
  userDataDir: string;
  scratch: string;
};

/**
 * End what runs from a stand-in machine's home, its ouid and holders, and wait
 * for them to go: an ouid that is stopping still writes its state there.
 */
async function endStandin(home: string): Promise<void> {
  const running = () => spawnSync('pgrep', ['-f', '--', home]).status === 0;
  for (const signal of ['-TERM', '-KILL']) {
    spawnSync('pkill', [signal, '-f', '--', home]);
    const deadline = Date.now() + 10_000;
    while (running() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    if (!running()) return;
  }
  throw new Error(`Processes from ${home} would not end`);
}

/**
 * The machine `standin`, whose ssh is a script that runs the command here under
 * a home of its own. `latency` holds back every line each way, and while
 * `unreachable` no connection opens.
 */
export function standinMachine(root: string) {
  const home = path.join(root, 'remote-home');
  fs.mkdirSync(home);
  const service = path.join(home, 'service');
  const latencyFile = path.join(root, 'latency');
  const unreachableFile = path.join(root, 'unreachable');
  // The ouid installed there runs unrecorded.
  const recording = recordingFile();
  if (recording) fs.writeFileSync(recording, JSON.stringify({ launched: 'ouid.cjs' }));
  const relay = path.join(root, 'relay.cjs');
  fs.writeFileSync(
    relay,
    `const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const delay = () => (existsSync('${latencyFile}') ? Number(readFileSync('${latencyFile}', 'utf8')) : 0);
const child = spawn(process.argv[2], process.argv.slice(3), { stdio: ['pipe', 'pipe', 'inherit'] });
const later = (write) => {
  let earlier = Promise.resolve();
  return (chunk) => {
    const held = new Promise((resolve) => setTimeout(resolve, delay()));
    earlier = earlier.then(() => held).then(() => write(chunk));
  };
};
process.stdin.on('data', later((chunk) => child.stdin.write(chunk)));
process.stdin.on('end', () => setTimeout(() => child.stdin.end(), delay()));
child.stdout.on('data', later((chunk) => process.stdout.write(chunk)));
child.on('exit', (code) => setTimeout(() => process.exit(code ?? 1), delay() + 10));
`,
  );
  const ssh = path.join(root, 'ssh');
  fs.writeFileSync(
    ssh,
    `#!/bin/sh
while [ $# -gt 1 ]; do
  case "$1" in
    -S|-o|-p|-O) shift 2 ;;
    -A|-T) shift ;;
    *) break ;;
  esac
done
shift
while [ -e '${unreachableFile}' ]; do sleep 0.05; done
unset OUIJIT_E2E_CHAT SSH_AUTH_SOCK
cd '${home}' && HOME='${home}' exec '${process.execPath}' '${relay}' /bin/sh -c "$1"
`,
    { mode: 0o755 },
  );
  return {
    env: { OUIJIT_SSH: ssh },
    /** Its one project, as the app names it. */
    project: `ssh://standin${service}`,
    latency: (ms: number) => fs.writeFileSync(latencyFile, String(ms)),
    unreachable: (held: boolean) =>
      held ? fs.writeFileSync(unreachableFile, '') : fs.rmSync(unreachableFile, { force: true }),
    status: (page: Page) =>
      page.evaluate(async () => (await window.api.machines.list()).find((m) => m.host === 'standin')?.status),
    async add(page: Page) {
      await page.evaluate(() => window.api.machines.add('standin'));
      const consent = () =>
        page.evaluate(
          async () => (await window.api.machines.list()).find((m) => m.host === 'standin')?.adding?.consent,
        );
      await expect.poll(consent, { timeout: 30_000 }).toBeDefined();
      await page.evaluate(() => window.api.machines.install('standin'));
      await expect.poll(() => this.status(page), { timeout: 90_000 }).toBe('connected');
      fs.mkdirSync(service);
      execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: service });
    },
    end: () => endStandin(home),
  };
}

/**
 * Agents that are only stand-ins, ahead of any real ones: `claude` runs the
 * stub agent, and the rest fail at once, as asking the real ones for their
 * models costs seconds. And a `trash` that keeps what a test sends there out
 * of the user's.
 */
const agentPath = `${path.join(__dirname, 'fixtures', 'bin')}${path.delimiter}${process.env.PATH}`;

/**
 * A home of the app's own under its user data. Launching writes `~/.config/Ouijit`,
 * whose launchers the installed app's terminals run.
 */
function homeEnv(userDataDir: string): Record<string, string> {
  // Recording runs the real agent, whose sign-in is in the real home.
  if (process.env.RECORD_E2E_CHAT === '1') return {};
  const home = path.join(userDataDir, 'home');
  const env = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    // The user's .zshrc may put a real `claude` back ahead of the stub.
    ZDOTDIR: path.join(home, '.zdotdir'),
  };
  for (const dir of Object.values(env)) fs.mkdirSync(dir, { recursive: true });
  // A prompt that wraps, as bash's does with a temp folder in it, is redrawn over the line above on a resize.
  fs.writeFileSync(path.join(home, '.bashrc'), "PS1='$ '\n");
  return env;
}

let display: Promise<string> | undefined;

/** A display with its own pointer: on a shared one, a window opening in another worker takes the hover from this one. */
function ownDisplay(): Promise<string> {
  const xvfb = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1280x1024x24', '-nolisten', 'tcp'], {
    stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
  });
  process.once('exit', () => xvfb.kill());
  return new Promise((resolve, reject) => {
    xvfb.once('error', reject);
    xvfb.once('exit', (code) => reject(new Error(`Xvfb exited (code ${code})`)));
    let written = '';
    xvfb.stdio[3]!.on('data', (chunk: Buffer) => {
      written += chunk;
      if (written.endsWith('\n')) resolve(`:${written.trim()}`);
    });
  });
}

export async function launchApp(
  userDataDir: string,
  env: Record<string, string> = {},
  args: string[] = [],
): Promise<ElectronApplication> {
  if (process.env.OUIJIT_E2E_XVFB === '1') display ??= ownDisplay();
  // A relaunch into the same userData would otherwise find the last run's token.
  fs.rmSync(apiCredentialsPath(userDataDir), { force: true });
  const recording = recordingFile();
  const app = await _electron.launch({
    executablePath: launchableElectron(),
    args: [
      ...(process.env.OUIJIT_E2E_HEADFUL === '1' ? [] : ['-r', path.join(__dirname, 'silent.cjs')]),
      ...(recording ? ['-r', path.join(__dirname, 'affected', 'recorder.cjs')] : []),
      MAIN,
      '--no-sandbox',
      '--use-mock-keychain',
      // Xvfb has no GPU, and looking for one takes a first launch 2s.
      ...(process.env.OUIJIT_E2E_XVFB === '1' ? ['--disable-gpu'] : []),
      ...args,
    ],
    env: {
      ...process.env,
      PATH: agentPath,
      ...homeEnv(userDataDir),
      OUIJIT_TEST_USER_DATA: userDataDir,
      OUIJIT_E2E: '1',
      OUIJIT_E2E_OWNER: String(process.pid),
      OUIJIT_OUID_NODE: recording ? path.join(__dirname, 'affected', 'node') : process.execPath,
      OUIJIT_E2E_STUB_AGENTS: '1',
      // Compressing what goes to a stand-in machine takes seconds: how macOS's tar, then GNU's, is told not to.
      TAR_WRITER_OPTIONS: 'gzip:compression-level=0',
      GZIP: '-1',
      ...(display && { DISPLAY: await display }),
      ...(recording && { OUIJIT_E2E_RECORDING: recording, OUIJIT_E2E_NODE: process.execPath }),
      ...env,
    },
  });
  eachWindow(app, (page) => void fastAnimations(page).catch(() => {}));
  if (recording) keepRecording(app);
  return app;
}

/**
 * Moves the app's clock past how long it leaves a lost ouid to come back, and
 * between one start of it and the next, before it starts another.
 */
export async function skipOuidWait(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 10_000;
  });
}

/** The first window can be open already by the time a launch is answered. */
function eachWindow(app: ElectronApplication, visit: (page: Page) => void): void {
  app.windows().forEach(visit);
  app.on('window', visit);
}

/** Where this launch says what it ran, for `affected/passes.mjs`. */
function recordingFile(): string | null {
  const recordings = process.env.OUIJIT_E2E_RECORDINGS;
  if (!recordings) return null;
  const dir = path.join(recordings, base.info().testId);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${fs.readdirSync(dir).length}.jsonl`);
}

/** What a page ran is lost once it goes, so call this before a test closes a window itself. */
export async function takeRecording(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => (globalThis as any).takeRecording?.()).catch(() => {});
}

function keepRecording(app: ElectronApplication): void {
  const before = <T extends object, K extends keyof T>(target: T, method: K) => {
    const original = target[method] as (...args: unknown[]) => Promise<unknown>;
    target[method] = (async (...args: unknown[]) => {
      await takeRecording(app);
      return original.apply(target, args);
    }) as T[K];
  };
  before(app, 'close');
  eachWindow(app, (page) => before(page, 'reload'));
}

/** Plays CSS transitions and animations through faster, rather than turning them off. */
async function fastAnimations(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 20 });
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * ouid outlives the app, as it does for a user, so a test's own goes once the
 * test is done: its terminals and chats with it.
 */
export async function endOuid(userDataDir: string): Promise<void> {
  setUserDataPath(fs.realpathSync(userDataDir));
  const socket = getOuidSocketPath();
  setUserDataPath(userDataDir);
  for (const candidate of new Set([socket, getOuidSocketPath()])) {
    try {
      const connection = await connectSocket(candidate, { timeoutMs: 2000 });
      await connection.invoke('ouid:shutdown', []).catch(() => undefined);
      connection.close();
      const deadline = Date.now() + 10_000;
      while (isRunning(connection.hello.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    } catch {
      // none running under this one
    }
  }
}

/** The pid of the ouid serving this userData, as it says itself. */
export async function ouidPid(userDataDir: string): Promise<number> {
  setUserDataPath(fs.realpathSync(userDataDir));
  const socket = getOuidSocketPath();
  setUserDataPath(userDataDir);
  for (const candidate of new Set([socket, getOuidSocketPath()])) {
    try {
      const connection = await connectSocket(candidate, { timeoutMs: 2000 });
      connection.close();
      return connection.hello.pid;
    } catch {
      // none running under this one
    }
  }
  throw new Error(`No ouid answers for ${userDataDir}`);
}

/** The ouijit CLI as the e2e driver, whose token belongs to no terminal, against the app under `userDataDir`. */
export function cliFor(userDataDir: string): Cli {
  const cliPath = path.resolve(__dirname, '..', 'dist-cli', 'ouijit.js');
  let credentials: Promise<ApiCredentials> | undefined;

  return async (args, { project } = {}) => {
    const api = await (credentials ??= apiCredentials(userDataDir));
    // The runner may itself be inside an Ouijit terminal, whose session would
    // otherwise answer the markdown and preview commands.
    const { OUIJIT_SESSION_ID: _, ...env } = process.env;
    // The driver's token belongs to no terminal, so a command that needs a
    // project has to name one.
    const projectFlag = project ? '--project "$OUIJIT_E2E_PROJECT" ' : '';
    try {
      const { stdout } = await execFileAsync(
        '/bin/sh',
        ['-c', `"$OUIJIT_E2E_NODE" "$OUIJIT_E2E_CLI" ${projectFlag}${args}`],
        {
          cwd: os.tmpdir(),
          env: {
            ...env,
            ...homeEnv(userDataDir),
            OUIJIT_API_URL: api.url,
            OUIJIT_API_TOKEN: api.token,
            OUIJIT_E2E_NODE: process.execPath,
            OUIJIT_E2E_CLI: cliPath,
            OUIJIT_E2E_PROJECT: project ?? '',
          },
        },
      );
      return JSON.parse(stdout);
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr?.trim();
      throw new Error(`ouijit ${args}: ${stderr || (err as Error).message}`);
    }
  };
}

/** Apart from the test's own limit: a cold disk is slow to read Electron and what it draws with the first time. */
export const LAUNCH = { scope: 'test', timeout: 30_000 } as const;

/**
 * The limit for a test that quits the app and launches it again: quitting waits
 * for Chromium to flush its profile, tens of seconds while other programs keep
 * the disk busy.
 */
export const QUITTING_MS = 90_000;

/** Ends an app nothing more is asked of, without the wait to quit. */
export async function discard(app: ElectronApplication): Promise<void> {
  await takeRecording(app);
  let running: ReturnType<typeof app.process>;
  try {
    running = app.process();
  } catch {
    return; // Playwright's answer for an app that has closed.
  }
  if (running.exitCode !== null || running.signalCode !== null) return;
  const gone = new Promise((resolve) => running.once('exit', resolve));
  running.kill('SIGKILL');
  await gone;
}

/** The app's window, once it has drawn a frame: dialogs wait for one to show. */
export async function firstPage(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => new Promise(requestAnimationFrame));
  return page;
}

export const test = base.extend<OuijitFixtures>({
  /** A test's repos and user data, removed only once its app and ouid are gone: until then they work in it. */
  scratch: async ({}, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-e2e-'));
    await use(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  },

  testRepo: async ({ scratch }, use) => {
    await use(createTestRepo('test-project', scratch));
  },

  userDataDir: async ({ scratch }, use) => {
    const dir = path.join(scratch, 'user-data');
    fs.mkdirSync(dir);
    await use(dir);
    await endOuid(dir);
  },

  electronApp: [
    async ({ userDataDir }, use) => {
      const electronApp = await launchApp(userDataDir);

      await use(electronApp);
      await discard(electronApp);
    },
    LAUNCH,
  ],

  cli: async ({ electronApp: _app, userDataDir }, use) => {
    await use(cliFor(userDataDir));
  },

  appPage: [async ({ electronApp }, use) => use(await firstPage(electronApp)), LAUNCH],
});
