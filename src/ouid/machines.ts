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
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { invoke, pushRaw, send } from '../ipc/helpers';
import { getGlobalSetting, setGlobalSetting } from '../db';
import { getOuidDir } from '../paths';
import { getLogger } from '../logger';
import type { TaskStatusChange } from '../taskEvents';
import { connect, GENERATION, type Connection, type Hello } from './wire';
import { compareVersions } from '../utils/semver';
import { installDecision, stampsFor } from './installs';
import { sendRelayed, type RelayRequest } from './linearRelay';
import { AGENT_LABEL, OUID_UNIT } from './hostSetup';
import { callEndingOlder, cardSessionsOfOlder } from './olderOuid';
import { cliFor, koffiFor, localTarget, nodeFor, nonoFor, parseTarget, targetName, type Target } from './runtimes';
import type { ServeOptions } from './server';
import { NAMED_AGENT_IDS } from '../agents/registry';
import type { FollowerNews } from '../chat/preferences';
import type {
  ForwardedAnswer,
  ForwardedCall,
  MachineAdding,
  MachineInfo,
  MachineRemoval,
  MachineOption,
  MachineStatus,
  ProjectIconResult,
  SshHost,
} from '../types';

const machineLog = getLogger().scope('ouid:machines');

const SCHEME = 'ssh://';

/** Calls whose answer is a list across every machine. */
const MERGED = new Set([
  'get-projects',
  'refresh-projects',
  'pty:get-active-sessions',
  'chat:list-live',
  'chat:list-cards',
  'card:states',
  'decisions:list',
  'automations:list',
  'clone:list',
]);

/** What another machine's tasks and chats do, for a Chat here that follows them. */
export const machineNews = new EventEmitter<{
  news: [FollowerNews];
  status: [TaskStatusChange];
  /** One of its Overview pushes, paths rewritten. */
  orchestration: [host: string, channel: string, args: unknown[]];
  linked: [MachineLink];
  unlinked: [host: string];
}>();

/** A connected machine, as the Overview reaches it. */
export interface MachineLink {
  host: string;
  name: string;
  /** Whether its Ouijit builds an Overview of its own. */
  overview: boolean;
  call: (channel: string, args: unknown[]) => Promise<unknown>;
}

function linkOf(machine: Machine, hello: Hello, connection: Connection): MachineLink {
  return {
    host: machine.host,
    name: configFor(machine.host).name || machine.host,
    overview: hello.invoke.includes('orchestration:watch'),
    call: async (channel, args) =>
      toLocal(machine, await connection.invoke(channel, toRemote(machine.host, args) as unknown[])),
  };
}

const links = new Map<string, MachineLink>();

export function machineLinks(): MachineLink[] {
  return [...links.values()];
}

/** Pushes about the machine itself, which a window shows only for the machine it runs on. */
/** Its image would be kept on the machine, where this app's icon scheme cannot read it. */
export const MACHINE_PROJECT_ICON = {
  success: false,
  problem: 'machine',
  error: 'A project on a machine shows its initials on its color',
} as const satisfies ProjectIconResult;

const MACHINE_OWN = new Set(['machines:changed', 'homeChat:changed', 'capture:shoot', 'power:changed']);

/** Where this build keeps what another machine's ouid is made from. */
export interface Payload {
  version: string;
  ouid: string;
  /** What the `ouijit` command is made from for a system this build has none for. */
  cliBlob: string;
  /** Holding better-sqlite3, with every system's prebuilt binary, and koffi with this system's. */
  modules: string;
  /** This system's holder, nono and `ouijit` command, and under `remote/<target>/` holders built for others. */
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
 * here, in the checkout's `resources/` or beside the app, with the `ouijit`
 * command.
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
  const cliBlob = bin && path.join(bin, 'ouijit.blob');
  const ouid = path.join(bundleDir, 'ouid.cjs');
  if (!root || !bin || !cliBlob || !fs.existsSync(cliBlob) || !fs.existsSync(ouid)) return undefined;
  const holderSource = path.join(bundleDir, 'holder.c');
  return {
    version,
    ouid,
    cliBlob,
    modules: path.join(root, 'node_modules'),
    bin,
    holderSource: fs.existsSync(holderSource) ? holderSource : null,
  };
}

// ── Paths ───────────────────────────────────────────────────────────────

export function remotePath(host: string, local: string): string {
  return `${SCHEME}${host}${local}`;
}

/** Every path, and key built around one, in a value: a path may hold spaces, but text over several lines is never one. */
function mapStrings(value: unknown, fn: (text: string) => string): unknown {
  if (typeof value === 'string') return value.includes('\n') ? value : fn(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, fn));
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, fn)]));
  }
  return value;
}

/** What a person wrote, which may quote another machine's path without being about it. */
const WRITTEN = new Set(['text', 'body', 'prompt', 'name', 'description', 'title', 'note', 'message', 'query']);

function anyString(value: unknown, test: (text: string) => boolean): boolean {
  if (typeof value === 'string') return test(value);
  if (Array.isArray(value)) return value.some((item) => anyString(item, test));
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    return Object.entries(value).some(([key, item]) => !WRITTEN.has(key) && anyString(item, test));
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

interface SshBlock {
  patterns: string[];
  options: Map<string, string>;
}

/** The Host blocks of ~/.ssh/config and the files it includes, in the order ssh reads them. */
function sshBlocks(configFile: string): SshBlock[] {
  const blocks: SshBlock[] = [];
  const seen = new Set<string>();
  let current: SshBlock = { patterns: ['*'], options: new Map() };
  blocks.push(current);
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
      const [word, ...rest] = raw.trim().split(/\s+|=/).filter(Boolean);
      if (!word || word.startsWith('#')) continue;
      const keyword = word.toLowerCase();
      if (keyword === 'host') {
        current = { patterns: rest, options: new Map() };
        blocks.push(current);
      } else if (keyword === 'match') {
        current = { patterns: [], options: new Map() };
        blocks.push(current);
      } else if (keyword === 'include') {
        for (const pattern of rest) {
          const full = path.resolve(path.join(os.homedir(), '.ssh'), pattern.replace(/^~(?=\/)/, os.homedir()));
          for (const match of globFiles(full)) read(match);
        }
      } else if (!current.options.has(keyword) && rest.length) {
        current.options.set(keyword, rest.join(' '));
      }
    }
  };
  read(configFile);
  return blocks;
}

