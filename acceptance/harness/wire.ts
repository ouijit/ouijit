import * as net from 'node:net';

export interface Hello {
  generation: number;
  id: string;
  version: string;
  pid: number;
  host: string;
  invoke: string[];
  send: string[];
  draining: boolean;
}

export type PushListener = (channel: string, args: unknown[]) => void;

function encode(value: unknown): unknown {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? { $undefined: 1 } : encode(item)));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  }
  return value;
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.$bytes === 'string' && Object.keys(record).length === 1)
      return Buffer.from(record.$bytes, 'base64');
    if (record.$undefined === 1 && Object.keys(record).length === 1) return undefined;
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, decode(item)]));
  }
  return value;
}

/** A client of ouid's socket protocol: one JSON message per line, a `hello` first. */
export class Connection {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Set<PushListener>();
  private isClosed = false;
  readonly closed: Promise<void>;

  private constructor(
    private readonly socket: net.Socket,
    readonly hello: Hello,
    buffered: string,
  ) {
    this.closed = new Promise((resolve) => socket.once('close', () => resolve()));
    socket.once('close', () => {
      this.isClosed = true;
      for (const { reject } of this.pending.values()) reject(new Error('ouid connection closed'));
      this.pending.clear();
    });
    let rest = buffered;
    const lines = () => {
      for (let newline = rest.indexOf('\n'); newline >= 0; newline = rest.indexOf('\n')) {
        const line = rest.slice(0, newline);
        rest = rest.slice(newline + 1);
        this.receive(line);
      }
    };
    socket.on('data', (chunk) => {
      rest += chunk.toString('utf8');
      lines();
    });
    queueMicrotask(lines);
  }

  static connect(socketPath: string, timeoutMs = 5000): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      let buffered = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`no hello from ${socketPath}`));
      }, timeoutMs);
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      socket.once('error', fail);
      const onData = (chunk: Buffer) => {
        buffered += chunk.toString('utf8');
        const newline = buffered.indexOf('\n');
        if (newline < 0) return;
        clearTimeout(timer);
        socket.off('data', onData);
        socket.off('error', fail);
        socket.on('error', () => undefined);
        const first = JSON.parse(buffered.slice(0, newline)) as { hello?: Hello };
        if (!first.hello) return reject(new Error(`first message was not a hello: ${buffered.slice(0, newline)}`));
        resolve(new Connection(socket, first.hello, buffered.slice(newline + 1)));
      };
      socket.on('data', onData);
    });
  }

  private receive(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof message.id === 'number' && ('ok' in message || 'error' in message)) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if ('error' in message) waiter.reject(new Error(String(message.error)));
      else waiter.resolve(decode(message.ok));
    } else if (typeof message.push === 'string') {
      const args = decode(message.args ?? []) as unknown[];
      for (const listener of this.listeners) listener(message.push, args);
    }
  }

  call<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
    if (this.isClosed) return Promise.reject(new Error('ouid connection closed'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.write(JSON.stringify({ id, call: channel, args: encode(args) }) + '\n');
    });
  }

  send(channel: string, ...args: unknown[]): void {
    this.socket.write(JSON.stringify({ send: channel, args: encode(args) }) + '\n');
  }

  onPush(listener: PushListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves with the args of the first push on `channel` that `match` accepts, from now on. */
  waitForPush<T extends unknown[] = unknown[]>(
    channel: string,
    match: (args: T) => boolean = () => true,
    timeoutMs = 15_000,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`no ${channel} push within ${timeoutMs} ms`));
      }, timeoutMs);
      const off = this.onPush((pushed, args) => {
        if (pushed !== channel || !match(args as T)) return;
        clearTimeout(timer);
        off();
        resolve(args as T);
      });
    });
  }

  close(): void {
    this.isClosed = true;
    this.socket.end();
    this.socket.destroy();
  }
}
