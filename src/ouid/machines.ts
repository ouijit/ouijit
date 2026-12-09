/**
 * Other machines, reached over SSH. Each runs an ouid of its own, which this
 * one starts there and talks to through `ouid --bridge` on the far end of an
 * `ssh -T`. Their projects, terminals and chats join this ouid's, so a window
 * shows them all and every call about one goes to the machine it is on.
 *
 * A remote path travels as `ssh://<host><path>`; ids are random enough to be
 * unique across machines, so they keep their own and are routed by which
 * machine has reported them.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { invoke, pushRaw, send } from '../ipc/helpers';
import { getGlobalSetting } from '../db';
import { getLogger } from '../logger';
import { connect, type Connection } from './wire';
import { sendRelayed, type RelayRequest } from './linearRelay';
import { koffiFor, localTarget, nodeFor, nonoFor, parseTarget, targetName, type Target } from './runtimes';
import type { ServeOptions } from './server';
import type { ForwardedAnswer, ForwardedCall, MachineInfo, MachineStatus } from '../types';

const machineLog = getLogger().scope('ouid:machines');

export const MACHINES_KEY = 'machines:enabled';
const SCHEME = 'ssh://';
const RETRY_MS = [2_000, 5_000, 15_000, 60_000];

/** Calls whose answer is a list across every machine. */
const MERGED = new Set([
  'get-projects',
  'refresh-projects',
  'pty:get-active-sessions',
  'chat:list-live',
  'card:states',
  'decisions:list',
]);

/** Pushes about the machine itself, which a window shows only for the machine it runs on. */
const MACHINE_OWN = new Set(['machines:changed', 'homeChat:changed', 'capture:shoot']);

interface Machine {
  host: string;
  status: MachineStatus;
  detail?: string;
  warning?: string;
  connection: Connection | null;
  child: ChildProcess | null;
  /** This machine's paths that a local caller names with `ssh://host` in front. */
  roots: string[];
  ids: Set<string>;
  retry: number;
  timer: ReturnType<typeof setTimeout> | null;
  wanted: boolean;
}

const machines = new Map<string, Machine>();

/** Where this build keeps what another machine's ouid is made from. */
export interface Payload {
  version: string;
  ouid: string;
  cli: string;
  /** Holding better-sqlite3, with every system's prebuilt binary, and koffi with this system's. */
  modules: string;
  /** This system's holder and nono, and under `remote/<target>/` holders built for others. */
  bin: string;
  /** The holder's source, compiled on a machine this build has no holder for. */
  holderSource: string | null;
}

let payload: Payload | null = null;

export function setMachinePayload(value: Payload): void {
  payload = value;
}

/**
 * The files beside a plain-Node ouid bundle, found the way it finds them
 * itself: native modules in the nearest `node_modules`, the holder in a `bin/`
 * here, in the checkout's `resources/` or beside the app, the CLI under `cli/`
 * or `dist-cli/`.
 */
export function payloadBeside(bundleDir: string, version: string): Payload | undefined {
  let root: string | undefined;
  for (let dir = bundleDir; dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'node_modules', 'better-sqlite3'))) {
      root = dir;
      break;
    }
  }
  // In the app bundle, `bin/` sits beside the app's own directory.
  const bin = [bundleDir, root && path.join(root, 'resources'), root && path.dirname(root)]
    .map((dir) => dir && path.join(dir, 'bin'))
    .find((dir): dir is string => !!dir && fs.existsSync(path.join(dir, 'ouijit-holder')));
  const cli = [bundleDir, root]
    .flatMap((dir) => (dir ? ['cli', 'dist-cli'].map((name) => path.join(dir, name, 'ouijit.js')) : []))
    .find((file) => fs.existsSync(file));
  const ouid = path.join(bundleDir, 'ouid.cjs');
  if (!root || !bin || !cli || !fs.existsSync(ouid)) return undefined;
  const holderSource = path.join(bundleDir, 'holder.c');
  return {
    version,
    ouid,
    cli,
    modules: path.join(root, 'node_modules'),
    bin,
    holderSource: fs.existsSync(holderSource) ? holderSource : null,
  };
}

// ── Paths ───────────────────────────────────────────────────────────────

export function remotePath(host: string, local: string): string {
  return `${SCHEME}${host}${local}`;
}