function globMatch(pattern: string, text: string): boolean {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${re}$`, 'i').test(text);
}

/** Whether ssh applies a Host block to `alias`: one pattern matches and no negated one does. */
function applies(block: SshBlock, alias: string): boolean {
  const negated = block.patterns.filter((p) => p.startsWith('!'));
  if (negated.some((p) => globMatch(p.slice(1), alias))) return false;
  return block.patterns.some((p) => !p.startsWith('!') && globMatch(p, alias));
}

/** Host aliases from ~/.ssh/config and the files it includes, wildcards left out. */
export function sshHosts(configFile = path.join(os.homedir(), '.ssh', 'config')): string[] {
  const hosts = new Set<string>();
  for (const block of sshBlocks(configFile)) {
    for (const name of block.patterns) if (!/[*?!]/.test(name)) hosts.add(name);
  }
  return [...hosts];
}

/** Each alias with the `user@hostname[:port]` ssh would reach it at, the first value for each option winning. */
export function sshHostTargets(configFile = path.join(os.homedir(), '.ssh', 'config')): SshHost[] {
  const blocks = sshBlocks(configFile);
  return sshHosts(configFile).map((host) => ({ host, target: resolveTarget(host, blocks) }));
}

function resolveTarget(alias: string, blocks: SshBlock[]): string {
  const option = (name: string) =>
    blocks.find((block) => applies(block, alias) && block.options.has(name))?.options.get(name);
  const port = option('port');
  return `${option('user') ?? os.userInfo().username}@${option('hostname')?.replace(/%h/g, alias) ?? alias}${port && port !== '22' ? `:${port}` : ''}`;
}

function sshConfigFile(): string {
  return path.join(os.homedir(), '.ssh', 'config');
}

/** Where a machine kept under `host` is reached: as ~/.ssh/config resolves an alias, or as typed. */
function targetOf(host: string, blocks: SshBlock[]): string {
  if (host.includes('@')) return host;
  const { dest, port } = destination(host);
  const resolved = resolveTarget(dest, blocks);
  return port ? `${resolved.replace(/:\d+$/, '')}:${port}` : resolved;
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

// ── Settings ────────────────────────────────────────────────────────────

export const MACHINES_KEY = 'machines';

interface MachineConfig {
  enabled: boolean;
  added: boolean;
  forwardAgent: boolean;
  startAtBoot: boolean;
  /** The identity of the ouid trusted there; another answering means the machine was rebuilt or replaced. */
  pin?: string;
  /** Its projects as last listed, shown while it is not connected. */
  projects?: unknown[];
  /** What it is called here, when given a name of its own. */
  name?: string;
  lastSeen?: number;
  /** Its system and sandbox as last reported, shown while it is not connected. */
  system?: string;
  sandbox?: string;
}

let configs: Record<string, MachineConfig> = {};

async function loadConfigs(): Promise<void> {
  try {
    configs = JSON.parse((await getGlobalSetting(MACHINES_KEY)) || '{}') as Record<string, MachineConfig>;
  } catch {
    configs = {};
  }
}

function configFor(host: string): MachineConfig {
  return configs[host] ?? { enabled: false, added: false, forwardAgent: false, startAtBoot: false };
}

async function updateConfig(host: string, patch: Partial<MachineConfig>): Promise<void> {
  configs[host] = { ...configFor(host), ...patch };
  await setGlobalSetting(MACHINES_KEY, JSON.stringify(configs));
}

/**
 * A machine typed in as `[user@]host[:port]`, by the name it is kept under,
 * or null for anything ssh could read as an option or that is not a host.
 */
export function parseMachineTarget(text: string): string | null {
  const trimmed = text
    .trim()
    .replace(/^ssh:\/\//, '')
    .replace(/\/+$/, '');
  return /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9_][A-Za-z0-9._-]*(?::\d{1,5})?$/.test(trimmed) ? trimmed : null;
}

function destination(host: string): { dest: string; port?: string } {
  const port = /:(\d{1,5})$/.exec(host)?.[1];
  return { dest: port ? host.slice(0, -(port.length + 1)) : host, port };
}

// ── SSH ─────────────────────────────────────────────────────────────────

/**
 * Where ssh keeps the one login every connection to a machine rides on. Unix
 * socket paths are short, so it is named by a hash of the host.
 */
function controlPath(host: string): string {
  return path.join(getOuidDir(), `ssh-${createHash('sha256').update(host).digest('hex').slice(0, 12)}`);
}

/** `ssh`, or what `OUIJIT_SSH` names in its place, as the tests' local stand-in does. */
function sshProgram(): string {
  return process.env.OUIJIT_SSH || 'ssh';
}

function sshArgs(host: string, options: string[]): string[] {
  const { dest, port } = destination(host);
  return ['-S', controlPath(host), ...options, ...(port ? ['-p', port] : []), dest];
}

/**
 * BatchMode: nothing here can answer a prompt, so a machine that wants a
 * password or a new host key fails at once, and says so, instead of hanging.
 */
function ssh(host: string, command: string, forwardAgent = false): ChildProcess {
  return spawn(
    sshProgram(),
    [
      ...sshArgs(host, [
        '-o',
        'ControlMaster=no',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=4',
        ...(forwardAgent ? ['-A'] : []),
        '-T',
      ]),
      command,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
}

class SshError extends Error {
  constructor(
    readonly stderr: string,
    readonly code: number | null,
  ) {
    super(stderr.trim().split('\n').pop() || `ssh exited ${code}`);
  }
}

function sshRun(host: string, command: string, input?: NodeJS.ReadableStream, machine?: Machine): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = ssh(host, command);
    machine?.procs.add(child);
    child.on('exit', () => machine?.procs.delete(child));
    let out = '';
    let err = '';
    child.stdout?.on('data', (chunk) => (out += String(chunk)));
    child.stderr?.on('data', (chunk) => (err += String(chunk)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new SshError(err, code))));
    if (input) input.pipe(child.stdin!);
    else child.stdin?.end();
  });
}

const LOGIN_NEEDED =
  /too many authentication failures|permission denied.*(?:publickey|keyboard-interactive|password)|host key verification failed|remote host identification has changed/i;

/** The command that logs in once, in a terminal where the user can answer ssh, for every later connection to use. */
export function machineLoginCommand(host: string): { command: string; cwd: string } {
  const args = sshArgs(host, ['-o', 'ControlMaster=auto', '-o', 'BatchMode=no', '-o', 'ControlPersist=600']);
  watchLogin(host);
  return {
    command: ['env', '-u', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE=never', sshProgram(), ...args, 'exit']
      .map(shellQuote)
      .join(' '),
    cwd: os.homedir(),
  };
}

const REMOTE_DIR = '.ouijit/ouid';

/** Run as POSIX sh whatever the login shell there is. */
function posix(script: string): string {
  return `sh -c ${shellQuote(script)}`;
}

function shellQuote(text: string): string {
  return /^[A-Za-z0-9_./=@:,+-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * What a login shell prints as it starts, as fish does from config.fish even
 * for a command, may not end its line; a newline of ours first keeps our own
 * first line whole.
 */
const OWN_LINE = 'echo';

const PROBE = `${OWN_LINE}
d="$HOME/${REMOTE_DIR}"
echo "system=$(uname -s) $(uname -m)"
if ldd --version 2>&1 | grep -qi musl; then echo libc=musl; else echo libc=glibc; echo "glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed 's/^glibc //')"; fi
echo "version=$(cat "$d/version" 2>/dev/null)"
echo "runtime=$(cat "$d/runtime" 2>/dev/null)"
echo "generation=$(cat "$d/generation" 2>/dev/null)"
echo "noSandbox=$(cat "$d/no-sandbox" 2>/dev/null)"
echo "nono=$("$d/bin/nono" --version 2>/dev/null | head -n 1)"
if [ -r /etc/os-release ]; then (. /etc/os-release; echo "os=$NAME $VERSION_ID"); elif command -v sw_vers >/dev/null 2>&1; then echo "os=macOS $(sw_vers -productVersion)"; fi
n=$(command -v node 2>/dev/null) && echo "node=$n" && echo "nodeVersion=$("$n" -v 2>/dev/null)"
true`;

/** How the install says the machine cannot build the holder. */
const UNBUILDABLE = 3;

/** better-sqlite3's floor; a machine with less, or none, is given Node with ouid. */
const NODE_MAJOR = 22;

/** The oldest glibc better-sqlite3's prebuilt Linux binaries load on. */
const GLIBC_FLOOR = '2.34';

type Facts = Record<string, string>;

async function probe(host: string, machine?: Machine): Promise<Facts> {
  const out = await sshRun(host, posix(PROBE), undefined, machine);
  return Object.fromEntries(
    out.split('\n').flatMap((line) => {
      const at = line.indexOf('=');
      return at > 0 ? [[line.slice(0, at), line.slice(at + 1).trim()]] : [];
    }),
  );
}

/** `Ubuntu 24.04, x86_64`, from what the probe found. */
function systemOf(facts: Facts): string | undefined {
  const arch = facts.system?.split(' ')[1]?.replace(/^aarch64$/, 'arm64');
  const name = facts.os || facts.system?.split(' ')[0];
  return name ? [name, arch].filter(Boolean).join(', ') : undefined;
}

function remoteNodeOf(facts: Facts): string | null {
  const major = Number(/^v(\d+)/.exec(facts.nodeVersion ?? '')?.[1] ?? 0);
  return facts.node && major >= NODE_MAJOR ? facts.node : null;
}

/**
 * A holder built for the target. The one under `remote/` comes first: it is
 * static, so it runs on any libc, where this system's own needs a glibc as
 * new as the one it was built against.
 */
function holderFor(from: Payload, target: Target): string | null {
  const built = path.join(from.bin, 'remote', `${target.os}-${target.arch}`, 'ouijit-holder');
  if (fs.existsSync(built)) return built;
  const own = path.join(from.bin, 'ouijit-holder');
  const local = localTarget();
  if (target.os !== local.os || target.musl) return null;
  const archs = process.platform === 'darwin' ? execFileSync('lipo', ['-archs', own], { encoding: 'utf8' }) : '';
  const wanted = target.arch === 'x64' ? 'x86_64' : 'arm64';
  return target.arch === local.arch || archs.split(/\s+/).includes(wanted) ? own : null;
}

function nonoVersion(binary: string): string | null {
  try {
    return /(\d+\.\d+\.\d+)/.exec(execFileSync(binary, ['--version'], { encoding: 'utf8' }))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** This build's nono, or the same version for another system, checked against its release's checksums. */
async function nonoTo(from: Payload, target: Target): Promise<string> {
  const own = path.join(from.bin, 'nono');
  const version = fs.existsSync(own) ? nonoVersion(own) : null;
  if (!version) throw new Error('this build has no nono to copy');
  return targetName(target) === targetName(localTarget()) ? own : nonoFor(target, version);
}

/**
 * The files ouid runs from there, linked into `stage` under the names they
 * take. Without a verified nono, a `no-sandbox` file says why, and the ouid
 * there refuses sandboxed launches with it.
 */
async function stage(from: Payload, target: Target, shipNode: boolean, stageDir: string): Promise<void> {
  const link = (source: string, name: string) => {
    fs.mkdirSync(path.dirname(path.join(stageDir, name)), { recursive: true });
    fs.symlinkSync(source, path.join(stageDir, name));
  };
  link(from.ouid, 'ouid.cjs');
  const cli = path.join(from.bin, 'ouijit');
  link(targetName(target) === targetName(localTarget()) ? cli : await cliFor(target, from.cliBlob), 'bin/ouijit');
  link(from.cliBlob, 'bin/ouijit.blob');
  link(path.join(from.modules, 'postject'), 'node_modules/postject');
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
  try {
    link(await nonoTo(from, target), 'bin/nono');
  } catch (error) {
    const reason = `No sandbox here: nono could not be verified (${error instanceof Error ? error.message : String(error)})`;
    fs.writeFileSync(path.join(stageDir, 'no-sandbox'), reason);
  }
  // The agents' sandbox profiles, the same on every system, or its first sandboxed session downloads them.
  const packs = path.join(from.bin, '..', 'share', 'nono');
  if (fs.existsSync(packs)) link(packs, 'share/nono');
  if (shipNode) link(await nodeFor(target), 'node/bin/node');
}

function installs(facts: Facts): string {
  return `Copies Ouijit ${payload?.version.split('+')[0] ?? ''} to ~/${REMOTE_DIR}${remoteNodeOf(facts) ? '' : ', with Node to run it'}.`;
}

/** Put this build's ouid on the machine, made for the machine's own system. Only ever on the user's say-so. */
async function install(machine: Machine, facts: Facts, target: Target, force = false): Promise<void> {
  if (!payload) throw new Error('No ouid build to install');
  const remoteNode = remoteNodeOf(facts);
  const stamps = stampsFor(payload.version, remoteNode ?? 'shipped');
  if (!force && installDecision(facts, stamps) === 'current') return;
  machine.status = 'installing';
  if (machine.adding) machine.adding = { step: 'installing' };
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
# Made on a computer that could not sign it for a Mac.
if [ "$(uname -s)" = Darwin ] && ! codesign -v bin/ouijit 2>/dev/null; then codesign --sign - --force bin/ouijit; fi
cat > ouid <<'LAUNCH'
#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
exec ${node} "$here/ouid.cjs" "$@"
LAUNCH
chmod 755 ouid
${Object.entries(stamps)
  .map(([name, value]) => `printf %s ${shellQuote(value)} > ${name}`)
  .join('\n')}
rm -rf "$t.old"; [ ! -d "$t" ] || mv "$t" "$t.old"; mv "$t.next" "$t"; rm -rf "$t.old"`),
      tar.stdout!,
      machine,
    ).catch((error: Error & { code?: number | null }) => {
      if (error.code === UNBUILDABLE) {
        machine.status = 'unsupported';
        machine.detail = error.message;
      }
      throw error;
    });
    machine.noSandbox = fs.existsSync(path.join(stageDir, 'no-sandbox'))
      ? fs.readFileSync(path.join(stageDir, 'no-sandbox'), 'utf8')
      : undefined;
    machine.sandbox = machine.noSandbox ? undefined : (nonoVersion(path.join(payload.bin, 'nono')) ?? undefined);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

