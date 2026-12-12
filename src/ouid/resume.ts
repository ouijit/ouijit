/**
 * OSC 7577, program resume: https://www.superlogical.com/rex/docs/build/program-resume
 *
 * A program in a terminal reports the command that would bring it back, signed
 * with the terminal's OSC7577_TOKEN. Ouijit keeps the latest valid report, and
 * after a reboot or crash runs it again in the terminal's own sandbox.
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { getOuidDir } from '../paths';

const execFileAsync = promisify(execFile);

const OPENER = '\x1b]7577;';
/** The whole sequence, opener and terminator included; the spec's minimum is 2048. */
const LIMIT = 8192;
const TIME_WINDOW_S = 60;
const MAX_ARGV = 64;
const MAX_OWNERS = 256;
const MAX_HOPS = 128;

export interface Owner {
  pid: number;
  /** The process's start time, so a reused pid is not mistaken for it. */
  start: string;
}

export interface ResumeRecord {
  owner: Owner;
  /** Pids from the owner up to the terminal's first process. */
  ancestors: number[];
  argv: string[];
  /** The `cwd` key, which must still exist to resume; else the owner's cwd when the report came. */
  cwd: string | null;
  cwdRequired: boolean;
  time: number;
  /** Order of acceptance, for the latest of several. */
  order: number;
}

export interface ResumeState {
  /** pid → the latest accepted report's time, and its record unless it cleared. */
  owners: Record<string, { time: number; record?: ResumeRecord }>;
  order: number;
}

export type Report =
  | { kind: 'ignored'; reason: string }
  | { kind: 'rejected'; pid: number | null; reason: string }
  | { kind: 'set'; pid: number; time: number; argv: string[]; cwd: string | null }
  | { kind: 'clear'; pid: number; time: number };

export function mac(body: string, token: string): string {
  return createHash('sha256').update(`${body}:${token}`).digest('hex');
}

const NUMBER = /^[1-9][0-9]*$/;
const KEY = /^[a-z]+$/;
const VALUE = /^[A-Za-z0-9_.,+/=-]*$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function decodeBase64(value: string): string | null {
  if (!BASE64.test(value)) return null;
  const unpadded = value.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) return null;
  if (value.includes('=') && value.length % 4 !== 0) return null;
  const bytes = Buffer.from(unpadded, 'base64');
  if (bytes.toString('base64').replace(/=+$/, '') !== unpadded) return null;
  const text = new TextDecoder('utf-8', { fatal: true });
  try {
    const decoded = text.decode(bytes);
    return /[\u0000-\u001f\u007f-\u009f]/.test(decoded) ? null : decoded;
  } catch {
    return null;
  }
}

