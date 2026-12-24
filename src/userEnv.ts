import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { APP_SLUG, OTHER_APP_FOLDER } from './appIdentity';
import { getLogger } from './logger';
import { getWrapperBinDir } from './ouijitDir';
import { protectedLast, withoutWrapperDir } from './protectedPaths';
import { isPathInside } from './utils/pathSafety';

const execFileAsync = promisify(execFile);
const envLog = getLogger().scope('userEnv');

/**
 * The environment the user's own shell builds, for everything Ouijit starts.
 *
 * Opened from the Dock or Finder, an app gets a bare launchd environment: no
 * PATH beyond the system's, and none of what `~/.zshrc` exports, such as API
 * keys, `NVM_DIR` or a tool's home. An agent started with that cannot find
 * the binaries or credentials it does in a terminal. This reads the login
 * shell's environment into `process.env`, which every spawn starts from, and
 * reads it again when a startup file has changed since.
 */

/** What only describes the shell that was read, or the app around it, not the user's setup. */
const NOT_IMPORTED = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', 'TERM', 'COLUMNS', 'LINES', 'ZSH_EXECUTION_STRING']);

/** CLIs that live inside app bundles no profile adds to PATH, kept last so the user's own come first. */
const APP_BUNDLE_BIN_DIRS = [
  '/Applications/Visual Studio Code.app/Contents/Resources/app/bin',
  '/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin',
  '/Applications/VSCodium.app/Contents/Resources/app/bin',
  '/Applications/Cursor.app/Contents/Resources/app/bin',
  '/Applications/Zed.app/Contents/MacOS',
];

const MARK = '__OUIJIT_ENV__';
// `env -0`, so a value with a newline in it is one value.
const PRINT_ENV = `printf '${MARK}'; /usr/bin/env -0; printf '${MARK}'`;
const TIMEOUT_MS = 10_000;
const OTHER_APP_WRAPPER_DIR = getWrapperBinDir(OTHER_APP_FOLDER);

/** What the app was launched with, before any shell was read into it. */
const launchEnv: Record<string, string | undefined> = { ...process.env };
/** The keys the last read put there, so one since removed from a startup file goes too. */
let imported = new Set<string>();
let readAt = 0;
let refreshing: Promise<void> | null = null;
let loading: Promise<void> | null = null;

/** launchd starts ouid with no SHELL, so the account's own is read from the user database. */
function loginShell(): string {
  return launchEnv.SHELL || os.userInfo().shell || '/bin/sh';
}

function shellCommand(): [string, string[]] {
  // Interactive as well as login, which is what makes zsh and bash read their rc files.
  return [loginShell(), ['-ilc', PRINT_ENV]];
}

function loginPathCommand(): [string, string[]] {
  return [loginShell(), ['-lc', `printf '${MARK}'; command printenv PATH; printf '${MARK}'`]];
}

function parseLoginPath(stdout: string): string | undefined {
  const parts = stdout.split(MARK);
  return parts.length < 3 ? undefined : parts[1].trim() || undefined;
}

/** Keeps oh-my-zsh and tmux plugins from updating, or starting tmux, inside a shell no one sees. */
const QUIET = { DISABLE_AUTO_UPDATE: 'true', ZSH_TMUX_AUTOSTARTED: 'true', ZSH_TMUX_AUTOSTART: 'false' };

export function parseEnv(stdout: string): Record<string, string> | null {
  const parts = stdout.split(MARK);
  if (parts.length < 3) return null;
  const env: Record<string, string> = {};
  for (const entry of parts[1].split('\0')) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}

function startupFiles(): string[] {
  const home = os.homedir();
  const zdot = process.env.ZDOTDIR || home;
  return [
    ...['.zshenv', '.zprofile', '.zshrc', '.zlogin'].map((file) => path.join(zdot, file)),
    ...['.bash_profile', '.bashrc', '.profile'].map((file) => path.join(home, file)),
    path.join(home, '.config', 'fish', 'config.fish'),
  ];
}

function lastChanged(): number {
  let latest = 0;
  for (const file of startupFiles()) {
    try {
      latest = Math.max(latest, fs.statSync(file).mtimeMs);
    } catch {
      /* not there */
    }
  }
  return latest;
}

function joinPath(...lists: (string | undefined)[]): string {
  const seen = new Set<string>();
  for (const list of lists) for (const dir of (list ?? '').split(path.delimiter)) if (dir) seen.add(dir);
  return [...seen].join(path.delimiter);
}

function apply(shell: Record<string, string>, loginPath: string | undefined): void {
  const next = new Set<string>();
  for (const [key, value] of Object.entries(shell)) {
    if (NOT_IMPORTED.has(key) || key.startsWith('ELECTRON_') || key.startsWith('OUIJIT_')) continue;
    if (key in QUIET && launchEnv[key] === undefined) continue;
    if (launchEnv[key] === value) continue;
    process.env[key] = value;
    next.add(key);
  }
  for (const key of imported) {
    if (next.has(key)) continue;
    if (launchEnv[key] === undefined) delete process.env[key];
    else process.env[key] = launchEnv[key];
  }
  imported = next;
  const bundled = process.platform === 'darwin' ? APP_BUNDLE_BIN_DIRS.filter((dir) => fs.existsSync(dir)) : [];
  // The login shell's PATH ahead of what the interactive setup adds, as it has always been ordered here:
  // a directory only .zshrc adds, such as a version manager's shims, can shadow the real tool for a
  // process that runs outside that setup, as a sandbox's credential helper does. What the launch was
  // given stays reachable after both.
  process.env.PATH = withoutWrapperDir(
    protectedLast(joinPath(loginPath, shell.PATH, launchEnv.PATH, bundled.join(path.delimiter))),
    OTHER_APP_WRAPPER_DIR,
  );
}

