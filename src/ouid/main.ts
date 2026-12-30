/**
 * ouid: Ouijit's background server. It owns the database, the API the CLI
 * calls, terminals (through their holders) and chats, so quitting the app
 * ends none of them. The app is one of its clients.
 *
 * It runs as the app's own binary with `--ouid` (`src/main.ts`), or under
 * plain Node from the `ouid.cjs` bundle, as on a remote machine.
 */

import { removeServer, setOwner, watchOwner } from './owner';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { setLogger } from '../logger';
import {
  getDbPath,
  getOuidDir,
  getOuidSocketPath,
  setDevResourcesRoot,
  setUserDataPath,
  setWorktreesRoot,
} from '../paths';
import { loadUserEnv } from '../userEnv';
import { initDatabase, closeDatabase } from '../db/database';
import { ProjectRepo } from '../db/repos/projectRepo';
import { TaskRepo } from '../db/repos/taskRepo';
import { HookRepo } from '../db/repos/hookRepo';
import { importAll } from '../services/dataImportService';
import { registerIpcHandlers, cleanupIpc } from '../ipc/register';
import { getApiPort } from '../apiPort';
import { purgeTrash } from '../trash';
import { cancelAllClones } from '../services/cloneRegistry';
import { abortLensRuns } from '../lens/runRegistry';
import { chatHost } from '../chat/host';
import { getCaptureToken, isCaptureMode } from '../capture/captureMode';
import { seedCaptureAutomations, seedCaptureFixture } from '../capture/fixture';
import { registerStaticToken } from '../apiAuth';
import { useRecordedAgents as replayRecordedAgents } from '../chat/e2eAgent';
import { setGlobalSetting } from '../db';
import { detachAllPtys, endAllPtys } from '../ptyManager';
import { createFileLogger } from './log';
import { listen, type ServeOptions } from './server';
import { connectOuid, ensureSecret } from './secret';
import { encode } from './wire';
import { recover, stopRecovering } from './recovery';
import { drainChats, isDraining, onStop, rememberLiveChats } from './drain';
import { enableChatOnFirstLaunch } from '../onboarding';
import { machineRoutes, setMachinePayload, stopMachines, syncMachines, type Payload } from './machines';
import { trackHeldMoves, watchHeldMoves } from './heldMoves';
import { installKeepAwake } from './power';
import { flushCards } from './cards';
import { setOuidVersion } from '../ipc/handlers/ouid';
import { holdApiUntil } from '../hookServer';
import { guardDirectories } from '../agents';
import { isProtected } from '../protectedPaths';

export interface OuidOptions {
  userData: string;
  version: string;
  worktreesRoot?: string;
  resourcesRoot?: string;
  /** What to install on another machine; without one, this ouid reaches none. */
  payload?: Payload;
  /** A capture run's app or a test runner: ouid ends everything it runs once that process is gone, or when signalled. */
  exitWith?: number;
  /** The app's resources, where a server it can run sits under `ouid`. */
  appResources?: string;
}

/**
 * What a window asks for to show itself, answered before the user's shell
 * environment is read and what ouid ran before is resumed. Every other call,
 * but the terminal ones below, waits for both: it may start a process, look for a binary on PATH, or list
 * the terminals and chats recovery brings back.
 */
const ANSWERED_WHILE_STARTING = new Set(['get-projects', 'task:get-all', 'settings:get-global']);

/** What a window asks for to bring its terminals back, answered once they are, before chats resume. */
const ANSWERED_ONCE_TERMINALS_ARE_BACK = new Set([
  'pty:get-active-sessions',
  'pty:reconnect',
  'pty:resize',
  'pty:write',
  'pty:kill',
  'pty:set-label',
  'card:states',
]);

/** Exit status that asks whoever runs ouid to start it again: launchd's KeepAlive, or the app. */
export const RESTART_EXIT = 75;

export function parseOuidArgs(argv: string[]): Omit<OuidOptions, 'version'> & { bridge: boolean } {
  const value = (name: string) => argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  return {
    userData: value('user-data') ?? '',
    worktreesRoot: value('worktrees'),
    resourcesRoot: value('resources'),
    exitWith: value('exit-with') ? Number(value('exit-with')) : undefined,
    appResources: value('app-resources'),
    bridge: argv.includes('--bridge'),
  };
}

function configure(options: Omit<OuidOptions, 'version'>): void {
  if (options.userData) setUserDataPath(options.userData);
  if (options.worktreesRoot) setWorktreesRoot(options.worktreesRoot);
  if (options.resourcesRoot) setDevResourcesRoot(options.resourcesRoot);
}

