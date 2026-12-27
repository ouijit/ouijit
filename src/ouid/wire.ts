import { EventEmitter } from 'node:events';
import * as net from 'node:net';
import type { Duplex } from 'node:stream';

/**
 * ouid's socket protocol: one JSON message per line, both ways.
 *
 *   client: {"id":1,"call":"<channel>","args":[...],"rid":"<uuid>"}  → server: {"id":1,"ok":<value>} | {"id":1,"error":"..."}
 *   client: {"send":"<channel>","args":[...]}          (no reply)
 *   client, first: {"auth":"<secret>"}                 (no reply; src/ouid/secret.ts)
 *
 * `rid`, optional, names one call across the connections a client retries it
 * on; an ouid answers a repeat with the first run's result rather than run it again.
 *   server: {"push":"<channel>","args":[...]}
 *   server, first: {"hello":Hello}
 *
 * Bytes travel as {"$bytes":"<base64>"}, and `undefined` in an argument list as
 * {"$undefined":1}, since handlers tell an omitted argument from null.
 */

/**
 * What the messages mean. An ouid talks only to one of the same generation;
 * versions within one differ in what they do, not in how they are asked.
 */
export const GENERATION = 1;

export interface Hello {
  generation: number;
  /** This ouid's identity, which another machine's ouid pins. */
  id: string;
  version: string;
  pid: number;
  /** The machine this ouid runs on, as its hostname. */
  host: string;
  invoke: string[];
  send: string[];
  /** Whether it is waiting for chat turns to end before it restarts. */
  draining: boolean;
}

export type Message =
  | { id: number; call: string; args: unknown[]; rid?: string }
  | { send: string; args: unknown[] }
  | { auth: string }
  | { id: number; ok: unknown }
  | { id: number; error: string }
  | { push: string; args: unknown[] }
  | { hello: Hello };

function replacer(this: unknown, key: string, value: unknown): unknown {
  const original = (this as Record<string, unknown>)?.[key];
  if (original instanceof Uint8Array) return { $bytes: Buffer.from(original).toString('base64') };
  if (value === undefined && Array.isArray(this)) return { $undefined: 1 };
  return value;
}

function reviver(_key: string, value: unknown): unknown {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const tagged = value as { $bytes?: string; $undefined?: number };
    if (typeof tagged.$bytes === 'string' && Object.keys(value).length === 1)
      return new Uint8Array(Buffer.from(tagged.$bytes, 'base64'));
    if (tagged.$undefined === 1 && Object.keys(value).length === 1) return undefined;
  }
  return value;
}

export function encode(message: Message): string {
  return `${JSON.stringify(message, replacer)}\n`;
}

/** Messages, one per line, from a stream. */
export class LineReader extends EventEmitter<{ message: [Message] }> {
  private partial = '';

  constructor(stream: Duplex | NodeJS.ReadableStream) {
    super();
    stream.setEncoding?.('utf8');
    stream.on('data', (chunk: string | Buffer) => this.feed(String(chunk)));
  }

  private feed(chunk: string): void {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop() ?? '';
    for (const line of lines) {
      if (!line) continue;
      try {
        this.emit('message', JSON.parse(line, reviver) as Message);
      } catch {
        // A line that is not JSON is someone else's output, such as a remote login's banner.
      }
    }
  }
}

export class ConnectionLost extends Error {
  constructor() {
    super('Lost the connection to ouid');
  }
}

export interface Connection {
  hello: Hello;
  invoke(channel: string, args: unknown[], rid?: string): Promise<unknown>;
  send(channel: string, args: unknown[]): void;
  onPush(listener: (channel: string, args: unknown[]) => void): () => void;
  onClose(listener: () => void): void;
  close(): void;
}

export interface ConnectOptions {
  timeoutMs?: number;
  /** The install's secret. A bridge shows its own ouid's, so a client over one has none to give. */
  secret?: string;
}

/** A client over any duplex stream: a Unix socket, or an SSH session bridged to one. */
export function connect(
  input: NodeJS.ReadableStream | Duplex,
  output: NodeJS.WritableStream | Duplex,
  { timeoutMs = 15_000, secret }: ConnectOptions = {},
): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const reader = new LineReader(input);
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    const pushListeners = new Set<(channel: string, args: unknown[]) => void>();
    const closeListeners = new Set<() => void>();
    let nextId = 1;
    let closed = false;
    const timer = setTimeout(() => {
      reject(new Error('ouid did not answer'));
      finish();
    }, timeoutMs);

    const finish = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      // One closed before its hello, as by an ouid killed as it is reached.
      reject(new ConnectionLost());
      for (const { reject } of pending.values()) reject(new ConnectionLost());
      pending.clear();
      for (const listener of closeListeners) listener();
      (input as Duplex).destroy?.();
      if (output !== input) (output as Duplex).destroy?.();
    };
    input.on('end', finish);
    input.on('close', finish);
    const failed = (error: Error) => {
      if (!closed) reject(error);
      finish();
    };
    input.on('error', failed);
    // An SSH session's stdin fails on its own, with EPIPE once ssh has gone; a stream error nobody hears ends the process.
    if (output !== input) output.on('error', failed);

    if (secret) output.write(encode({ auth: secret }));

    // An answer only settles a promise: the caller's next step, and an Electron
    // reply waiting on it, run after this tick. A push handed on in the same
    // tick would overtake them, so what follows an answer waits for the next.
    const queue: Message[] = [];
    let held = false;
    const drain = () => {
      held = false;
      while (queue.length > 0) {
        const message = queue.shift()!;
        deliver(message);
        if ('id' in message && !('call' in message)) {
          held = true;
          setImmediate(drain);
          return;
        }
      }
    };
    reader.on('message', (message) => {
      queue.push(message);
      if (!held) drain();
    });

    const deliver = (message: Message) => {
      if ('hello' in message) {
        clearTimeout(timer);
        resolve({
          hello: message.hello,
          invoke(channel, args, rid) {
            if (closed) return Promise.reject(new ConnectionLost());
            const id = nextId++;
            return new Promise((resolve, reject) => {
              pending.set(id, { resolve, reject });
              output.write(encode(rid ? { id, call: channel, args, rid } : { id, call: channel, args }));
            });
          },
          send(channel, args) {
            if (!closed) output.write(encode({ send: channel, args }));
          },
          onPush(listener) {
            pushListeners.add(listener);
            return () => pushListeners.delete(listener);
          },
          onClose(listener) {
            if (closed) listener();
            else closeListeners.add(listener);
          },
          close: finish,
        });
      } else if ('push' in message) {
        for (const listener of pushListeners) listener(message.push, message.args);
      } else if ('id' in message && !('call' in message)) {
        const waiting = pending.get(message.id);
        pending.delete(message.id);
        if (!waiting) return;
        if ('error' in message) waiting.reject(new Error(message.error));
        else waiting.resolve(message.ok);
      }
    };
  });
}

export function connectSocket(socketPath: string, options?: ConnectOptions): Promise<Connection> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      connect(socket, socket, options).then(resolve, reject);
    });
  });
}