/** A path, or a key built around one, as opposed to text that happens to begin with one. */
function mapStrings(value: unknown, fn: (text: string) => string): unknown {
  if (typeof value === 'string') return /\s/.test(value) ? value : fn(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, fn));
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, fn)]));
  }
  return value;
}

function anyString(value: unknown, test: (text: string) => boolean): boolean {
  if (typeof value === 'string') return test(value);
  if (Array.isArray(value)) return value.some((item) => anyString(item, test));
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    return Object.values(value).some((item) => anyString(item, test));
  }
  return false;
}

/** What a remote machine sends, with its paths named as this one names them. */
export function toLocal(machine: Pick<Machine, 'host' | 'roots'>, value: unknown): unknown {
  return mapStrings(value, (text) =>
    machine.roots.some((root) => text === root || text.startsWith(`${root}/`)) ? remotePath(machine.host, text) : text,
  );
}

/** What this machine sends to a remote one, with its `ssh://` paths made plain, in keys that hold one too. */
export function toRemote(host: string, value: unknown): unknown {
  const prefix = `${SCHEME}${host}/`;
  return mapStrings(value, (text) => text.replaceAll(prefix, '/'));
}

// ── SSH ─────────────────────────────────────────────────────────────────

/** Host aliases from ~/.ssh/config and the files it includes, wildcards left out. */
export function sshHosts(configFile = path.join(os.homedir(), '.ssh', 'config')): string[] {
  const hosts = new Set<string>();
  const seen = new Set<string>();
  const read = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return;
    }
    for (const raw of text.split('\n')) {
      const [keyword, ...rest] = raw.trim().split(/\s+/);
      if (!keyword || keyword.startsWith('#')) continue;
      if (keyword.toLowerCase() === 'host') {
        for (const name of rest) if (!/[*?!]/.test(name)) hosts.add(name);
      } else if (keyword.toLowerCase() === 'include') {
        for (const pattern of rest) {
          const full = path.resolve(path.join(os.homedir(), '.ssh'), pattern.replace(/^~(?=\/)/, os.homedir()));
          for (const match of globFiles(full)) read(match);
        }
      }
    }
  };
  read(configFile);
  return [...hosts];
}