/** Check and read one report's body, as the spec orders it: the mac before anything is decoded. */
export function readReport(body: string, token: string, nowS = Date.now() / 1000): Report {
  if (body === '?') return { kind: 'ignored', reason: 'reserved' };
  const at = body.lastIndexOf(':mac=');
  if (at < 0) return { kind: 'ignored', reason: 'no mac' };
  const signed = body.slice(0, at);
  const given = body.slice(at + 5);
  if (!/^[0-9a-f]{64}$/.test(given)) return { kind: 'ignored', reason: 'mac is not last' };
  const expected = Buffer.from(mac(signed, token));
  if (!timingSafeEqual(expected, Buffer.from(given))) return { kind: 'ignored', reason: 'bad mac' };

  const pairs = signed.split(':').map((pair) => {
    const eq = pair.indexOf('=');
    return eq < 0 ? null : ([pair.slice(0, eq), pair.slice(eq + 1)] as const);
  });
  const values = (key: string) => pairs.flatMap((pair) => (pair && pair[0] === key ? [pair[1]] : []));
  const times = values('time');
  if (times.length === 0 || !times.every((t) => t === times[0]) || !NUMBER.test(times[0])) {
    return { kind: 'ignored', reason: 'no time' };
  }
  const time = Number(times[0]);
  if (!Number.isSafeInteger(time) || Math.abs(nowS - time) > TIME_WINDOW_S) {
    return { kind: 'ignored', reason: 'time outside the window' };
  }
  const pids = values('pid');
  const pid = pids.length > 0 && pids.every((p) => p === pids[0]) && NUMBER.test(pids[0]) ? Number(pids[0]) : null;
  const reject = (reason: string): Report => ({
    kind: 'rejected',
    pid: pid != null && Number.isSafeInteger(pid) ? pid : null,
    reason,
  });
  if (pid == null || !Number.isSafeInteger(pid)) return reject('bad pid');

  const seen = new Set<string>();
  const fields: Record<string, string> = {};
  for (const pair of pairs) {
    if (!pair || !KEY.test(pair[0]) || !VALUE.test(pair[1])) return reject('malformed pair');
    if (seen.has(pair[0])) return reject(`repeated ${pair[0]}`);
    seen.add(pair[0]);
    fields[pair[0]] = pair[1];
  }
  const known = new Set(['pid', 'time', 'argv', 'cwd', 'clear', 'need']);
  if (fields.need !== undefined && !fields.need.split(',').every((key) => known.has(key))) {
    return reject('needs a key this terminal does not support');
  }
  if ((fields.argv !== undefined) === (fields.clear !== undefined))
    return reject('needs exactly one of argv and clear');
  if (fields.clear !== undefined) return fields.clear === '1' ? { kind: 'clear', pid, time } : reject('bad clear');

  const parts = fields.argv.split(',');
  if (parts.length > MAX_ARGV) return reject('too many arguments');
  const argv: string[] = [];
  for (const part of parts) {
    const decoded = decodeBase64(part);
    if (decoded === null) return reject('bad argument');
    argv.push(decoded);
  }
  const first = argv[0];
  const bare = !first.includes('/') && !first.includes('\\') && !first.startsWith('-') && !/^[A-Za-z]:/.test(first);
  if (!first || !(path.isAbsolute(first) || bare)) return reject('argv[0] is neither absolute nor a bare name');
  let cwd: string | null = null;
  if (fields.cwd !== undefined) {
    cwd = decodeBase64(fields.cwd);
    if (cwd === null || !path.isAbsolute(cwd)) return reject('bad cwd');
  }
  return { kind: 'set', pid, time, argv, cwd };
}

/**
 * Finds OSC 7577 sequences in a terminal's output as it arrives, across
 * however the output is split. Other sequences pass by untouched.
 */
export class ResumeScanner {
  private buffer = '';

  constructor(private readonly onBody: (body: string) => void) {}

  feed(data: string): void {
    let text = this.buffer + data;
    this.buffer = '';
    for (;;) {
      const start = text.indexOf(OPENER);
      if (start < 0) {
        // Keep a prefix of the opener that may be completed by the next chunk.
        for (let keep = Math.min(OPENER.length - 1, text.length); keep > 0; keep--) {
          if (OPENER.startsWith(text.slice(-keep))) {
            this.buffer = text.slice(-keep);
            break;
          }
        }
        return;
      }
      const rest = text.slice(start + OPENER.length);
      const bel = rest.indexOf('\x07');
      const st = rest.indexOf('\x1b\\');
      const abort = rest.search(/[\x18\x1a]/);
      const ends = [bel, st].filter((i) => i >= 0);
      const end = ends.length ? Math.min(...ends) : -1;
      if (abort >= 0 && (end < 0 || abort < end)) {
        text = rest.slice(abort + 1);
        continue;
      }
      if (end < 0) {
        if (OPENER.length + rest.length <= LIMIT) this.buffer = text.slice(start);
        return;
      }
      const terminator = end === bel ? 1 : 2;
      if (OPENER.length + end + terminator <= LIMIT) this.onBody(rest.slice(0, end));
      text = rest.slice(end + terminator);
    }
  }
}

// ── Processes ─────────────────────────────────────────────────────────

interface ProcessInfo {
  ppid: number;
  uid: number;
  start: string;
}

export async function processInfo(pid: number): Promise<ProcessInfo | null> {
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'ppid=,uid=,lstart=', '-p', String(pid)], {
      env: { ...process.env, LC_ALL: 'C' },
    });
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(stdout);
    return match ? { ppid: Number(match[1]), uid: Number(match[2]), start: match[3] } : null;
  } catch {
    return null;
  }
}

async function processCwd(pid: number): Promise<string | null> {
  if (process.platform === 'linux') return fs.promises.readlink(`/proc/${pid}/cwd`).catch(() => null);
  try {
    const { stdout } = await execFileAsync('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn']);
    const line = stdout.split('\n').find((l) => l.startsWith('n'));
    return line ? line.slice(1) : null;
  } catch {
    return null;
  }
}

