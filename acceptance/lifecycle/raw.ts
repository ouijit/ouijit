import * as net from 'node:net';

export type Reply = { ok: unknown } | { error: string };

/**
 * A bare client of ouid's socket that names its calls with a `rid`, as a
 * client retrying a call across connections does, and reports which calls
 * were answered rather than retrying them itself.
 */
export class RawClient {
  private nextId = 1;
  private readonly waiting = new Map<number, (reply: Reply) => void>();
  readonly closed: Promise<void>;
  hello: { pid: number; draining: boolean } | undefined;

  private constructor(private readonly socket: net.Socket) {
    this.closed = new Promise((resolve) => socket.once('close', () => resolve()));
    socket.on('error', () => undefined);
    let rest = '';
    socket.on('data', (chunk) => {
      rest += chunk.toString('utf8');
      for (let newline = rest.indexOf('\n'); newline >= 0; newline = rest.indexOf('\n')) {
        const message = JSON.parse(rest.slice(0, newline)) as Record<string, unknown>;
        rest = rest.slice(newline + 1);
        if (message.hello) this.hello = message.hello as RawClient['hello'];
        if (typeof message.id !== 'number') continue;
        const answer = this.waiting.get(message.id);
        this.waiting.delete(message.id);
        answer?.('error' in message ? { error: String(message.error) } : { ok: message.ok });
      }
    });
  }

  static connect(socketPath: string): Promise<RawClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      socket.once('error', reject);
      socket.once('connect', () => resolve(new RawClient(socket)));
    });
  }

  /** The reply, or undefined if the connection closes first. */
  call(channel: string, args: unknown[], rid?: string): Promise<Reply | undefined> {
    const id = this.nextId++;
    const reply = new Promise<Reply>((resolve) => this.waiting.set(id, resolve));
    this.socket.write(JSON.stringify(rid ? { id, call: channel, args, rid } : { id, call: channel, args }) + '\n');
    return Promise.race([reply, this.closed.then(() => undefined)]);
  }

  close(): void {
    this.socket.destroy();
  }
}