// ── Connections ─────────────────────────────────────────────────────────

interface Machine {
  host: string;
  status: MachineStatus;
  detail?: string;
  connection: Connection | null;
  child: ChildProcess | null;
  /** This machine's paths that a local caller names with `ssh://host` in front. */
  roots: string[];
  ids: Set<string>;
  failures: number;
  loginFailures: number;
  timer: ReturnType<typeof setTimeout> | null;
  dialing: Promise<void> | null;
  version?: string;
  installs?: string;
  update?: { from: string; to: string };
  linger?: string;
  noSandbox?: string;
  /** Asked to restart onto what was installed, and not yet back. */
  updating: boolean;
  lingerTimer: ReturnType<typeof setInterval> | null;
  /** Being added, and not saved until its ouid answers. */
  adding?: MachineAdding;
  /** The name to save it under once added. */
  addingName?: string;
  /** ssh processes running for it, ended if the add is cancelled. */
  procs: Set<ChildProcess>;
  retryAt?: number;
  /** A fingerprint of the ouid answering, when it is not the one trusted. */
  answering?: string;
  agents?: MachineInfo['agents'];
  lingerChecked?: number;
  home?: string;
  system?: string;
  sandbox?: string;
  /** The news heard from the ouid running there now, by its run's `seq`. */
  news?: { from: string; seen: Set<number> };
}