/** The owner, if it is alive, this user's, and the terminal's first process or one of its descendants. */
export async function validOwner(pid: number, root: number): Promise<{ owner: Owner; ancestors: number[] } | null> {
  const uid = os.userInfo().uid;
  const own = await processInfo(pid);
  if (!own || own.uid !== uid) return null;
  const ancestors: number[] = [];
  let current = pid;
  let info: ProcessInfo | null = own;
  for (let hops = 0; hops <= MAX_HOPS && info; hops++) {
    if (current === root) return { owner: { pid, start: own.start }, ancestors };
    if (info.ppid <= 1) return null;
    current = info.ppid;
    ancestors.push(current);
    info = await processInfo(current);
  }
  return null;
}

// ── Records ───────────────────────────────────────────────────────────

/** Resume is off unless ouid's state is this user's alone, and never for root. */
export function resumeEnabled(): boolean {
  if (os.userInfo().uid === 0) return false;
  try {
    const stat = fs.statSync(getOuidDir());
    return stat.uid === os.userInfo().uid && (stat.mode & 0o077) === 0;
  } catch {
    return false;
  }
}

export function emptyState(): ResumeState {
  return { owners: {}, order: 0 };
}

/**
 * Apply one report to a terminal's state; true when it changed. `root` is the
 * pid of the terminal's first process.
 */
export async function applyReport(state: ResumeState, report: Report, root: number): Promise<boolean> {
  if (report.kind === 'ignored') return false;
  if (report.kind === 'rejected') {
    if (report.pid == null || !state.owners[report.pid]) return false;
    delete state.owners[report.pid];
    return true;
  }
  const word = state.owners[report.pid];
  if (word && report.time < word.time) return false;
  if (report.kind === 'clear') {
    state.owners[report.pid] = { time: report.time };
    return true;
  }
  const owner = await validOwner(report.pid, root);
  if (!owner) {
    if (!word) return false;
    delete state.owners[report.pid];
    return true;
  }
  const cwd = report.cwd ?? (await processCwd(report.pid));
  state.order += 1;
  state.owners[report.pid] = {
    time: report.time,
    record: {
      ...owner,
      argv: report.argv,
      cwd,
      cwdRequired: report.cwd != null,
      time: report.time,
      order: state.order,
    },
  };
  const pids = Object.keys(state.owners);
  if (pids.length > MAX_OWNERS) {
    const oldest = pids.sort((a, b) => state.owners[a].time - state.owners[b].time)[0];
    delete state.owners[oldest];
  }
  return true;
}

/** The record to resume: an ancestor's over its descendants', then the latest. */
export function chooseRecord(state: ResumeState): ResumeRecord | null {
  const records = Object.values(state.owners).flatMap((word) => (word.record ? [word.record] : []));
  const owners = new Set(records.map((record) => record.owner.pid));
  const outermost = records.filter((record) => !record.ancestors.some((pid) => owners.has(pid)));
  return outermost.sort((a, b) => b.order - a.order)[0] ?? null;
}

/** Records whose owner has exited while its terminal runs on: the user ended that program. */
export async function dropExitedOwners(state: ResumeState): Promise<boolean> {
  let changed = false;
  for (const [pid, word] of Object.entries(state.owners)) {
    if (!word.record) continue;
    const info = await processInfo(Number(pid));
    if (info && info.start === word.record.owner.start) continue;
    delete state.owners[pid];
    changed = true;
  }
  return changed;
}

function stateFile(ptyId: string): string {
  const dir = path.join(getOuidDir(), 'resume');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, `${ptyId}.json`);
}

export function saveResumeState(ptyId: string, state: ResumeState): void {
  const target = stateFile(ptyId);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(`${target}.tmp`, target);
}

export function loadResumeState(ptyId: string): ResumeState {
  try {
    const target = stateFile(ptyId);
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.uid !== os.userInfo().uid || (stat.mode & 0o077) !== 0) return emptyState();
    return JSON.parse(fs.readFileSync(target, 'utf8')) as ResumeState;
  } catch {
    return emptyState();
  }
}

export function forgetResumeState(ptyId: string): void {
  fs.rmSync(stateFile(ptyId), { force: true });
}

/** One argument for a POSIX shell, taken as data whatever it holds. */
export function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** argv[0] found on PATH, so no shell function or alias of the same name stands in for it. */
export function resolveOnPath(name: string, pathValue: string): string | null {
  if (path.isAbsolute(name)) return name;
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch {
      // keep looking
    }
  }
  return null;
}
