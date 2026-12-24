import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Connection, type Hello, type PushListener } from './wire';

export const repoRoot = path.resolve(__dirname, '../..');

/** The server under test: `OUID_BIN`, a program or a `.js`/`.cjs` bundle run with Node. */
export const ouidBin = path.resolve(process.env.OUID_BIN ?? path.join(repoRoot, 'dist-ouid', 'ouid.cjs'));

/** The `ouijit` CLI under test, likewise. */
export const cliBin = path.resolve(process.env.OUIJIT_CLI ?? path.join(repoRoot, 'resources', 'bin', 'ouijit'));

/** Where the server under test finds its terminal holder: `OUID_RESOURCES`, holding `bin/ouijit-holder`. */
export const holderBin = path.join(
  path.resolve(process.env.OUID_RESOURCES ?? path.join(repoRoot, 'resources')),
  'bin',
  'ouijit-holder',
);

/**
 * Runs what follows `--` unsandboxed, and pulls nothing, so no test reaches
 * the network or a nono installed on this machine. Each call is logged.
 */
const NONO = `#!/bin/sh
printf '%s\\n' "$*" >> "$(dirname "$0")/nono.log"
if [ "$1" = run ]; then
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
  shift
  exec "$@"
fi
exit 0
`;

/**
 * The resources ouid is started with: the holder and CLI under test, and the
 * stand-in nono, or with `realNono` the nono Ouijit bundles and the agent packs
 * it bundles beside it, which ouid installs from rather than pulling.
 */
function resourcesFor(world: World, realNono = false): string {
  const bin = path.join(world.root, 'resources', 'bin');
  if (fs.existsSync(bin)) return path.dirname(bin);
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(holderBin, path.join(bin, 'ouijit-holder'));
  fs.symlinkSync(cliBin, path.join(bin, 'ouijit'));
  if (realNono) {
    fs.symlinkSync(path.join(repoRoot, 'resources', 'bin', 'nono'), path.join(bin, 'nono'));
    fs.symlinkSync(path.join(repoRoot, 'resources', 'share'), path.join(world.root, 'resources', 'share'));
  } else {
    fs.writeFileSync(path.join(bin, 'nono'), NONO, { mode: 0o755 });
  }
  return path.dirname(bin);
}

const PER_USER_DIRS = new Set(['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']);

/**
 * This process's environment without the session it may itself be running in,
 * and without XDG directories that would send a world's config outside its HOME.
 */
export function cleanEnv(): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith('OUIJIT_') && !PER_USER_DIRS.has(key)),
    ),
    PATH: pathOutsideHome(),
  };
}

/**
 * This process's PATH without anything under the real HOME, where an installed
 * Ouijit keeps its own `nono` and CLI, except the folder Node itself runs from.
 */
function pathOutsideHome(): string {
  const home = os.homedir() + path.sep;
  const node = path.dirname(process.execPath);
  const kept = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter((dir) => dir && !path.resolve(dir).startsWith(home));
  return [node, ...kept.filter((dir) => dir !== node)].join(path.delimiter);
}

const isScript = (file: string) => /\.(c|m)?js$/.test(file);

export function command(file: string, args: string[]): [string, string[]] {
  return isScript(file) ? [process.execPath, [file, ...args]] : [file, args];
}

/**
 * Everything one ouid owns on disk: its user data, its worktrees, and a `HOME`
 * of its own, since ouid installs into `~/.config/Ouijit` and agents' configs.
 * Two ouids given the same world are the same server across a restart.
 */
export interface World {
  root: string;
  home: string;
  userData: string;
  worktrees: string;
}

const cleanups: Array<() => Promise<void> | void> = [];

/** Runs what tests registered, last first; the setup file calls it after each file. */
export async function cleanUp(): Promise<void> {
  while (cleanups.length > 0) await cleanups.pop()!();
}

export function tmpDir(prefix = 'ouid-acceptance-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * nono lets every sandbox write the system's temp folders, so a world there
 * cannot show what a sandbox is kept out of. These worlds go in the checkout
 * instead, where nothing is granted that the test did not grant.
 */
const worldsOutsideTmp = path.join(repoRoot, 'acceptance', '.worlds');

function refuseRealHome(dir: string): void {
  const home = fs.realpathSync(os.userInfo().homedir);
  const [first = ''] = path.relative(home, dir).split(path.sep);
  const insideHome = !path.relative(home, dir).startsWith('..');
  const holdsHome = !path.relative(dir, home).startsWith('..');
  if (holdsHome || (insideHome && (first.startsWith('.') || first === 'Library'))) {
    throw new Error(`refusing to put a world at ${dir}: it is or holds the real HOME, its dotfiles or its app data`);
  }
}

function dirOutsideTmp(): string {
  fs.mkdirSync(worldsOutsideTmp, { recursive: true });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(worldsOutsideTmp, 'world-')));
  refuseRealHome(dir);
  cleanups.push(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (fs.readdirSync(worldsOutsideTmp).length === 0) fs.rmdirSync(worldsOutsideTmp);
  });
  return dir;
}

