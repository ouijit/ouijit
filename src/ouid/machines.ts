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

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { invoke, pushRaw, send } from '../ipc/helpers';
import { getGlobalSetting } from '../db';
import { getLogger } from '../logger';
import { connect, type Connection } from './wire';
import type { ServeOptions } from './server';
import type { MachineInfo, MachineStatus } from '../types';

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

/** The files another machine's ouid runs from, each kept at `name` under the install. */
export interface Payload {
  version: string;
  entries: { dir: string; name: string }[];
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
  const resources = [bundleDir, root && path.join(root, 'resources'), root && path.dirname(root)].find(
    (dir): dir is string => !!dir && fs.existsSync(path.join(dir, 'bin', 'ouijit-holder')),
  );
  const cli = [bundleDir, root]
    .flatMap((dir) => (dir ? ['cli', 'dist-cli'].map((name) => ({ dir, name: `${name}/ouijit.js` })) : []))
    .find(({ dir, name }) => fs.existsSync(path.join(dir, name)));
  if (!root || !resources || !cli || !fs.existsSync(path.join(bundleDir, 'ouid.cjs'))) return undefined;
  const modules = ['better-sqlite3', 'koffi', `@koromix/koffi-${process.platform}-${process.arch}`]
    .map((name) => `node_modules/${name}`)
    .filter((name) => fs.existsSync(path.join(root, name)));
  const bins = ['bin/ouijit-holder', 'bin/nono'].filter((name) => fs.existsSync(path.join(resources, name)));
  return {
    version,
    entries: [
      { dir: bundleDir, name: 'ouid.cjs' },
      ...modules.map((name) => ({ dir: root, name })),
      ...bins.map((name) => ({ dir: resources, name })),
      cli,
    ],
  };
}

// ── Paths ───────────────────────────────────────────────────────────────

export function remotePath(host: string, local: string): string {
  return `${SCHEME}${host}${local}`;
}

function mapStrings(value: unknown, fn: (text: string) => string): unknown {
  if (typeof value === 'string') return fn(value);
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

/** What this machine sends to a remote one, with its `ssh://` paths made plain. */
export function toRemote(host: string, value: unknown): unknown {
  const prefix = `${SCHEME}${host}`;
  return mapStrings(value, (text) => (text.startsWith(`${prefix}/`) ? text.slice(prefix.length) : text));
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
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim() || `ssh exited ${code}`))));
    if (input) input.pipe(child.stdin!);
    else child.stdin?.end();
  });
}

const REMOTE_DIR = '.ouijit/ouid';

function localPlatform(): string {
  return `${os.type()} ${os.arch() === 'x64' ? 'x86_64' : os.arch()}`;
}

/**
 * Put this build's ouid on the machine unless it already has it. Its native
 * modules are this machine's own, so only a machine of the same system and
 * architecture can take them.
 */
async function install(machine: Machine): Promise<void> {
  if (!payload) throw new Error('No ouid build to install');
  const probe = await sshRun(
    machine.host,
    `uname -sm; cat ~/${REMOTE_DIR}/version 2>/dev/null || echo; command -v node || echo`,
  );
  const [platform = '', version = '', node = ''] = probe.split('\n').map((line) => line.trim());
  const remote = platform.replace('aarch64', 'arm64');
  if (remote !== localPlatform()) {
    machine.status = 'unsupported';
    machine.detail = `${remote || 'unknown system'}; this build runs on ${localPlatform()}`;
    throw new Error(machine.detail);
  }
  if (!node) {
    machine.status = 'unsupported';
    machine.detail = 'Node.js is not on its PATH';
    throw new Error(machine.detail);
  }
  if (version === payload.version) return;
  machine.status = 'installing';
  machineLog.info('installing ouid', { host: machine.host, version: payload.version });
  const files = payload.entries.flatMap(({ dir, name }) => ['-C', dir, name]);
  // better-sqlite3 ships SQLite's sources beside its binary.
  const skip = ['deps', 'src'].map((dir) => `--exclude=node_modules/better-sqlite3/${dir}`);
  const tar = spawn('tar', ['-czf', '-', ...skip, ...files], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const target = `~/${REMOTE_DIR}`;
  await sshRun(
    machine.host,
    `set -e; rm -rf ${target}.next; mkdir -p ${target}.next; tar -xzf - -C ${target}.next; ` +
      `printf %s '${payload.version}' > ${target}.next/version; rm -rf ${target}.old; ` +
      `[ ! -d ${target} ] || mv ${target} ${target}.old; mv ${target}.next ${target}; rm -rf ${target}.old`,
    tar.stdout!,
  );
}

// ── Connections ─────────────────────────────────────────────────────────

function learnIds(machine: Machine, value: unknown): void {
  const visit = (item: unknown) => {
    if (Array.isArray(item)) item.forEach(visit);
    else if (item && typeof item === 'object') {
      const record = item as { ptyId?: unknown; id?: unknown; info?: unknown };
      if (typeof record.ptyId === 'string') machine.ids.add(record.ptyId);
      if (typeof record.id === 'string') machine.ids.add(record.id);
      if (record.info) visit(record.info);
    }
  };
  visit(value);
}

async function open(machine: Machine): Promise<void> {
  machine.status = 'connecting';
  machine.detail = undefined;
  await install(machine);
  const child = ssh(machine.host, `exec node ~/${REMOTE_DIR}/ouid.cjs --bridge`);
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
    if (MACHINE_OWN.has(channel)) return;
    const id = /^pty:(?:data|exit):(.+)$/.exec(channel)?.[1] ?? (channel === 'chat:event' ? args[0] : undefined);
    if (typeof id === 'string') machine.ids.add(id);
    pushRaw(channel, toLocal(machine, withLocalRequestId(machine.host, args)) as unknown[]);
  });
  machine.roots = (await connection.invoke('ouid:roots', [])) as string[];
  for (const channel of ['pty:get-active-sessions', 'chat:list-live']) {
    learnIds(machine, await connection.invoke(channel, []));
  }
  machine.status = 'connected';
  machine.retry = 0;
  machineLog.info('connected', { host: machine.host, pid: connection.hello.pid });
  announce();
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
    return { host, enabled: enabled.has(host), status: machine?.status ?? null, detail: machine?.detail };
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
  for (const machine of machines.values()) {
    const prefix = `${SCHEME}${machine.host}/`;
    if (anyString(args, (text) => text.startsWith(prefix))) return machine;
  }
  const [first] = args;
  if (typeof first === 'string') {
    for (const machine of machines.values()) if (machine.ids.has(first)) return machine;
  }
  return null;
}

async function remoteCall(machine: Machine, channel: string, args: unknown[]): Promise<unknown> {
  if (!machine.connection) throw new Error(`${machine.host} is not connected`);
  const result = await machine.connection.invoke(channel, toRemote(machine.host, args) as unknown[]);
  learnIds(machine, result);
  return toLocal(machine, result);
}

function merge(local: unknown, remote: unknown): unknown {
  if (Array.isArray(local) && Array.isArray(remote)) return [...local, ...remote];
  if (local && remote && typeof local === 'object' && typeof remote === 'object') return { ...local, ...remote };
  return local;
}

export async function routeCall(channel: string, args: unknown[]): Promise<unknown> {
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
  if (machine?.connection) machine.connection.send(channel, toRemote(machine.host, args) as unknown[]);
  else send(channel, args);
}

export function machineRoutes(): Pick<ServeOptions, 'route' | 'sendRoute'> {
  return { route: routeCall, sendRoute: routeSend };
}