const machines = new Map<string, Machine>();

const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 30_000;
/** A login does not come back by itself; asking ssh again sooner only adds to the server's failed attempts. */
const LOGIN_RETRY_MS = [120_000, 300_000, 600_000];
const LINGER_CHECK_MS = 60_000;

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

/** Dial the machine, unless a dial is under way. Only `consent`, the user's own click, installs or updates. */
function dial(machine: Machine, consent = false): Promise<void> {
  if (machine.connection) return Promise.resolve();
  machine.dialing ??= open(machine, consent)
    .catch((error: unknown) => failed(machine, error))
    .finally(() => {
      machine.dialing = null;
    });
  return machine.dialing;
}

/** Still the machine kept under its host: not cancelled, removed or turned off while a step ran. */
function current(machine: Machine): boolean {
  return machines.get(machine.host) === machine;
}

function fingerprint(id: string): string {
  const hash = createHash('sha256').update(id).digest('hex');
  return `${hash.slice(0, 4)}·${hash.slice(4, 8)}`;
}

function release(version: string): string {
  return version.split('+')[0];
}

const sizes = new Map<string, number>();

function bytesIn(file: string, skip: (file: string) => boolean): number {
  if (skip(file)) return 0;
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.size;
  return fs.readdirSync(file).reduce((sum, name) => sum + bytesIn(path.join(file, name), skip), 0);
}

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** Roughly what installing copies: the bundle, the CLI and the native modules, as on this machine. */
function payloadSize(from: Payload): string {
  const cached = sizes.get(from.ouid);
  if (cached !== undefined) return megabytes(cached);
  const skipped = ['deps', 'src', 'build'].map((dir) => path.join(from.modules, 'better-sqlite3', dir));
  const total = [
    from.ouid,
    path.join(from.bin, 'ouijit'),
    path.join(from.modules, 'better-sqlite3'),
    path.join(from.modules, 'koffi'),
  ]
    .map((file) => bytesIn(file, (f) => skipped.includes(f)))
    .reduce((a, b) => a + b, 0);
  sizes.set(from.ouid, total);
  return megabytes(total);
}

/** What installing would copy there, row by row, for the user to agree to. */
async function consentRows(facts: Facts, target: Target): Promise<NonNullable<MachineAdding['consent']>> {
  if (!payload) return [];
  const system = `${target.os === 'darwin' ? 'macOS' : 'Linux'} ${facts.system?.split(' ')[1] ?? target.arch}`;
  const rows: NonNullable<MachineAdding['consent']> = [
    {
      what: `Ouijit ${release(payload.version)} for ${system}`,
      where: `~/${REMOTE_DIR}/ouid`,
      size: payloadSize(payload),
    },
  ];
  if (!remoteNodeOf(facts)) {
    rows.push({ what: `Node ${process.versions.node}, to run it`, where: `~/${REMOTE_DIR}/node` });
  }
  try {
    const nono = await nonoTo(payload, target);
    const verified = targetName(target) === targetName(localTarget()) ? '' : ' · checksum verified';
    rows.push({
      what: ['nono', nonoVersion(nono), 'sandbox'].filter(Boolean).join(' '),
      where: `~/${REMOTE_DIR}/bin/nono`,
      size: `${megabytes(fs.statSync(nono).size)}${verified}`,
    });
  } catch {
    rows.push({ what: 'No sandbox', where: `~/${REMOTE_DIR}/bin/nono`, size: "nono couldn't be verified" });
  }
  rows.push({ what: 'Settings and session data', where: '~/.ouijit/' });
  return rows;
}