export function createWorld(options: { outsideTmp?: boolean } = {}): World {
  const root = options.outsideTmp ? dirOutsideTmp() : tmpDir();
  const world = {
    root,
    home: path.join(root, 'home'),
    userData: path.join(root, 'data'),
    worktrees: path.join(root, 'worktrees'),
  };
  for (const dir of [world.home, world.userData, world.worktrees]) fs.mkdirSync(dir, { recursive: true });
  giveTrash(world);
  return world;
}

/**
 * A `trash` first on the world's login-shell PATH, as Homebrew's or trash-cli
 * would be, so nothing a test sends to the Trash reaches this machine's.
 */
function giveTrash(world: World): void {
  const bin = trashBin(world);
  const trash = path.join(world.root, 'Trash');
  fs.mkdirSync(bin);
  fs.mkdirSync(trash);
  fs.writeFileSync(
    path.join(bin, 'trash'),
    `#!/bin/sh\nfor p in "$@"; do d=$(mktemp -d '${trash}/XXXXXX') && mv "$p" "$d/" || exit 1; done\n`,
    { mode: 0o755 },
  );
  for (const rc of ['.zprofile', '.bash_profile', '.profile']) {
    fs.writeFileSync(path.join(world.home, rc), `export PATH="${bin}:$PATH"\n`);
  }
}

/** Also first on the PATH the server starts with, for what it trashes before it reads the login shell's. */
export function trashBin(world: World): string {
  return path.join(world.root, 'trash-bin');
}

/** What the world's server sent to the Trash under `name`, in the order it went. */
export function trashed(world: World, name: string): string[] {
  const trash = path.join(world.root, 'Trash');
  return fs
    .readdirSync(trash)
    .map((dir) => path.join(trash, dir, name))
    .filter((item) => fs.existsSync(item))
    .sort((a, b) => fs.statSync(path.dirname(a)).mtimeMs - fs.statSync(path.dirname(b)).mtimeMs);
}

/** Where an ouid serving `userData` listens: beside it, unless that path is too long for a Unix socket. */
export function socketPathFor(userData: string): string {
  const beside = path.join(userData, 'ouid', 'run');
  const dir =
    Buffer.byteLength(beside) <= 76
      ? beside
      : path.join(`/tmp/ouijit-${os.userInfo().uid}`, createHash('sha256').update(userData).digest('hex').slice(0, 12));
  return path.join(dir, 'ouid.sock');
}

export interface StartOptions {
  bin?: string;
  env?: Record<string, string>;
  args?: string[];
  realNono?: boolean;
}

export interface CliResult<T = unknown> {
  code: number | null;
  stdout: string;
  stderr: string;
  /** stdout parsed as JSON, or undefined where it is not. */
  json: T;
}

export interface CliOptions {
  /** OUIJIT_SESSION_ID, and the identity the token acts as. Absent is the test's own host token. */
  session?: string;
  /** With `session`: a sandboxed command token instead of a host one. */
  sandboxed?: boolean;
  token?: string;
  cwd?: string;
  stdin?: string;
  env?: Record<string, string>;
}

export interface HttpResult<T = unknown> {
  status: number;
  body: T;
}

export class Ouid {
  private apiInfo: { url: string; token: string } | undefined;

  constructor(
    readonly world: World,
    readonly child: ChildProcess,
    readonly connection: Connection,
    readonly exited: Promise<number | null>,
    readonly stderr: () => string,
  ) {}

  get hello(): Hello {
    return this.connection.hello;
  }