function globFiles(pattern: string): string[] {
  if (!/[*?]/.test(pattern)) return [pattern];
  const dir = path.dirname(pattern);
  const re = new RegExp(
    `^${path
      .basename(pattern)
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => re.test(name))
      .sort()
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/** `ssh`, or what `OUIJIT_SSH` names in its place, as the tests' local stand-in does. */
function ssh(host: string, command: string, stdio: 'pipe' | 'ignore' = 'pipe'): ChildProcess {
  const program = process.env.OUIJIT_SSH || 'ssh';
  return spawn(program, ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', host, command], {
    stdio: ['pipe', 'pipe', stdio === 'pipe' ? 'pipe' : 'ignore'],
  });
}

function sshRun(host: string, command: string, input?: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = ssh(host, command);
    let out = '';
    let err = '';
    child.stdout?.on('data', (chunk) => (out += String(chunk)));
    child.stderr?.on('data', (chunk) => (err += String(chunk)));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(Object.assign(new Error(err.trim() || `ssh exited ${code}`), { code })),
    );
    if (input) input.pipe(child.stdin!);
    else child.stdin?.end();
  });
}

const REMOTE_DIR = '.ouijit/ouid';

/** Run as POSIX sh whatever the login shell there is. */
function posix(script: string): string {
  return `sh -c ${shellQuote(script)}`;
}

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

const PROBE = `
echo "system=$(uname -s) $(uname -m)"
if ldd --version 2>&1 | grep -qi musl; then echo libc=musl; else echo libc=glibc; fi
echo "installed=$(cat ~/${REMOTE_DIR}/version 2>/dev/null) $(cat ~/${REMOTE_DIR}/runtime 2>/dev/null)"
n=$(command -v node 2>/dev/null) && echo "node=$n" && echo "nodeVersion=$("$n" -v 2>/dev/null)"
true`;

/** How the install says the machine cannot build the holder. */
const UNBUILDABLE = 3;

/** better-sqlite3's floor; a machine with less, or none, is given Node with ouid. */
const NODE_MAJOR = 22;

async function probe(host: string): Promise<Record<string, string>> {
  const out = await sshRun(host, posix(PROBE));
  return Object.fromEntries(
    out.split('\n').flatMap((line) => {
      const at = line.indexOf('=');
      return at > 0 ? [[line.slice(0, at), line.slice(at + 1).trim()]] : [];
    }),
  );
}

/** A holder built for the target: this system's own, or one built for another and kept under `remote/`. */
function holderFor(from: Payload, target: Target): string | null {
  const own = path.join(from.bin, 'ouijit-holder');
  const local = localTarget();
  if (target.os === local.os && !target.musl) {
    const archs = process.platform === 'darwin' ? execFileSync('lipo', ['-archs', own], { encoding: 'utf8' }) : '';
    const wanted = target.arch === 'x64' ? 'x86_64' : 'arm64';
    if (target.arch === local.arch || archs.split(/\s+/).includes(wanted)) return own;
  }
  // Built static, so one serves glibc and musl alike.
  const built = path.join(from.bin, 'remote', `${target.os}-${target.arch}`, 'ouijit-holder');
  return fs.existsSync(built) ? built : null;
}

function nonoVersion(binary: string): string | null {
  try {
    return /(\d+\.\d+\.\d+)/.exec(execFileSync(binary, ['--version'], { encoding: 'utf8' }))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The files ouid runs from there, linked into `stage` under the names they take. */
async function stage(from: Payload, target: Target, shipNode: boolean, stageDir: string): Promise<void> {
  const link = (source: string, name: string) => {
    fs.mkdirSync(path.dirname(path.join(stageDir, name)), { recursive: true });
    fs.symlinkSync(source, path.join(stageDir, name));
  };
  const same = targetName(target) === targetName(localTarget());
  link(from.ouid, 'ouid.cjs');
  link(from.cli, 'cli/ouijit.js');
  link(path.join(from.modules, 'better-sqlite3'), 'node_modules/better-sqlite3');
  link(path.join(from.modules, 'koffi'), 'node_modules/koffi');
  const koffiNative = `@koromix/koffi-${target.os}-${target.arch}`;
  const koffiVersion = (
    JSON.parse(fs.readFileSync(path.join(from.modules, 'koffi', 'package.json'), 'utf8')) as { version: string }
  ).version;
  const ownKoffi = path.join(from.modules, koffiNative);
  link(fs.existsSync(ownKoffi) ? ownKoffi : await koffiFor(target, koffiVersion), `node_modules/${koffiNative}`);
  const holder = holderFor(from, target);
  if (holder) link(holder, 'bin/ouijit-holder');
  else if (from.holderSource) link(from.holderSource, 'src/holder.c');
  else throw new Error(`No terminal holder for ${targetName(target)}`);
  const ownNono = path.join(from.bin, 'nono');
  const version = fs.existsSync(ownNono) ? nonoVersion(ownNono) : null;
  const nono = same ? (version ? ownNono : null) : version ? await nonoFor(target, version).catch(() => null) : null;
  if (nono) link(nono, 'bin/nono');
  if (shipNode) link(await nodeFor(target), 'node/bin/node');
}

/**
 * Put this build's ouid on the machine unless it already has it, made for the
 * machine's own system: what this one cannot give it from its own files is
 * fetched for it.
 */
async function install(machine: Machine): Promise<void> {
  if (!payload) throw new Error('No ouid build to install');
  const facts = await probe(machine.host);
  const target = parseTarget(facts.system ?? '', facts.libc ?? '');
  if (!target) {
    machine.status = 'unsupported';
    machine.detail = `${facts.system || 'An unknown system'} is not one Ouijit runs on`;
    throw new Error(machine.detail);
  }
  const nodeMajor = Number(/^v(\d+)/.exec(facts.nodeVersion ?? '')?.[1] ?? 0);
  const remoteNode = facts.node && nodeMajor >= NODE_MAJOR ? facts.node : null;
  // Which Node it runs on is part of what is installed: one that changes there means installing again.
  const runtime = remoteNode ?? 'shipped';
  if (facts.installed === `${payload.version} ${runtime}`) return;
  machine.status = 'installing';
  announce();
  machineLog.info('installing ouid', { host: machine.host, version: payload.version, target: targetName(target) });
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-install-'));
  try {
    await stage(payload, target, !remoteNode, stageDir);
    // better-sqlite3 ships SQLite's sources beside its binaries.
    const skip = ['deps', 'src', 'build'].map((dir) => `--exclude=./node_modules/better-sqlite3/${dir}`);
    // COPYFILE_DISABLE: macOS's tar would otherwise add a `._` file of metadata beside each.
    const tar = spawn('tar', ['-czhf', '-', ...skip, '-C', stageDir, '.'], {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    const node = remoteNode ? shellQuote(remoteNode) : '"$here/node/bin/node"';
    await sshRun(
      machine.host,
      posix(`set -e
t="$HOME/${REMOTE_DIR}"
rm -rf "$t.next"; mkdir -p "$t.next"; tar -xzf - -C "$t.next"; cd "$t.next"
if [ -f src/holder.c ]; then
  mkdir -p bin
  libs=; [ "$(uname -s)" = Linux ] && libs=-lutil
  cc -O2 -o bin/ouijit-holder src/holder.c $libs 2>/dev/null || { echo "It has no C compiler to build Ouijit's terminal holder with" >&2; exit ${UNBUILDABLE}; }
fi
cat > ouid <<'LAUNCH'
#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
exec ${node} "$here/ouid.cjs" "$@"
LAUNCH
chmod 755 ouid
printf %s ${shellQuote(payload.version)} > version
printf %s ${shellQuote(runtime)} > runtime
rm -rf "$t.old"; [ ! -d "$t" ] || mv "$t" "$t.old"; mv "$t.next" "$t"; rm -rf "$t.old"`),
      tar.stdout!,
    ).catch((error: Error & { code?: number }) => {
      if (error.code === UNBUILDABLE) {
        machine.status = 'unsupported';
        machine.detail = error.message;
      }
      throw error;
    });
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

/**
 * On Linux a user's processes end with their last login unless the user
 * lingers; ouid asks for that itself, and says what to run where it may not.
 */
async function keepAfterLogout(machine: Machine): Promise<void> {
  const refused = await sshRun(
    machine.host,
    posix(`command -v loginctl >/dev/null 2>&1 || exit 0
u=$(id -un)
[ "$(loginctl show-user "$u" --property=Linger --value 2>/dev/null)" = yes ] && exit 0
loginctl enable-linger "$u" >/dev/null 2>&1 && exit 0
echo "$u"`),
  ).catch(() => '');
  const user = refused.trim();
  machine.warning = user
    ? `Its terminals end when you log out of ${machine.host}. To keep them, run sudo loginctl enable-linger ${user} there.`
    : undefined;
}

// ── Connections ─────────────────────────────────────────────────────────

function learnIds(machine: Machine, value: unknown): void {
  const visit = (item: unknown) => {
    if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === 'object') {
      const record = item as { ptyId?: unknown; sessionId?: unknown; id?: unknown; info?: unknown };
      for (const id of [record.ptyId, record.sessionId, record.id]) if (typeof id === 'string') machine.ids.add(id);
      if (record.info) visit(record.info);
    }
  };
  visit(value);
}

async function open(machine: Machine): Promise<void> {
  machine.status = 'connecting';
  machine.detail = undefined;
  await install(machine);
  await keepAfterLogout(machine);
  const child = ssh(machine.host, posix(`exec "$HOME/${REMOTE_DIR}/ouid" --bridge`));
  machine.child = child;
  let stderr = '';
  child.stderr?.on('data', (chunk) => (stderr = (stderr + String(chunk)).slice(-2000)));
  const ended = new Promise<never>((_, reject) =>
    child.once('exit', (code) => reject(new Error(stderr.trim().split('\n').pop() || `ssh exited ${code}`))),
  );
  ended.catch(() => undefined);
  machine.status = 'connecting';
  // The far end may have to start its ouid first.
  const connection = await Promise.race([connect(child.stdout!, child.stdin!, { timeoutMs: 60_000 }), ended]);
  machine.connection = connection;
  connection.onClose(() => {
    if (machine.connection !== connection) return;
    machine.connection = null;
    machine.status = 'offline';
    announce();
    schedule(machine);
  });
  connection.onPush((channel, args) => {
    if (channel === 'linear:relay') return void relayLinear(machine, args[0] as RelayRequest);
    if (MACHINE_OWN.has(channel)) return;
    const id = /^pty:(?:data|exit):(.+)$/.exec(channel)?.[1] ?? (channel === 'chat:event' ? args[0] : undefined);
    if (typeof id === 'string') machine.ids.add(id);
    if (channel.startsWith('pty:data:')) return pushRaw(channel, args);
    pushRaw(channel, toLocal(machine, withLocalRequestId(machine.host, args)) as unknown[]);
  });
  machine.roots = (await connection.invoke('ouid:roots', [])) as string[];
  for (const channel of ['pty:get-active-sessions', 'chat:list-live']) {
    learnIds(machine, await connection.invoke(channel, []));
  }
  machine.status = 'connected';
  machine.retry = 0;
  machineLog.info('connected', { host: machine.host, pid: connection.hello.pid });
  if (payload && connection.hello.version !== payload.version) {
    // Installed anew, but the ouid still running there is the one before; reconnecting starts this one.
    await connection.invoke('ouid:restart', []).catch(() => undefined);
  }
  announce();
}

async function relayLinear(machine: Machine, request: RelayRequest): Promise<void> {
  const project = request.project ? remotePath(machine.host, request.project) : undefined;
  const answer = await sendRelayed(project, request.body);
  await machine.connection?.invoke('linear:relay-answer', [request.id, answer]).catch(() => undefined);
}

function schedule(machine: Machine): void {
  if (!machine.wanted || machine.timer) return;
  const delay = RETRY_MS[Math.min(machine.retry++, RETRY_MS.length - 1)];
  machine.timer = setTimeout(() => {
    machine.timer = null;
    void start(machine);
  }, delay);
  machine.timer.unref?.();
}

async function start(machine: Machine): Promise<void> {
  try {
    await open(machine);
  } catch (error) {
    machine.connection?.close();
    machine.connection = null;
    machine.child?.kill();
    machine.child = null;
    if (machine.status !== 'unsupported') {
      machine.status = 'offline';
      machine.detail = error instanceof Error ? error.message : String(error);
      schedule(machine);
    }
    machineLog.warn('could not connect', { host: machine.host, detail: machine.detail });
    announce();
  }
}

function drop(machine: Machine): void {
  machine.wanted = false;
  if (machine.timer) clearTimeout(machine.timer);
  machine.connection?.close();
  machine.child?.kill();
  machines.delete(machine.host);
}

function announce(): void {
  pushRaw('machines:changed', [machineList()]);
}

export function machineList(): MachineInfo[] {
  const enabled = new Set(machines.keys());
  return [...new Set([...sshHosts(), ...enabled])].map((host) => {
    const machine = machines.get(host);
    return {
      host,
      enabled: enabled.has(host),
      status: machine?.status ?? null,
      detail: machine?.detail,
      warning: machine?.warning,
    };
  });
}

/** Connect to the machines the setting names, and let go of the rest. */
export async function syncMachines(): Promise<void> {
  let wanted: string[] = [];
  try {
    wanted = JSON.parse((await getGlobalSetting(MACHINES_KEY)) || '[]') as string[];
  } catch {
    wanted = [];
  }
  for (const machine of [...machines.values()]) if (!wanted.includes(machine.host)) drop(machine);
  for (const host of wanted) {
    if (machines.has(host)) continue;
    const machine: Machine = {
      host,
      status: 'connecting',
      connection: null,
      child: null,
      roots: [],
      ids: new Set(),
      retry: 0,
      timer: null,
      wanted: true,
    };
    machines.set(host, machine);
    void start(machine);
  }
  announce();
}

export function stopMachines(): void {
  for (const machine of [...machines.values()]) drop(machine);
}

// ── Routing ─────────────────────────────────────────────────────────────

/**
 * A remote CLI's request for the window carries that ouid's own counter, which
 * this one's could repeat, so it travels here as `request:<host>:<n>` and the
 * window's answer goes back under the number.
 */
function withLocalRequestId(host: string, args: unknown[]): unknown[] {
  const [first, ...rest] = args;
  if (first && typeof first === 'object' && typeof (first as { requestId?: unknown }).requestId === 'number') {
    const op = first as { requestId: number };
    return [{ ...op, requestId: `request:${host}:${op.requestId}` }, ...rest];
  }
  return args;
}

function remoteRequest(args: unknown[]): { machine: Machine; args: unknown[] } | null {
  const [first, ...rest] = args;
  const match = typeof first === 'string' ? /^request:(.+):(\d+)$/.exec(first) : null;
  const machine = match && machines.get(match[1]);
  return machine ? { machine, args: [Number(match[2]), ...rest] } : null;
}

function owner(args: unknown[]): Machine | null {
  const [first] = args;
  return (typeof first === 'string' ? machineOf(first) : null) ?? machineNamed(args);
}

function machineOf(id: string): Machine | null {
  for (const machine of machines.values()) if (machine.ids.has(id)) return machine;
  return null;
}

/** The machine whose path any of `values` names, or whose session one of the strings among them is. */
export function machineNamed(values: unknown[]): Machine | null {
  for (const machine of machines.values()) {
    const prefix = `${SCHEME}${machine.host}/`;
    if (anyString(values, (text) => text.startsWith(prefix))) return machine;
  }
  for (const value of values) {
    const machine = typeof value === 'string' ? machineOf(value) : null;
    if (machine) return machine;
  }
  return null;
}

async function remoteCall(machine: Machine, channel: string, args: unknown[]): Promise<unknown> {
  if (!machine.connection) throw new Error(`${machine.host} is not connected`);
  const result = await machine.connection.invoke(channel, toRemote(machine.host, args) as unknown[]);
  learnIds(machine, result);
  // A terminal's saved output goes to it as it was printed.
  if (channel === 'pty:reconnect') return result;
  return toLocal(machine, result);
}

/** An API call answered by the machine it is about, with the host's authority there. */
export async function forwardApi(machine: Machine, call: ForwardedCall): Promise<ForwardedAnswer> {
  if (!machine.connection) return { status: 503, data: { error: `${machine.host} is not connected` } };
  const answer = (await remoteCall(machine, 'ouid:api', [call])) as ForwardedAnswer;
  learnIds(machine, (answer.data as { data?: unknown } | null)?.data);
  return answer;
}

/** What each connected machine lists for the same call. */
export async function listAcrossMachines(call: ForwardedCall): Promise<unknown[]> {
  const lists = await Promise.all(
    [...machines.values()].map(async (machine) => {
      if (!machine.connection) return [];
      try {
        const answer = await forwardApi(machine, call);
        const data = (answer.data as { data?: unknown } | null)?.data;
        return answer.status === 200 && Array.isArray(data) ? data : [];
      } catch (error) {
        machineLog.warn('listing failed', { host: machine.host, error: String(error) });
        return [];
      }
    }),
  );
  return lists.flat();
}

function merge(local: unknown, remote: unknown): unknown {
  if (Array.isArray(local) && Array.isArray(remote)) return [...local, ...remote];
  if (local && remote && typeof local === 'object' && typeof remote === 'object') return { ...local, ...remote };
  return local;
}

/** Kept here whatever project they name: a key stays on the machine it was given to. */
const KEPT_HERE = new Set(['linear:set-credential']);

export async function routeCall(channel: string, args: unknown[]): Promise<unknown> {
  if (KEPT_HERE.has(channel)) return invoke(channel, args);
  const request = remoteRequest(args);
  if (request) return remoteCall(request.machine, channel, request.args);
  const machine = owner(args);
  if (machine) return remoteCall(machine, channel, args);
  const local = await invoke(channel, args);
  if (!MERGED.has(channel)) return local;
  let merged = local;
  for (const remote of machines.values()) {
    if (!remote.connection) continue;
    try {
      merged = merge(merged, await remoteCall(remote, channel, args));
    } catch (error) {
      machineLog.warn('merge failed', { host: remote.host, channel, error: String(error) });
    }
  }
  return merged;
}

export function routeSend(channel: string, args: unknown[]): void {
  const machine = owner(args);
  const raw = channel === 'pty:write';
  if (machine?.connection) machine.connection.send(channel, raw ? args : (toRemote(machine.host, args) as unknown[]));
  else send(channel, args);
}

export function machineRoutes(): Pick<ServeOptions, 'route' | 'sendRoute'> {
  return { route: routeCall, sendRoute: routeSend };
}