async function open(machine: Machine, consent: boolean): Promise<void> {
  if (machine.timer) clearTimeout(machine.timer);
  machine.timer = null;
  machine.retryAt = undefined;
  if (!machine.updating) {
    machine.status = 'connecting';
    machine.detail = undefined;
  }
  if (machine.adding) machine.adding = { step: 'connecting' };
  announce();
  const facts = await probe(machine.host, machine);
  if (!current(machine)) return;
  machine.system = systemOf(facts);
  machine.sandbox = /(\d+\.\d+\.\d+)/.exec(facts.nono ?? '')?.[1];
  const target = parseTarget(facts.system ?? '', facts.libc ?? '');
  if (!target) {
    machine.status = 'unsupported';
    machine.detail = `${facts.system || 'An unknown system'} is not one Ouijit runs on`;
    return announce();
  }
  if (facts.glibc && compareVersions(facts.glibc, GLIBC_FLOOR) < 0) {
    machine.status = 'unsupported';
    machine.detail = `It has glibc ${facts.glibc}; Ouijit needs ${GLIBC_FLOOR} or newer`;
    return announce();
  }
  machine.noSandbox = facts.noSandbox || undefined;
  const ours = payload?.version;
  // Being added, one that cannot be talked to until it is updated is offered as an install would be.
  const olderProtocol =
    !!machine.adding &&
    !!ours &&
    !!facts.version &&
    !!facts.generation &&
    facts.generation !== String(GENERATION) &&
    compareVersions(facts.version, ours) < 0;
  if (!facts.version || (olderProtocol && !consent)) {
    if (!consent) {
      machine.status = 'needs_install';
      machine.installs = installs(facts);
      if (machine.adding) machine.adding = { step: 'connecting', consent: await consentRows(facts, target) };
      return announce();
    }
    await install(machine, facts, target);
  } else if (consent && ours && compareVersions(facts.version, ours) <= 0) {
    // Never over a newer one: another computer put it there, and still talks to it.
    await install(machine, facts, target);
  }
  if (!current(machine)) return;
  machine.installs = undefined;
  if (machine.adding) machine.adding = { step: 'starting' };
  announce();

  const child = ssh(
    machine.host,
    posix(`${OWN_LINE}; exec "$HOME/${REMOTE_DIR}/ouid" --bridge`),
    configFor(machine.host).forwardAgent,
  );
  machine.child = child;
  let stderr = '';
  child.stderr?.on('data', (chunk) => (stderr = (stderr + String(chunk)).slice(-2000)));
  const ended = new Promise<never>((_, reject) => child.once('exit', (code) => reject(new SshError(stderr, code))));
  ended.catch(() => undefined);
  // The far end may have to start its ouid first.
  const connection = await Promise.race([connect(child.stdout!, child.stdin!, { timeoutMs: 30_000 }), ended]);
  if (!current(machine)) {
    connection.close();
    child.kill();
    return;
  }
  const { hello } = connection;
  machine.version = hello.version;

  const order = ours ? compareVersions(hello.version, ours) : 0;
  const behind = !!ours && (order < 0 || (order === 0 && hello.generation !== GENERATION));
  if (consent && behind) {
    // What was installed runs once the ouid there restarts, after its chats' turns end.
    await connection.invoke('ouid:restart', []).catch(() => undefined);
    machine.updating = true;
  }
  if (hello.generation !== GENERATION) {
    connection.close();
    child.kill();
    machine.child = null;
    if (machine.updating) {
      machine.status = 'installing';
      machine.detail = 'Restarts once its chats finish';
      return schedule(machine, 2000);
    }
    const newer = order > 0;
    machine.status = 'needs_update';
    machine.detail = newer
      ? `It runs a newer Ouijit (${hello.version}). Update this computer's to use it.`
      : 'It speaks another protocol generation';
    machine.update = newer || !ours ? undefined : { from: hello.version, to: ours };
    return announce();
  }

  const pin = configFor(machine.host).pin;
  if (pin && pin !== hello.id) {
    connection.close();
    child.kill();
    machine.child = null;
    machine.status = 'rebuilt';
    machine.detail = 'A different Ouijit answers there';
    machine.answering = fingerprint(hello.id);
    return announce();
  }
  machine.answering = undefined;
  if (machine.adding) {
    await updateConfig(machine.host, { enabled: true, added: true, name: machine.addingName, pin: hello.id });
    machine.adding = undefined;
    machine.addingName = undefined;
  } else if (!pin) await updateConfig(machine.host, { pin: hello.id });

  machine.connection = connection;
  connection.onClose(() => {
    if (machine.connection !== connection) return;
    machine.connection = null;
    if (links.delete(machine.host)) machineNews.emit('unlinked', machine.host);
    machine.child?.kill();
    machine.child = null;
    if (machine.lingerTimer) clearInterval(machine.lingerTimer);
    machine.lingerTimer = null;
    if (!current(machine)) return;
    void updateConfig(machine.host, { lastSeen: Date.now() });
    // A line that drops is dialed again at once: what dropped it is usually already gone.
    machine.status = 'connecting';
    announce();
    void dial(machine);
  });
  const run = `${hello.id}:${hello.pid}`;
  if (machine.news?.from !== run) machine.news = { from: run, seen: new Set() };
  connection.onPush((channel, args) => {
    if (channel === 'linear:relay') return void relayLinear(machine, args[0] as RelayRequest);
    if (MACHINE_OWN.has(channel)) return;
    // A move comes as it is, not as news described there: it has to be heard before the answer to the call
    // that made it, as a local one is, for a Chat that made it to stay quiet and one that started it to follow it after.
    if (channel === 'task:status')
      return void machineNews.emit('status', toLocal(machine, args[0]) as TaskStatusChange);
    if (channel === 'chat:news') return hearNews(machine, args[0] as FollowerNews);
    if (channel.startsWith('orchestration:'))
      return void machineNews.emit('orchestration', machine.host, channel, toLocal(machine, args) as unknown[]);
    const id = /^pty:(?:data|exit):(.+)$/.exec(channel)?.[1] ?? (channel === 'chat:event' ? args[0] : undefined);
    if (typeof id === 'string') machine.ids.add(id);
    if (channel.startsWith('pty:data:')) return pushRaw(channel, args);
    pushRaw(channel, toLocal(machine, withLocalRequestId(machine.host, args)) as unknown[]);
  });
  machine.roots = (await connection.invoke('ouid:roots', [])) as string[];
  machine.home = machine.roots[0] ? remotePath(machine.host, machine.roots[0]) : undefined;
  for (const channel of ['pty:get-active-sessions', 'chat:list-live']) {
    learnIds(machine, await connection.invoke(channel, []));
  }
  await rememberProjects(machine, toLocal(machine, await connection.invoke('get-projects', [])));
  if (hello.invoke.includes('chat:news-since')) {
    for (const news of (await connection.invoke('chat:news-since', [0])) as FollowerNews[]) hearNews(machine, news);
  }
  if (hello.invoke.includes('ouid:start-at-boot')) {
    await connection
      .invoke('ouid:start-at-boot', [configFor(machine.host).startAtBoot])
      .catch((error: unknown) => machineLog.warn('start at boot failed', { host: machine.host, error: String(error) }));
  }
  if (hello.invoke.includes('ouid:linger')) {
    await checkLinger(machine);
    machine.lingerTimer = setInterval(() => void checkLinger(machine), LINGER_CHECK_MS);
    machine.lingerTimer.unref?.();
  }
  await updateConfig(machine.host, { lastSeen: Date.now(), system: machine.system, sandbox: machine.sandbox });
  machine.status = 'connected';
  machine.updating = machine.updating && hello.version !== ours;
  machine.detail = machine.updating ? 'Updates once its chats finish' : undefined;
  machine.failures = 0;
  machine.loginFailures = 0;
  machine.update =
    ours && !machine.updating && compareVersions(hello.version, ours) < 0
      ? { from: hello.version, to: ours }
      : undefined;
  machineLog.info('connected', { host: machine.host, pid: hello.pid, version: hello.version });
  announce();
  const link = linkOf(machine, hello, connection);
  links.set(machine.host, link);
  machineNews.emit('linked', link);
  if (hello.invoke.includes('chat:probe')) void probeAgents(machine);
}

/** Told once, whether it came pushed or was fetched on connecting. */
function hearNews(machine: Machine, news: FollowerNews): void {
  const seen = machine.news?.seen;
  if (!seen || seen.has(news.seq)) return;
  seen.add(news.seq);
  for (const seq of seen) {
    if (seen.size <= MAX_SEEN_NEWS) break;
    seen.delete(seq);
  }
  machineNews.emit('news', toLocal(machine, news) as FollowerNews);
}

/** Over what the other ouid keeps, so nothing it still hands over on a reconnect is told again. */
const MAX_SEEN_NEWS = 500;

/** An agent signed in to or out of there after connecting is only seen by asking again. */
export async function refreshMachineAgents(): Promise<void> {
  await Promise.all([...machines.values()].filter((machine) => machine.connection).map(probeAgents));
}

async function probeAgents(machine: Machine): Promise<void> {
  const connection = machine.connection;
  if (!connection) return;
  machine.agents = await Promise.all(
    NAMED_AGENT_IDS.map(async (agent) => {
      const found = (await connection.invoke('chat:probe', [agent, undefined, true]).catch(() => null)) as {
        installed?: boolean;
        version?: string;
        loggedIn?: boolean;
      } | null;
      return { agent, installed: !!found?.installed, version: found?.version, loggedIn: found?.loggedIn };
    }),
  );
  announce();
}

async function checkLinger(machine: Machine): Promise<void> {
  const answer = (await machine.connection?.invoke('ouid:linger', []).catch(() => null)) as {
    keeps: boolean;
    command?: string;
  } | null;
  if (!answer) return;
  machine.lingerChecked = Date.now();
  const linger = answer.keeps ? undefined : answer.command;
  if (linger === machine.linger) return;
  machine.linger = linger;
  announce();
}

async function rememberProjects(machine: Machine, projects: unknown): Promise<void> {
  if (!Array.isArray(projects)) return;
  if (JSON.stringify(projects) === JSON.stringify(configFor(machine.host).projects)) return;
  await updateConfig(machine.host, { projects });
}

function needsLogin(stderr: string): boolean {
  return LOGIN_NEEDED.test(stderr) || /passphrase/i.test(stderr);
}

/** What ssh wanted that it could not ask for, in its own terms. */
function loginWhy(stderr: string): string {
  if (/passphrase/i.test(stderr)) return 'ssh asked for your key passphrase';
  if (/identification has changed/i.test(stderr)) return 'its host key has changed';
  if (/host key/i.test(stderr)) return "its host key isn't known yet";
  if (/password|keyboard-interactive/i.test(stderr) && !/publickey/i.test(stderr)) return 'ssh asked for a password';
  return "ssh couldn't log in with your keys";
}

