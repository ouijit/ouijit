import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import * as net from 'node:net';
import { constants as osConstants } from 'node:os';
import * as path from 'node:path';
import { resolveBundledBinary } from '../paths';

/** The holder's side of `src/ouid/holder.c`, which documents the frames. */
const HELLO = 1;
const INPUT = 3;
const RESIZE = 4;
const SIGNAL = 5;
const RELEASE = 6;
const WELCOME = 101;
const TAIL = 102;
const OUTPUT = 103;
const EXITED = 106;

/** macOS checks a new holder the first time it runs, behind any other program it is checking. */
const START_MS = 20_000;

/** The holder reads a frame into a 64 KiB buffer. */
const MAX_INPUT = 32 * 1024;

export interface Welcome {
  version: number;
  pid: number;
  cols: number;
  rows: number;
  exited: boolean;
  code: number;
  signal: number;
}

export interface Exit {
  code: number;
  signal: number;
}

export interface HolderSpawn {
  socketPath: string;
  /** From `holderToken`. Whoever has it types into the terminal. */
  token: string;
  cols: number;
  rows: number;
  cwd: string;
  file: string;
  args: string[];
  env: Record<string, string>;
}

/** The one in Ouijit Server.app beside ouid's own executable is signed as ouid, so its terminals share ouid's privacy grants. */
export function holderBinary(): string {
  const inServerApp = path.join(path.dirname(process.execPath), 'ouijit-holder');
  if (process.platform === 'darwin' && fs.existsSync(inServerApp)) return inServerApp;
  return resolveBundledBinary('ouijit-holder');
}

/** What a holder asks of each client: 64 characters, as src/ouid/holder.c reads. */
export function holderToken(): string {
  return randomBytes(32).toString('hex');
}

/** A shell's exit status for an exit: 128 + the signal when one ended it. */
export function exitStatus(exit: Exit): number {
  return exit.signal ? 128 + exit.signal : exit.code;
}

export function signalNumber(name: NodeJS.Signals): number {
  return osConstants.signals[name];
}

const starting = new Set<ChildProcess>();

/** End the holders no ouid has attached to yet: once this one is gone, no record says they are there. */
export function endStartingHolders(): void {
  for (const holder of starting) holder.kill();
}

/**
 * Start a holder detached from ouid, so it outlives ouid's own exit, and
 * attach to it.
 */
export async function spawnHolder(spec: HolderSpawn): Promise<{ link: HolderLink; welcome: Welcome; tail: Buffer }> {
  const child = spawn(
    holderBinary(),
    [spec.socketPath, String(spec.cols), String(spec.rows), spec.cwd, '--', spec.file, ...spec.args],
    { env: spec.env, detached: true, stdio: ['pipe', 'ignore', 'ignore'] },
  );
  // One that exits before reading it is reported by its exit.
  child.stdin.on('error', () => undefined);
  child.stdin.end(spec.token);
  child.unref();
  starting.add(child);
  try {
    return await attachWhenListening(child, spec.socketPath, spec.token);
  } finally {
    starting.delete(child);
  }
}

async function attachWhenListening(
  child: ChildProcess,
  socketPath: string,
  token: string,
): ReturnType<typeof attachHolder> {
  const failed = new Promise<never>((_, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`terminal holder exited with ${code}`)));
  });
  const deadline = Date.now() + START_MS;
  for (;;) {
    try {
      return await Promise.race([attachHolder(socketPath, token), failed]);
    } catch (error) {
      if (Date.now() > deadline || !isNotListening(error)) {
        child.kill();
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

function isNotListening(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  // Reset, or a broken pipe for the token, by one told to end as it was reached, whose exit says so.
  return code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EPIPE';
}

/** Attach to a holder already running at `socketPath`; any other client it had is let go. */
export function attachHolder(
  socketPath: string,
  token: string,
): Promise<{ link: HolderLink; welcome: Welcome; tail: Buffer }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    const link = new HolderLink(socket);
    let welcome: Welcome | null = null;
    const onError = (error: Error) => reject(error);
    socket.once('error', onError);
    const closed = Object.assign(new Error('the terminal holder closed the connection'), { code: 'ECONNRESET' });
    socket.once('close', () => reject(closed));
    link.handshake = (kind, payload) => {
      if (kind === WELCOME) welcome = JSON.parse(payload.toString('utf8')) as Welcome;
      else if (kind === TAIL && welcome) {
        socket.off('error', onError);
        link.handshake = null;
        resolve({ link, welcome, tail: payload });
      }
    };
    socket.once('connect', () => link.frame(HELLO, Buffer.from(token)));
  });
}

export class HolderLink extends EventEmitter<{ output: [Buffer]; exited: [Exit]; close: [] }> {
  handshake: ((kind: number, payload: Buffer) => void) | null = null;
  private pending: Buffer = Buffer.alloc(0);
  /** Frames after the handshake, kept until whoever attached has its listeners on. */
  private held: [number, Buffer][] | null = [];

  constructor(private readonly socket: net.Socket) {
    super();
    socket.on('data', (chunk) => this.read(chunk));
    socket.on('close', () => this.emit('close'));
    socket.on('error', () => socket.destroy());
  }

  private read(chunk: Buffer): void {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let at = 0;
    while (this.pending.length - at >= 5) {
      const length = this.pending.readUInt32LE(at + 1);
      if (this.pending.length - at - 5 < length) break;
      const kind = this.pending[at];
      const payload = this.pending.subarray(at + 5, at + 5 + length);
      at += 5 + length;
      if (this.handshake) this.handshake(kind, Buffer.from(payload));
      else if (this.held) this.held.push([kind, Buffer.from(payload)]);
      else this.deliver(kind, Buffer.from(payload));
    }
    this.pending = at === this.pending.length ? Buffer.alloc(0) : this.pending.subarray(at);
  }

  private deliver(kind: number, payload: Buffer): void {
    if (kind === OUTPUT) this.emit('output', payload);
    else if (kind === EXITED) this.emit('exited', JSON.parse(payload.toString('utf8')) as Exit);
  }

  /** Start delivering output and the exit, beginning with what arrived since the handshake. */
  start(): void {
    const held = this.held ?? [];
    this.held = null;
    for (const [kind, payload] of held) this.deliver(kind, payload);
  }

  frame(kind: number, payload: Buffer): void {
    if (this.socket.destroyed) return;
    const header = Buffer.alloc(5);
    header[0] = kind;
    header.writeUInt32LE(payload.length, 1);
    this.socket.write(Buffer.concat([header, payload]));
  }

  input(data: string): void {
    const bytes = Buffer.from(data, 'utf8');
    for (let at = 0; at < bytes.length; at += MAX_INPUT) this.frame(INPUT, bytes.subarray(at, at + MAX_INPUT));
  }

  resize(cols: number, rows: number): void {
    const payload = Buffer.alloc(4);
    payload.writeUInt16LE(cols, 0);
    payload.writeUInt16LE(rows, 2);
    this.frame(RESIZE, payload);
  }

  signal(name: NodeJS.Signals): void {
    const payload = Buffer.alloc(4);
    payload.writeInt32LE(signalNumber(name), 0);
    this.frame(SIGNAL, payload);
  }

  /** The holder ends: hanging up a program still running, and killing one that stays, or after its exit has been heard. */
  release(): void {
    this.frame(RELEASE, Buffer.alloc(0));
    this.socket.end();
  }

  /** Let go without ending anything; the holder waits for the next ouid. */
  detach(): void {
    this.socket.destroy();
  }
}