/** Whether an ouid already serves this user data. */
export async function ouidRunning(): Promise<boolean> {
  try {
    const connection = await connectOuid(undefined, { timeoutMs: 3000 });
    connection.close();
    return true;
  } catch {
    return false;
  }
}

const STARTING_MS = 30_000;
const CLAIM_WAIT_MS = 10_000;

/**
 * Two apps reconnecting at once can each find no ouid answering and start
 * one; both would take the socket and recover the same terminals. The one that
 * writes the pid file serves; another waits for it to answer, or to go, as one
 * stopping for an update does. A live holder that has not answered within
 * `STARTING_MS` is stale: its pid has been reused.
 */
async function claimServing(): Promise<boolean> {
  const file = path.join(getOuidDir(), 'serving.pid');
  const deadline = Date.now() + CLAIM_WAIT_MS;
  for (;;) {
    if (linkPid(file)) {
      process.on('exit', () => {
        if (readPid(file) === process.pid) fs.rmSync(file, { force: true });
      });
      return true;
    }
    const holder = readPid(file);
    const young = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) < STARTING_MS;
    if (holder && holder !== process.pid && isAlive(holder)) {
      if (await ouidRunning()) return false;
      if (young && Date.now() > deadline) return false;
      if (!young) fs.rmSync(file, { force: true });
    } else {
      fs.rmSync(file, { force: true });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A link either fails or puts a whole file in place, so no contender can read a pid file before its pid is in it. */
function linkPid(file: string): boolean {
  const written = `${file}.${process.pid}`;
  fs.writeFileSync(written, String(process.pid), { mode: 0o600 });
  try {
    fs.linkSync(written, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  } finally {
    fs.rmSync(written, { force: true });
  }
}

function readPid(file: string): number | null {
  try {
    return Number(fs.readFileSync(file, 'utf8')) || null;
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function runOuid(options: OuidOptions): Promise<void> {
  configure(options);
  const socketPath = getOuidSocketPath();
  setLogger(createFileLogger(path.join(getOuidDir(), 'ouid.log')));
  const log = (await import('../logger')).getLogger().scope('ouid');

  if ((await ouidRunning()) || !(await claimServing())) {
    log.info('another ouid is already serving; leaving it be', { socketPath });
    return;
  }
  fs.rmSync(socketPath, { force: true });
  log.info('starting', { version: options.version, pid: process.pid, userData: options.userData });
  const began = Date.now();
  const steps: Record<string, number> = {};
  const step = (name: string) => (steps[name] = Date.now() - began);

  guardDirectories(isProtected);
  const envLoaded = loadUserEnv().then(() => step('env'));
  const db = initDatabase(getDbPath());
  step('database');
  if (!isCaptureMode()) await importAll(db, new ProjectRepo(db), new TaskRepo(db), new HookRepo(db));
  step('import');
  if (isCaptureMode()) {
    const token = getCaptureToken();
    if (token) registerStaticToken(token, 'capture-driver', 'host');
    const projectPath = process.env.OUIJIT_CAPTURE_PROJECT_PATH;
    const projectName = process.env.OUIJIT_CAPTURE_PROJECT_NAME;
    if (projectPath && projectName) {
      seedCaptureFixture(db, { projectPath, projectName });
      seedCaptureAutomations(db, projectPath);
    }
  }
  // The end-to-end suite drives terminals in a fresh profile each test, which would otherwise read as a first launch.
  if (!isCaptureMode() && process.env.OUIJIT_E2E !== '1') await enableChatOnFirstLaunch();
  if (process.env.OUIJIT_E2E === '1') {
    await setGlobalSetting('hasSeenWelcome', '1');
    if (process.env.OUIJIT_E2E_CHAT)
      await replayRecordedAgents(process.env.OUIJIT_E2E_CHAT, process.env.OUIJIT_E2E_CHAT_RECORD === '1');
  }

  trackHeldMoves();
  await registerIpcHandlers(previousApiPort());
  step('handlers');
  rememberApiPort(getApiPort());

  setOuidVersion(options.version);
  const routes = machineRoutes();
  const recovery = recover(envLoaded);
  // A script is known to be a task's only while the task has its row, so terminals come back before any goes.
  void recovery.terminals
    .then(() => purgeTrash({ all: false }))
    .catch((error: unknown) => log.warn('trash purge failed', { error: String(error) }));
  const recovered = recovery.all;
  holdApiUntil(recovered);
  let stopping = false;
  const serve: ServeOptions = {
    version: options.version,
    draining: isDraining,
    closing: () => stopping,
    ...routes,
    route: async (channel, args) => {
      if (ANSWERED_ONCE_TERMINALS_ARE_BACK.has(channel)) await recovery.terminals;
      else if (!ANSWERED_WHILE_STARTING.has(channel)) await recovered;
      return routes.route!(channel, args);
    },
  };
  // A client's first project list includes a machine's projects only once the machine is registered.
  if (options.payload) {
    setMachinePayload(options.payload);
    await syncMachines();
  }
  const server = await listen(socketPath, serve);
  step('listening');
  await recovery.terminals;
  step('terminals');
  await recovered;
  step('recovered');
  log.info('started', { ms: steps });
  installKeepAwake();
  watchHeldMoves(
    process.env.OUIJIT_E2E === '1' && process.env.OUIJIT_HELD_MOVES_MS
      ? Number(process.env.OUIJIT_HELD_MOVES_MS)
      : undefined,
  );

  process.on('exit', (code) => log.info('exited', { code, reason: exitReason }));
  const stop = async (code: number, reason: string) => {
    if (stopping) return;
    stopping = true;
    exitReason = reason;
    stopRecovering();
    stopMachines();
    log.info('stopping', { code, reason });
    server.close();
    fs.rmSync(socketPath, { force: true });
    cancelAllClones();
    abortLensRuns();
    // Terminals carry on in their holders. A chat's agent cannot, so it ends
    // here and resumes from its conversation when ouid is back.
    rememberLiveChats();
    flushCards();
    detachAllPtys();
    chatHost.killAll();
    await cleanupIpc();
    closeDatabase();
    process.exit(code);
  };
  onStop(async (how) => {
    if (how === 'shutdown') endAllPtys();
    // launchd starts ouid again only after a failed exit.
    if (how !== 'restart') return stop(0, `asked to ${how}`);
    if (!(await drainChats())) return;
    await stop(RESTART_EXIT, 'asked to restart');
  });
  // One a test starts on its own, those on its stand-in machines included, but stopped by a signal as a user's is.
  const testOwner = process.env.OUIJIT_E2E === '1' ? Number(process.env.OUIJIT_E2E_OWNER) : 0;
  const parent = options.exitWith || testOwner;
  if (parent) {
    setInterval(() => {
      try {
        process.kill(parent, 0);
      } catch {
        endAllPtys();
        void stop(0, `the process it lives with, ${parent}, is gone`);
      }
    }, 500).unref();
  }
  setOwner(options.appResources);
  watchOwner(
    server,
    (reason) => {
      endAllPtys();
      removeServer(options.userData);
      void stop(0, reason);
    },
    process.env.OUIJIT_E2E === '1' && process.env.OUIJIT_RETIRE_IDLE_MS
      ? Number(process.env.OUIJIT_RETIRE_IDLE_MS)
      : undefined,
  );
  stopOuid = (reason) => {
    if (options.exitWith) endAllPtys();
    void stop(0, reason);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => stopOuid(`received ${signal}`));
  }
}

let exitReason = 'unknown: nothing in ouid asked to exit';

let stopOuid: (reason: string) => void = (reason) => {
  process.stderr.write(`ouid exiting before it started: ${reason}\n`);
  process.exit(0);
};

/** Stop as a signal stops it, terminals left running, for a reason the log records. */
export function stopOuidFor(reason: string): void {
  stopOuid(reason);
}

function stateFile(): string {
  return path.join(getOuidDir(), 'state.json');
}

/** The API's port, so terminals still running from before a restart still reach it at the URL they were given. */
function previousApiPort(): number {
  try {
    const port = (JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as { apiPort?: number }).apiPort;
    return typeof port === 'number' ? port : 0;
  } catch {
    return 0;
  }
}

function rememberApiPort(apiPort: number): void {
  fs.writeFileSync(stateFile(), JSON.stringify({ apiPort }), { mode: 0o600 });
}

/**
 * `ouid --bridge`: connect stdin and stdout to this machine's ouid, starting
 * it first if it is not running. A local ouid reaches a remote one this way,
 * over SSH.
 */
export async function runBridge(options: Omit<OuidOptions, 'version'>, start: () => void): Promise<void> {
  configure(options);
  const socketPath = getOuidSocketPath();
  if (!(await ouidRunning())) {
    start();
    const deadline = Date.now() + 20_000;
    while (!(await ouidRunning())) {
      if (Date.now() > deadline) throw new Error('ouid did not start');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  // ssh sets this only for a connection that forwards the user's agent.
  const agent = process.env.SSH_AUTH_SOCK;
  if (agent) {
    await connectOuid()
      .then((connection) => connection.invoke('ouid:agent-socket', [agent]).finally(() => connection.close()))
      .catch(() => undefined);
  }
  const socket = net.connect(socketPath);
  socket.write(encode({ auth: ensureSecret() }));
  process.stdin.pipe(socket);
  socket.pipe(process.stdout);
  socket.on('close', () => process.exit(0));
  process.stdin.on('end', () => socket.end());
}