/** Why a machine being added could not be reached, said so the user can act on it. */
function addError(host: string, stderr: string, detail: string): NonNullable<MachineAdding['error']> {
  if (needsLogin(stderr)) {
    return {
      reason: `Needs login: ${loginWhy(stderr)}.`,
      hint: /identification has changed/i.test(stderr)
        ? 'If it was rebuilt, remove its old key as ssh says in Terminal, then try again. Nothing was saved.'
        : 'Log in once in Terminal, then try again. Nothing was saved.',
      login: true,
    };
  }
  return {
    reason: `Can't reach ${host}: ${detail.replace(/\.?$/, '.')}`,
    hint: 'Check the host, then try again. Nothing was saved.',
    login: false,
  };
}

/** A machine being added that stopped short of running says why, and nothing about it is kept. */
function settleAdding(machine: Machine): void {
  const adding = machine.adding;
  if (!adding || adding.consent || adding.error || !current(machine)) return;
  if (machine.status !== 'unsupported' && machine.status !== 'needs_update') return;
  machine.adding = {
    step: adding.step,
    error: { reason: machine.detail ?? 'Ouijit cannot run there.', hint: 'Nothing was saved.', login: false },
  };
  announce();
}

function failed(machine: Machine, error: unknown): void {
  machine.connection?.close();
  machine.connection = null;
  machine.child?.kill();
  machine.child = null;
  const stderr = error instanceof SshError ? error.stderr : '';
  const detail = error instanceof Error ? error.message : String(error);
  if (machine.adding) {
    if (!current(machine)) return;
    machine.adding = {
      step: machine.adding.step,
      error:
        machine.status === 'unsupported'
          ? { reason: machine.detail ?? detail, hint: 'Nothing was saved.', login: false }
          : addError(machine.host, stderr, detail),
    };
    machineLog.warn('could not add', { host: machine.host, detail });
    return announce();
  }
  if (machine.status === 'unsupported' || !current(machine)) return announce();
  if (needsLogin(stderr)) {
    machine.status = 'needs_login';
    machine.detail = loginWhy(stderr);
    schedule(machine, LOGIN_RETRY_MS[Math.min(machine.loginFailures++, LOGIN_RETRY_MS.length - 1)]);
  } else {
    machine.status = 'unreachable';
    machine.detail = detail;
    schedule(machine, Math.min(RETRY_FIRST_MS * 2 ** machine.failures++, RETRY_MAX_MS));
  }
  machineLog.warn('could not connect', { host: machine.host, status: machine.status, detail });
  announce();
}

/** Dial again later, in the background, which never installs. */
function schedule(machine: Machine, delay: number): void {
  if (machine.timer) clearTimeout(machine.timer);
  machine.retryAt = Date.now() + delay;
  machine.timer = setTimeout(() => {
    machine.timer = null;
    void dial(machine);
  }, delay);
  machine.timer.unref?.();
}

/** Dial now, as if never failed: the user asked, logged in, or the computer just woke. */
function dialNow(machine: Machine, consent = false): Promise<void> {
  machine.failures = 0;
  machine.loginFailures = 0;
  if (machine.timer) clearTimeout(machine.timer);
  machine.timer = null;
  return dial(machine, consent);
}

const LOGIN_WAIT_MS = 10 * 60_000;
const loginWatches = new Map<string, ReturnType<typeof setInterval>>();

/** Once the login's shared connection is up, use it rather than wait out the backoff. */
function watchLogin(host: string): void {
  if (loginWatches.has(host)) return;
  const until = Date.now() + LOGIN_WAIT_MS;
  const watch = setInterval(() => {
    const machine = machines.get(host);
    const up = fs.existsSync(controlPath(host));
    if (!up && Date.now() < until && machine) return;
    clearInterval(watch);
    loginWatches.delete(host);
    if (up && machine && !machine.connection) void dialNow(machine).then(() => settleAdding(machine));
    else if (up && machine) void probeAgents(machine);
  }, 200);
  watch.unref?.();
  loginWatches.set(host, watch);
}

let wakeWatch: ReturnType<typeof setInterval> | null = null;

/** A timer that fires far later than set means the computer slept; whatever was waiting to redial goes now. */
function watchForWake(): void {
  if (wakeWatch) return;
  let last = Date.now();
  wakeWatch = setInterval(() => {
    const now = Date.now();
    if (now - last > 30_000) {
      for (const machine of machines.values()) if (machine.timer) void dialNow(machine);
    }
    last = now;
  }, 5000);
  wakeWatch.unref?.();
}

async function relayLinear(machine: Machine, request: RelayRequest): Promise<void> {
  const project = request.project ? remotePath(machine.host, request.project) : undefined;
  const answer = await sendRelayed(project, request.body);
  await machine.connection?.invoke('linear:relay-answer', [request.id, answer]).catch(() => undefined);
}

function newMachine(host: string): Machine {
  return {
    host,
    status: 'idle',
    connection: null,
    child: null,
    roots: [],
    ids: new Set(),
    failures: 0,
    loginFailures: 0,
    timer: null,
    dialing: null,
    updating: false,
    lingerTimer: null,
    procs: new Set(),
  };
}

function drop(machine: Machine): void {
  if (current(machine)) machines.delete(machine.host);
  if (machine.timer) clearTimeout(machine.timer);
  if (machine.lingerTimer) clearInterval(machine.lingerTimer);
  machine.connection?.close();
  machine.child?.kill();
  for (const child of machine.procs) child.kill();
}

function announce(): void {
  pushRaw('machines:changed', [machineList()]);
}

export function machineList(): MachineInfo[] {
  const listed = new Set([
    ...Object.keys(configs).filter((host) => configs[host].added || configs[host].enabled),
    ...[...machines.values()].filter((machine) => machine.adding).map((machine) => machine.host),
  ]);
  const blocks = sshBlocks(sshConfigFile());
  return [...listed].map((host) => {
    const config = configFor(host);
    const machine = machines.get(host);
    return {
      host,
      enabled: config.enabled,
      added: config.added,
      status: machine?.status ?? null,
      detail: machine?.detail,
      version: machine?.version,
      installs: machine?.installs,
      update: machine?.update,
      linger: machine?.linger,
      noSandbox: machine?.noSandbox,
      forwardAgent: config.forwardAgent,
      startAtBoot: config.startAtBoot,
      name: config.name || machine?.addingName || host,
      target: targetOf(host, blocks),
      projects: config.projects?.length ?? 0,
      lastSeen: config.lastSeen,
      retryAt: machine?.timer ? machine.retryAt : undefined,
      adding: machine?.adding,
      system: machine?.system ?? config.system,
      sandbox: machine?.noSandbox ? undefined : (machine?.sandbox ?? config.sandbox),
      identity: machine?.answering && config.pin ? { was: fingerprint(config.pin), now: machine.answering } : undefined,
      agents: machine?.agents,
      lingerChecked: machine?.lingerChecked,
      updatingTo: machine?.updating && payload ? release(payload.version) : undefined,
      home: machine?.home,
    };
  });
}

/** Track the machines the settings turn on, dialing each, and let go of the rest. */
export async function syncMachines(): Promise<void> {
  await loadConfigs();
  for (const machine of [...machines.values()]) {
    if (!configFor(machine.host).enabled && !machine.adding) drop(machine);
  }
  for (const [host, config] of Object.entries(configs)) {
    if (!config.enabled || machines.has(host)) continue;
    const machine = newMachine(host);
    machines.set(host, machine);
    void dial(machine);
  }
  watchForWake();
  announce();
}