/**
 * What a sandboxed session starts from: what the app was launched with, and the
 * shell's PATH to find its tools. Nothing else the shell exports goes in: a
 * secret reaches a sandbox through the sandbox's own credentials, not its
 * environment.
 */
export function sandboxedEnv(): Record<string, string | undefined> {
  return { ...launchEnv, PATH: process.env.PATH };
}

const loginOptions = () => ({ encoding: 'utf8' as const, timeout: TIMEOUT_MS, env: { ...launchEnv, ...QUIET } });

async function readLoginPath(): Promise<string | undefined> {
  const [shell, args] = loginPathCommand();
  try {
    return parseLoginPath((await execFileAsync(shell, args, loginOptions())).stdout);
  } catch (error) {
    envLog.warn('login PATH not read', { shell, error: String(error) });
    return undefined;
  }
}

/** The e2e suite's PATH starts with stub agents, which the shell's own PATH would put behind real ones. */
function keepsLaunchEnv(): boolean {
  return process.platform === 'win32' || process.env.OUIJIT_E2E_STUB_AGENTS === '1';
}

function setLaunchEnv(key: string, value: string | undefined): void {
  for (const env of [process.env, launchEnv]) {
    if (value) env[key] = value;
    else delete env[key];
  }
}

/** A terminal of a stable Ouijit released before OUIJIT_APP existed is known by its wrapper dir. */
function inOtherAppsSession(): boolean {
  const app = launchEnv.OUIJIT_APP;
  if (app) return app !== APP_SLUG;
  return !!launchEnv.OUIJIT_WRAPPER_DIR && isPathInside(launchEnv.OUIJIT_WRAPPER_DIR, OTHER_APP_WRAPPER_DIR);
}

/** The agent relay `sshAgent.ts` gives sessions, at `<ouid dir>/agent.sock`. */
function isOuidAgentRelay(socket: string | undefined): boolean {
  return !!socket && path.basename(socket) === 'agent.sock' && path.basename(path.dirname(socket)) === 'ouid';
}

/**
 * Launched from a terminal of the other app (Ouijit, or Ouijit Nightly), this
 * one inherits that app's session: its agent wrappers first on PATH, and the
 * variables its shell integration and wrappers read. Each app's wrapper skips
 * only its own dir, so between them the two would exec each other without end.
 */
function leaveOtherAppsSession(): void {
  if (launchEnv.PATH) setLaunchEnv('PATH', withoutWrapperDir(launchEnv.PATH, OTHER_APP_WRAPPER_DIR));
  if (!inOtherAppsSession()) return;
  for (const key of Object.keys(launchEnv)) if (key.startsWith('OUIJIT_')) setLaunchEnv(key, undefined);
  if (isOuidAgentRelay(launchEnv.SSH_AUTH_SOCK)) setLaunchEnv('SSH_AUTH_SOCK', undefined);
}

/**
 * At startup. Anything that starts a process or looks for a binary waits for
 * it, through `hostEnv` or ouid holding its calls back; reading it takes as
 * long as the user's interactive shell takes to start, a second or more.
 */
export function loadUserEnv(): Promise<void> {
  leaveOtherAppsSession();
  if (keepsLaunchEnv()) return Promise.resolve();
  const [shell, args] = shellCommand();
  readAt = Date.now();
  loading = (async () => {
    try {
      const { stdout } = await execFileAsync(shell, args, {
        encoding: 'utf8',
        timeout: TIMEOUT_MS,
        env: { ...launchEnv, ...QUIET },
        maxBuffer: 16 * 1024 * 1024,
      });
      const env = parseEnv(stdout);
      if (env) apply(env, await readLoginPath());
      else envLog.warn('shell printed no environment', { shell });
    } catch (error) {
      envLog.warn('shell environment not read', { shell, error: String(error) });
    }
  })();
  return loading;
}

/** Settles once the read `loadUserEnv` started has, so a lookup made before then sees the user's PATH. */
export function userEnvLoaded(): Promise<void> {
  return loading ?? Promise.resolve();
}

/**
 * Read again if a startup file changed since the last read, so an agent
 * started after the user exports a key has it without relaunching Ouijit.
 */
export async function refreshUserEnv(): Promise<void> {
  await loading;
  if (keepsLaunchEnv() || lastChanged() <= readAt) return;
  refreshing ??= (async () => {
    const [shell, args] = shellCommand();
    readAt = Date.now();
    try {
      const { stdout } = await execFileAsync(shell, args, {
        encoding: 'utf8',
        timeout: TIMEOUT_MS,
        env: { ...launchEnv, ...QUIET },
        maxBuffer: 16 * 1024 * 1024,
      });
      const env = parseEnv(stdout);
      if (env) {
        apply(env, await readLoginPath());
        envLog.info('shell environment read again', { shell });
      }
    } catch (error) {
      envLog.warn('shell environment not read again', { shell, error: String(error) });
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}