  call<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
    return this.connection.call<T>(channel, ...args);
  }

  send(channel: string, ...args: unknown[]): void {
    this.connection.send(channel, ...args);
  }

  onPush(listener: PushListener): () => void {
    return this.connection.onPush(listener);
  }

  waitForPush<T extends unknown[] = unknown[]>(channel: string, match?: (args: T) => boolean, timeoutMs?: number) {
    return this.connection.waitForPush<T>(channel, match, timeoutMs);
  }

  /** The HTTP API's base URL and a host token of the test's own. */
  async api(): Promise<{ url: string; token: string }> {
    this.apiInfo ??= await this.call<{ url: string; token: string }>('e2e:api');
    return this.apiInfo;
  }

  /**
   * A token acting as terminal or chat `id`: host-scoped, or a sandboxed command's.
   * Minting a host token for an id replaces any host token it had, a live agent's included.
   */
  tokenFor(id: string, host = false): Promise<string> {
    return this.call<string>('e2e:token-for', id, host);
  }

  async request<T = unknown>(
    method: string,
    route: string,
    options: { body?: unknown; token?: string } = {},
  ): Promise<HttpResult<T>> {
    const { url, token } = await this.api();
    const hasBody = options.body !== undefined && method !== 'GET' && method !== 'HEAD';
    const response = await fetch(`${url}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token ?? token}`,
        ...(hasBody ? { 'content-type': 'application/json' } : {}),
      },
      body: hasBody ? JSON.stringify(options.body) : undefined,
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: response.status, body: body as T };
  }

  /** Runs the `ouijit` CLI against this ouid, as a process inside a session would. */
  async cli<T = unknown>(args: string[], options: CliOptions = {}): Promise<CliResult<T>> {
    const { url, token: own } = await this.api();
    const token = options.token ?? (options.session ? await this.tokenFor(options.session, !options.sandboxed) : own);
    const [file, argv] = command(cliBin, args);
    return new Promise((resolve, reject) => {
      const child = spawn(file, argv, {
        cwd: options.cwd ?? this.world.root,
        env: {
          ...cleanEnv(),
          HOME: this.world.home,
          OUIJIT_API_URL: url,
          OUIJIT_API_TOKEN: token,
          OUIJIT_USER_DATA: this.world.userData,
          ...(options.session ? { OUIJIT_SESSION_ID: options.session } : {}),
          ...options.env,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += String(chunk)));
      child.stderr.on('data', (chunk) => (stderr += String(chunk)));
      child.once('error', reject);
      child.stdin.end(options.stdin ?? '');
      child.once('close', (code) => {
        let json: unknown;
        try {
          json = JSON.parse(stdout);
        } catch {
          json = undefined;
        }
        resolve({ code, stdout, stderr, json: json as T });
      });
    });
  }

  /** Like `cli`, but throws unless it exits 0, and returns the parsed output. */
  async run<T = unknown>(args: string[], options: CliOptions = {}): Promise<T> {
    const result = await this.cli<T>(args, options);
    if (result.code !== 0) {
      throw new Error(`ouijit ${args.join(' ')} exited ${result.code}: ${result.stderr || result.stdout}`);
    }
    return result.json;
  }

  /** Stops without draining; terminals' holders live on for the next ouid. */
  async stop(signal: NodeJS.Signals = 'SIGTERM'): Promise<number | null> {
    this.connection.close();
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill(signal);
    return this.exited;
  }

  /** Ends every terminal and chat this ouid runs, holders included, and waits for it to go. */
  async shutDown(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const ask = async (connection: Connection) => {
      await Promise.race([connection.call('ouid:shutdown'), sleep(5000)]);
      return true;
    };
    const asked = await ask(this.connection)
      .catch(async () => {
        const fresh = await Connection.connect(socketPathFor(this.world.userData), 2000);
        return ask(fresh).finally(() => fresh.close());
      })
      .catch(() => false);
    if (!asked) this.child.kill('SIGTERM');
    await Promise.race([this.exited, sleep(5000)]);
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL');
    this.connection.close();
  }
}

/**
 * The author ouid's own commits carry, which git refuses to guess on Linux.
 * Not a ~/.gitconfig: a nono sandbox is refused that file, and git gives up
 * on a config it cannot read where it carries on past one that is missing.
 */
export const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` until it returns something truthy, and returns that. */
type Falsy = false | 0 | '' | null | undefined;

export async function until<T>(
  what: string,
  check: () => T | Falsy | Promise<T | Falsy>,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as T;
    if (Date.now() > deadline) throw new Error(`timed out waiting until ${what}`);
    await sleep(50);
  }
}

/** Spawns an ouid in `world` (a fresh one by default) and connects to it; it is shut down after the file. */
export async function startOuid(world: World = createWorld(), options: StartOptions = {}): Promise<Ouid> {
  const [file, argv] = command(options.bin ?? ouidBin, [
    `--user-data=${world.userData}`,
    `--worktrees=${world.worktrees}`,
    `--resources=${resourcesFor(world, options.realNono)}`,
    ...(options.args ?? []),
  ]);
  const child = spawn(file, argv, {
    cwd: world.root,
    env: {
      ...cleanEnv(),
      HOME: world.home,
      PATH: `${trashBin(world)}${path.delimiter}${pathOutsideHome()}`,
      OUIJIT_E2E: '1',
      ...GIT_IDENTITY,
      ...options.env,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => (stderr += String(chunk)));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  const socket = socketPathFor(world.userData);
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const connection = await Connection.connect(socket, 2000);
      const ouid = new Ouid(world, child, connection, exited, () => stderr);
      cleanups.push(() => ouid.shutDown());
      return ouid;
    } catch {
      if (child.exitCode !== null) throw new Error(`ouid exited ${child.exitCode}: ${stderr}`);
      if (Date.now() > deadline) throw new Error(`ouid did not start: ${stderr}`);
      await sleep(100);
    }
  }
}

/** A git repository with one commit, added to `ouid` as a project. */
export async function addProject(ouid: Ouid, name = 'project'): Promise<string> {
  const dir = path.join(ouid.world.root, 'projects', name);
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init');
  const added = await ouid.call<{ success: boolean; error?: string }>('add-project', dir);
  if (!added.success) throw new Error(`add-project ${dir}: ${added.error}`);
  return dir;
}

/**
 * The JSON lines a fake has appended to `file` so far. Linux lets a reader see
 * part of an append still being written, so a line counts once its newline is there.
 */
export function jsonLines<T>(file: string): T[] {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  return text
    .slice(0, text.lastIndexOf('\n') + 1)
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}