export function stopMachines(): void {
  for (const machine of [...machines.values()]) drop(machine);
  for (const watch of loginWatches.values()) clearInterval(watch);
  loginWatches.clear();
  if (wakeWatch) clearInterval(wakeWatch);
  wakeWatch = null;
}

/** The machines connected now, to ask each the same thing. */
export function connectedMachines(): {
  host: string;
  name: string;
  invoke: (channel: string, args: unknown[]) => Promise<unknown>;
}[] {
  return [...machines.values()].flatMap((machine) => {
    const connection = machine.connection;
    return connection
      ? [
          {
            host: machine.host,
            name: configFor(machine.host).name || machine.host,
            invoke: (channel: string, args: unknown[]) => connection.invoke(channel, args),
          },
        ]
      : [];
  });
}

function enabledMachine(host: string): Machine {
  const machine = machines.get(host);
  if (!machine) throw new Error(`${host} is not turned on`);
  return machine;
}

export async function setMachineEnabled(host: string, enabled: boolean): Promise<MachineInfo[]> {
  await updateConfig(host, { enabled });
  await syncMachines();
  return machineList();
}

export function machineSshHosts(): SshHost[] {
  return sshHostTargets(sshConfigFile());
}

/**
 * Connect to a host or `user@host:port`, and once the user agrees, install
 * and start Ouijit there. Nothing is saved until its ouid answers.
 */
export async function addMachine(text: string, name?: string): Promise<MachineInfo[]> {
  const host = parseMachineTarget(text);
  if (!host) throw new Error('Enter a host, like gpu-server or user@host:2222');
  if (configFor(host).added || configFor(host).enabled) throw new Error(`${host} is already added`);
  const existing = machines.get(host);
  if (existing) drop(existing);
  const machine = newMachine(host);
  machine.adding = { step: 'connecting' };
  machine.addingName = name?.trim() || undefined;
  machines.set(host, machine);
  void dial(machine).then(() => settleAdding(machine));
  return machineList();
}

export function cancelAddMachine(host: string): MachineInfo[] {
  const machine = machines.get(host);
  if (machine?.adding) drop(machine);
  announce();
  return machineList();
}

/**
 * Connect, end the machine's sessions and delete what Ouijit put there, all of
 * it under ~/.ouijit, then forget it. One that can't be reached is left as it
 * is, unless `forget` says to forget it here anyway.
 */
export async function removeMachine(host: string, forget = false): Promise<MachineRemoval> {
  const config = configFor(host);
  const known = machines.get(host);
  if (!config.added && !config.enabled) {
    if (known) drop(known);
    announce();
    return { removed: true, uninstalled: false, machines: machineList() };
  }
  const machine = known ?? newMachine(host);
  if (!known) machines.set(host, machine);
  if (!machine.connection) await dialNow(machine);
  const connection = machine.connection;
  const reachable =
    !!connection ||
    (await sshRun(host, 'true').then(
      () => true,
      () => false,
    ));
  if (!reachable && !forget) {
    if (!known) drop(machine);
    return { removed: false, uninstalled: false, machines: machineList() };
  }
  if (connection) {
    if (connection.hello.invoke.includes('ouid:start-at-boot')) {
      await connection.invoke('ouid:start-at-boot', [false]).catch(() => undefined);
    }
    if (connection.hello.invoke.includes('sessions:stop-local')) {
      await connection.invoke('sessions:stop-local', []).catch(() => undefined);
    }
    await connection.invoke('ouid:stop-for-update', []).catch(() => undefined);
  }
  drop(machine);
  const uninstalled =
    reachable &&
    (await sshRun(
      host,
      // A bracketed first letter keeps pgrep and pkill from matching this script's own shell, whose command line holds the pattern.
      // An ouid this one couldn't talk to, as one too old to dial, still has its boot entry and is ended here.
      posix(`for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -f "$HOME/${REMOTE_DIR}/[o]uid.cjs" >/dev/null 2>&1 || break; sleep 0.5; done
pkill -f "$HOME/${REMOTE_DIR}/[o]uid.cjs" 2>/dev/null
pkill -f "$HOME/${REMOTE_DIR}/bin/[o]uijit-holder" 2>/dev/null
if [ -f "$HOME/.config/systemd/user/${OUID_UNIT}" ]; then
  systemctl --user disable ${OUID_UNIT} >/dev/null 2>&1
  rm -f "$HOME/.config/systemd/user/${OUID_UNIT}"
  systemctl --user daemon-reload >/dev/null 2>&1
fi
rm -f "$HOME/Library/LaunchAgents/${AGENT_LABEL}.plist"
rm -rf "$HOME/.ouijit"`),
    ).then(
      () => true,
      (error: unknown) => {
        machineLog.warn('could not delete what was installed', { host, error: String(error) });
        return false;
      },
    ));
  delete configs[host];
  await setGlobalSetting(MACHINES_KEY, JSON.stringify(configs));
  announce();
  return { removed: true, uninstalled, machines: machineList() };
}

export async function connectMachine(host: string): Promise<MachineInfo[]> {
  await dialNow(enabledMachine(host));
  return machineList();
}

/** Install, or update an older one, on the user's say-so. */
export async function installMachine(host: string): Promise<MachineInfo[]> {
  const machine = enabledMachine(host);
  await machine.dialing;
  if (machine.connection) {
    if (!machine.update) return machineList();
    // The line goes when the ouid there restarts, and the redial finds what was installed.
    await reinstall(machine, false);
    return machineList();
  }
  await dialNow(machine, true);
  settleAdding(machine);
  return machineList();
}

/** Copy this computer's ouid over the one there, which restarts onto it once its chats' turns end. */
async function reinstall(machine: Machine, force: boolean): Promise<void> {
  const facts = await probe(machine.host, machine);
  const target = parseTarget(facts.system ?? '', facts.libc ?? '');
  if (!target) throw new Error(`${machine.host} is not a system Ouijit runs on`);
  if (payload && installDecision(facts, stampsFor(payload.version, '')) === 'newer')
    throw new Error(`${machine.host} has a newer Ouijit than this computer`);
  await install(machine, facts, target, force);
  // The same release reads its new sandbox without restarting; its refused chats start once it has one.
  if (facts.version === payload?.version) {
    machine.status = 'connected';
    machine.detail = undefined;
    return announce();
  }
  await machine.connection?.invoke('ouid:restart', []);
  machine.updating = true;
  machine.update = undefined;
  machine.status = 'connected';
  machine.detail = 'Updates once its chats finish';
  announce();
}

/** Keep the ouid there running as it is: what was installed waits for its next restart. */
export async function cancelMachineUpdate(host: string): Promise<MachineInfo[]> {
  const machine = enabledMachine(host);
  if (!machine.updating) return machineList();
  await machine.connection?.invoke('ouid:cancel-restart', []);
  machine.updating = false;
  machine.detail = undefined;
  const ours = payload?.version;
  machine.update =
    ours && machine.version && compareVersions(machine.version, ours) < 0
      ? { from: machine.version, to: ours }
      : undefined;
  announce();
  return machineList();
}

