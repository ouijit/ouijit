import { getLogger } from '../logger';
import { connectSocket, type Connection, type Hello } from './wire';

const clientLog = getLogger().scope('ouid:client');

const RETRY_MS = 250;
/** Soon after starting ouid, the socket is looked for often: the launch waits on it. */
const STARTING_RETRY_MS = 25;
/** How long a call waits for ouid to come back, as it does across an update's restart. */
const CALL_WAIT_MS = 30_000;
const START_AFTER_MS = 3000;

/**
 * The app's line to ouid. It starts ouid when there is none, follows it across
 * restarts, and holds calls made while it is coming back.
 */
export class OuidClient {
  private connection: Connection | null = null;
  private waiting: { done: (connection: Connection) => void; fail: (error: Error) => void }[] = [];
  private readonly pushListeners = new Set<(channel: string, args: unknown[]) => void>();
  private readonly connectListeners = new Set<(hello: Hello, first: boolean) => void>();
  private connecting = false;
  private closed = false;
  private connectedOnce = false;
  private lastStart = 0;
  /** When this app first had to start ouid, or null while it has found one running. */
  firstStartAt: number | null = null;
  /** An ouid `accepts` turned away; the client neither talks to it nor starts another while it is there. */
  refused: Hello | null = null;

  constructor(
    private readonly socketPath: string,
    private readonly start: () => Promise<void>,
    private readonly accepts: (hello: Hello) => boolean = () => true,
  ) {}

  get hello(): Hello | null {
    return this.connection?.hello ?? null;
  }

  onPush(listener: (channel: string, args: unknown[]) => void): () => void {
    this.pushListeners.add(listener);
    return () => this.pushListeners.delete(listener);
  }

  /** Each time a connection is made: the first, and after every restart of ouid. */
  onConnect(listener: (hello: Hello, first: boolean) => void): void {
    this.connectListeners.add(listener);
  }

  async ready(): Promise<Connection> {
    if (this.connection) return this.connection;
    if (this.refused) throw this.refusal();
    void this.reconnect();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(new Error('Ouijit’s background service is not answering'));
      }, CALL_WAIT_MS);
      const waiter = {
        done: (connection: Connection) => {
          clearTimeout(timer);
          resolve(connection);
        },
        fail: (error: Error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.waiting.push(waiter);
    });
  }

  private refusal(): Error {
    return new Error(`Ouijit’s background service is another version (${this.refused?.version})`);
  }

  async invoke(channel: string, args: unknown[]): Promise<unknown> {
    const connection = await this.ready();
    return connection.invoke(channel, args);
  }

  send(channel: string, args: unknown[]): void {
    if (this.connection) this.connection.send(channel, args);
    else void this.ready().then((connection) => connection.send(channel, args));
  }

  close(): void {
    this.closed = true;
    this.connection?.close();
  }

  private async reconnect(): Promise<void> {
    if (this.connecting || this.closed || this.refused) return;
    this.connecting = true;
    const since = Date.now();
    try {
      for (;;) {
        if (this.closed) return;
        try {
          const connection = await connectSocket(this.socketPath, { timeoutMs: 5000 });
          if (!this.accepts(connection.hello)) {
            this.refused = connection.hello;
            connection.close();
            for (const { fail } of this.waiting.splice(0)) fail(this.refusal());
            return;
          }
          this.adopt(connection);
          return;
        } catch {
          // Before the first connection none is coming back, so it starts at once; after one, launchd may be restarting it.
          const startAfter = this.connectedOnce ? START_AFTER_MS : 0;
          if (Date.now() - since >= startAfter && Date.now() - this.lastStart > 10_000) {
            this.lastStart = Date.now();
            this.firstStartAt ??= this.lastStart;
            clientLog.info('starting ouid');
            await this.start().catch((error: unknown) =>
              clientLog.error('could not start ouid', { error: String(error) }),
            );
          }
          const starting = Date.now() - this.lastStart < 10_000;
          await new Promise((resolve) => setTimeout(resolve, starting ? STARTING_RETRY_MS : RETRY_MS));
        }
      }
    } finally {
      this.connecting = false;
    }
  }

  private adopt(connection: Connection): void {
    this.connection = connection;
    const first = !this.connectedOnce;
    this.connectedOnce = true;
    clientLog.info('connected to ouid', { version: connection.hello.version, pid: connection.hello.pid });
    connection.onPush((channel, args) => {
      for (const listener of this.pushListeners) listener(channel, args);
    });
    connection.onClose(() => {
      if (this.connection !== connection) return;
      this.connection = null;
      clientLog.info('lost ouid; reconnecting');
      void this.reconnect();
    });
    for (const listener of this.connectListeners) listener(connection.hello, first);
    for (const { done } of this.waiting.splice(0)) done(connection);
  }
}
