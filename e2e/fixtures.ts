import { test as base, expect, _electron, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, execSync, spawn, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { connectSocket } from '../src/ouid/wire';
import { getOuidSocketPath, setUserDataPath } from '../src/paths';

const execFileAsync = promisify(execFile);

/**
 * Creates a temporary git repo for testing.
 * Returns the path and a cleanup function.
 */
export function createTestRepo(
  name = 'test-project',
  parent = process.env.OUIJIT_E2E_RUN_DIR ?? os.tmpdir(),
): { repoPath: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(parent, 'ouijit-e2e-'));
  const repoPath = path.join(tmpDir, name);
  fs.mkdirSync(repoPath, { recursive: true });

  execSync('git init', { cwd: repoPath, stdio: 'ignore' });
  execSync('git config user.email "test@test.com"', { cwd: repoPath, stdio: 'ignore' });
  execSync('git config user.name "Test"', { cwd: repoPath, stdio: 'ignore' });
  fs.writeFileSync(path.join(repoPath, 'README.md'), '# Test Project\n');
  execSync('git add . && git commit -m "init"', { cwd: repoPath, stdio: 'ignore' });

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
    await new Promise((r) => setTimeout(r, 100));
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

/** A `claude` shim that runs the stub agent, and an empty ZDOTDIR, so terminals never reach a real agent. */
function stubAgentEnv(): { PATH: string; ZDOTDIR: string } {
  const dir = fs.mkdtempSync(path.join(process.env.OUIJIT_E2E_RUN_DIR ?? os.tmpdir(), 'ouijit-e2e-agents-'));
  const bin = path.join(dir, 'bin');
  const zdotdir = path.join(dir, 'zdotdir');
  fs.mkdirSync(bin);
  fs.mkdirSync(zdotdir);
  const stub = path.resolve(__dirname, 'fixtures', 'stub-agent.js');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${stub}' "$@"\n`, { mode: 0o755 });
  // What a test sends to the Trash goes to one of its own, never the user's.
  const trash = path.join(dir, 'Trash');
  fs.mkdirSync(trash);
  fs.writeFileSync(
    path.join(bin, 'trash'),
    `#!/bin/sh\nfor p in "$@"; do d=$(mktemp -d '${trash}/XXXXXX') && mv "$p" "$d/" || exit 1; done\n`,
    { mode: 0o755 },
  );
  // The user's .zshrc may put a real `claude` back ahead of the stub.
  return { PATH: `${bin}:${process.env.PATH}`, ZDOTDIR: zdotdir };
}

/**
 * ssh, stood in for by a script that runs the command here under a home of its
 * own, every line each way held back for a while, and connecting slowly while
 * `slow` exists.
 */
export function standinSsh(root: string): string {
  const relay = path.join(root, 'relay.cjs');
  fs.writeFileSync(
    relay,
    `const { spawn } = require('node:child_process');
const delay = Number(process.env.FAKE_SSH_LATENCY_MS);
const child = spawn(process.argv[2], process.argv.slice(3), { stdio: ['pipe', 'pipe', 'inherit'] });
const later = (write) => (chunk) => setTimeout(() => write(chunk), delay);
process.stdin.on('data', later((chunk) => child.stdin.write(chunk)));
process.stdin.on('end', () => setTimeout(() => child.stdin.end(), delay));
child.stdout.on('data', later((chunk) => process.stdout.write(chunk)));
child.on('exit', (code) => setTimeout(() => process.exit(code ?? 1), delay + 10));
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
[ -e "$FAKE_SSH_SLOW" ] && sleep 3
unset OUIJIT_E2E_CHAT SSH_AUTH_SOCK
cd "$FAKE_REMOTE_HOME" && HOME="$FAKE_REMOTE_HOME" exec "$FAKE_NODE" '${relay}' /bin/sh -c "$1"
`,
    { mode: 0o755 },
  );
  return ssh;
}

/**
 * End what runs from a stand-in machine's home, its ouid and holders, and wait
 * for them to go: an ouid that is stopping still writes its state there.
 */
export async function endStandin(home: string): Promise<void> {
  const running = () => spawnSync('pgrep', ['-f', '--', home]).status === 0;
  for (const signal of ['-TERM', '-KILL']) {
    spawnSync('pkill', [signal, '-f', '--', home]);
    const deadline = Date.now() + 10_000;
    while (running() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (!running()) return;
  }
  throw new Error(`Processes from ${home} would not end`);
}

let agentEnv: { PATH: string; ZDOTDIR: string } | undefined;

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

export async function launchApp(userDataDir: string, env: Record<string, string> = {}): Promise<ElectronApplication> {
  agentEnv ??= stubAgentEnv();
  if (process.env.OUIJIT_E2E_XVFB === '1') display ??= ownDisplay();
  // A relaunch into the same userData would otherwise find the last run's token.
  fs.rmSync(apiCredentialsPath(userDataDir), { force: true });
  return _electron.launch({
    args: [path.resolve(__dirname, '..', '.vite-e2e', 'build', 'main.cjs'), '--no-sandbox', '--use-mock-keychain'],
    env: {
      ...process.env,
      ...agentEnv,
      ...homeEnv(userDataDir),
      OUIJIT_TEST_USER_DATA: userDataDir,
      OUIJIT_E2E: '1',
      OUIJIT_E2E_OWNER: String(process.pid),
      OUIJIT_OUID_NODE: process.execPath,
      OUIJIT_E2E_STUB_AGENTS: '1',
      ...(display && { DISPLAY: await display }),
      ...env,
    },
  });
}

function isRunning(pid: number): boolean {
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
      while (isRunning(connection.hello.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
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

  electronApp: async ({ userDataDir }, use) => {
    const electronApp = await launchApp(userDataDir);

    await use(electronApp);

    try {
      await electronApp.close();
    } catch {
      // App may already be closed
    }
  },

  cli: async ({ electronApp: _app, userDataDir }, use) => {
    await use(cliFor(userDataDir));
  },

  appPage: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await use(page);
  },
});

export { expect } from '@playwright/test';