/** Try again to verify a nono for it, installing it with this computer's ouid if that works. */
export async function retryMachineSandbox(host: string): Promise<MachineInfo[]> {
  const machine = enabledMachine(host);
  if (!machine.connection) {
    await dialNow(machine, true);
    return machineList();
  }
  await reinstall(machine, true);
  return machineList();
}

/** Trust whichever ouid now answers there, as the machine was rebuilt or replaced. */
export async function trustMachine(host: string): Promise<MachineInfo[]> {
  const machine = enabledMachine(host);
  await updateConfig(host, { pin: undefined });
  await dialNow(machine);
  return machineList();
}

export async function setMachineOption(host: string, option: MachineOption, on: boolean): Promise<MachineInfo[]> {
  await updateConfig(host, { [option]: on });
  const machine = machines.get(host);
  if (machine?.connection) {
    if (option === 'startAtBoot') await machine.connection.invoke('ouid:start-at-boot', [on]);
    // Forwarding is decided when ssh connects, so the line is dialed again with it.
    else machine.connection.close();
  }
  announce();
  return machineList();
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

/**
 * The machine a call is about. A first argument that is a path or an id
 * decides, a path here keeping the call here; the strings after an id are
 * what is said to it, typed into a terminal or written as a value.
 */
function owner(args: unknown[]): Machine | null {
  const [first, ...rest] = args;
  if (typeof first !== 'string') return machineNamed(args);
  if (first.startsWith('/')) return null;
  return machineOf(first) ?? machineNamed([first]) ?? machineNamed(rest.filter((arg) => typeof arg !== 'string'));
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

async function remoteCall(machine: Machine, channel: string, args: unknown[], raw = false): Promise<unknown> {
  await dial(machine);
  if (!machine.connection) {
    throw new Error(`${machine.host} is not connected${machine.detail ? `: ${machine.detail}` : ''}`);
  }
  const older = {
    hello: machine.connection.hello,
    call: (call: string, about: unknown[]) => remoteCall(machine, call, about, true),
    send: routeSend,
    push: pushRaw,
  };
  const ending = raw ? undefined : callEndingOlder(older, channel, args);
  if (ending) return ending;
  const result = await machine.connection.invoke(channel, toRemote(machine.host, args) as unknown[]);
  learnIds(machine, result);
  // A terminal's saved output goes to it as it was printed.
  if (channel === 'pty:reconnect') return result;
  return toLocal(machine, result);
}

/** An API call answered by the machine it is about, with the host's authority there. */
export async function forwardApi(machine: Machine, call: ForwardedCall): Promise<ForwardedAnswer> {
  await dial(machine);
  if (!machine.connection) return { status: 503, data: { error: `${machine.host} is not connected` } };
  const answer = (await remoteCall(machine, 'ouid:api', [call])) as ForwardedAnswer;
  learnIds(machine, (answer.data as { data?: unknown } | null)?.data);
  return answer;
}

/**
 * What the machine one of `values` names answers to a GET of `segments`:
 * undefined when none names another machine, null when it has no such thing.
 * Throws when the machine cannot answer.
 */
export async function getFromMachine(
  values: unknown[],
  segments: string[],
  query: [string, string][] = [],
): Promise<unknown> {
  const machine = machineNamed(values);
  if (!machine) return undefined;
  if (!machine.connection) throw new Error(`${machine.host} is not connected`);
  const answer = await forwardApi(machine, { method: 'GET', segments, query, body: {} });
  if (answer.status === 404) return null;
  if (answer.status !== 200)
    throw new Error((answer.data as { error?: string } | null)?.error ?? `${machine.host} did not answer`);
  return (answer.data as { data?: unknown } | null)?.data ?? null;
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

/** The sidebar's order, split so each machine keeps its own projects' order; one not connected keeps the last it had. */
async function reorderEach(paths: string[]): Promise<{ success: boolean }> {
  const done = [
    (await invoke('reorder-projects', [paths.filter((path) => !path.startsWith(SCHEME))])) as { success: boolean },
  ];
  for (const machine of machines.values()) {
    const theirs = paths.filter((path) => path.startsWith(`${SCHEME}${machine.host}/`));
    if (!theirs.length || !machine.connection) continue;
    done.push(
      await (remoteCall(machine, 'reorder-projects', [theirs]) as Promise<{ success: boolean }>).catch(() => ({
        success: false,
      })),
    );
  }
  return { success: done.every((answer) => answer.success) };
}

function merge(local: unknown, remote: unknown): unknown {
  if (Array.isArray(local) && Array.isArray(remote)) return [...local, ...remote];
  if (local && remote && typeof local === 'object' && typeof remote === 'object') return { ...local, ...remote };
  return local;
}

/** A machine not connected still shows its projects, as last listed, without being dialed for them. */
const PROJECT_LISTS = new Set(['get-projects', 'refresh-projects']);

/**
 * Kept here whatever project they name: a key stays on the machine it was
 * given to, and Chat and what it follows are this machine's.
 */
const KEPT_HERE = new Set(['linear:set-credential', 'chat:unfollow']);
const keptHere = (channel: string) => KEPT_HERE.has(channel) || channel.startsWith('homeChat:');

/** Settings are this machine's, except one kept for a project, under a key ending in its path: the machine it is on reads it. */
const SETTINGS = new Set(['settings:get-global', 'settings:set-global']);

function keyedTo(key: string): Machine | null {
  for (const machine of machines.values()) if (key.includes(`:${SCHEME}${machine.host}/`)) return machine;
  return null;
}

export async function routeCall(channel: string, args: unknown[]): Promise<unknown> {
  if (keptHere(channel)) return invoke(channel, args);
  if (channel === 'project:set-icon' && owner(args)) return MACHINE_PROJECT_ICON;
  if (SETTINGS.has(channel)) {
    const machine = keyedTo(args[0] as string);
    return machine ? remoteCall(machine, channel, args) : invoke(channel, args);
  }
  if (channel === 'reorder-projects') return reorderEach(args[0] as string[]);
  const request = remoteRequest(args);
  if (request) return remoteCall(request.machine, channel, request.args);
  const machine = owner(args);
  if (machine) return remoteCall(machine, channel, args);
  const local = await invoke(channel, args);
  if (!MERGED.has(channel)) return local;
  let merged = local;
  for (const remote of machines.values()) {
    if (!remote.connection) {
      if (PROJECT_LISTS.has(channel)) merged = merge(merged, configFor(remote.host).projects ?? []);
      continue;
    }
    try {
      const answer = await (channel === 'chat:list-cards' && !remote.connection.hello.invoke.includes(channel)
        ? cardSessionsOfOlder((call, args) => remoteCall(remote, call, args))
        : remoteCall(remote, channel, args));
      if (PROJECT_LISTS.has(channel)) await rememberProjects(remote, answer);
      merged = merge(merged, answer);
    } catch (error) {
      machineLog.warn('merge failed', { host: remote.host, channel, error: String(error) });
    }
  }
  return merged;
}

export function routeSend(channel: string, args: unknown[]): void {
  const machine = owner(args);
  const raw = channel === 'pty:write';
  if (!machine) return send(channel, args);
  if (machine.connection) machine.connection.send(channel, raw ? args : (toRemote(machine.host, args) as unknown[]));
  else void dial(machine);
}

export function machineRoutes(): Pick<ServeOptions, 'route' | 'sendRoute'> {
  return { route: routeCall, sendRoute: routeSend };
}
