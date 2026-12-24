import { randomUUID } from 'node:crypto';
import { getLogger } from '../logger';
import { ConnectionLost, connectSocket, type Connection, type Hello } from './wire';
import { PRODUCT_NAME } from '../appIdentity';

const clientLog = getLogger().scope('ouid:client');

const RETRY_MS = 250;
/** Soon after starting ouid, the socket is looked for often: the launch waits on it. */
const STARTING_RETRY_MS = 25;
/** How long a call waits for ouid to come back, as it does across an update's restart. */
const CALL_WAIT_MS = 30_000;
const START_AFTER_MS = 3000;
const MAX_QUEUED_SENDS = 1000;
/** Calls to the ouid running now: one that lost its connection may have stopped it, and must not stop the next. */
const THIS_OUID_ONLY = new Set(['ouid:stop-for-update', 'ouid:restart', 'ouid:shutdown', 'ouid:cancel-restart']);
/** Asks ouid to exit for good: launchd does not start it again, so the next is started as soon as it goes. */
const EXITS_FOR_GOOD = 'ouid:stop-for-update';

/**
 * The app's line to ouid. It starts ouid when there is none, follows it across
 * restarts, and holds calls made while it is coming back.
 */
export class OuidClient {
  private connection: Connection | null = null;
  private waiting: { done: (connection: Connection) => void; fail: (error: Error) => void }[] = [];
  private queuedSends: { channel: string; args: unknown[]; at: number }[] = [];
  private readonly pushListeners = new Set<(channel: string, args: unknown[]) => void>();
  private readonly connectListeners = new Set<(hello: Hello, first: boolean) => void>();
  private connecting = false;
  private closed = false;
  private connectedOnce = false;
  private lastStart = 0;
  private readonly leaving = new Set<number>();
  private lost: Hello | null = null;
  /** When this app first had to start ouid, or null while it has found one running. */
  firstStartAt: number | null = null;
  /** An ouid `accepts` turned away; the client neither talks to it nor starts another while it is there. */
  refused: Hello | null = null;

  constructor(
    private readonly socketPath: string,
    private readonly start: () => Promise<void>,
    private readonly accepts: (hello: Hello) => boolean = () => true,
    private readonly callWaitMs = CALL_WAIT_MS,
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

  async ready(deadline = Date.now() + this.callWaitMs): Promise<Connection> {
    if (this.connection) return this.connection;
    if (this.refused) throw this.refusal();
    void this.reconnect();
    return new Promise((resolve, reject) => {
      // A timer runs on a millisecond clock of its own, so it can fire up to a millisecond before Date.now() says.
      const giveUp = () => {
        if (Date.now() < deadline) {
          timer = setTimeout(giveUp, deadline - Date.now());
          return;
        }
        this.waiting = this.waiting.filter((w) => w !== waiter);
        reject(new Error(`${PRODUCT_NAME}’s background service is not answering`));
      };
      let timer = setTimeout(giveUp, deadline - Date.now());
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
    return new Error(`${PRODUCT_NAME}’s background service is another version (${this.refused?.version})`);
  }

  /** Retried on the next connection if this one drops, until ouid has been gone for the call's wait. */
  async invoke(channel: string, args: unknown[]): Promise<unknown> {
    const rid = randomUUID();
    const deadline = Date.now() + this.callWaitMs;
    for (;;) {
      const connection = await this.ready(deadline);
      if (channel === EXITS_FOR_GOOD) this.leaving.add(connection.hello.pid);
      try {
        return await connection.invoke(channel, args, rid);
      } catch (error) {
        if (!(error instanceof ConnectionLost) || THIS_OUID_ONLY.has(channel)) throw error;
        clientLog.info('lost ouid during a call; retrying it', { channel });
      }
    }
  }

  send(channel: string, args: unknown[]): void {
    if (this.connection) return this.connection.send(channel, args);
    if (this.refused) return;
    if (this.queuedSends.length >= MAX_QUEUED_SENDS) this.queuedSends.shift();
    this.queuedSends.push({ channel, args, at: Date.now() });
    void this.reconnect();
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
          // One asked to exit for good is not coming back, so its successor starts at once, however recently the
          // last one did. Before the first connection none is coming back either; after any other, launchd may be
          // restarting it.
          const left = !!this.lost && this.leaving.has(this.lost.pid);
          const startAfter = this.connectedOnce ? START_AFTER_MS : 0;
          if (left || (Date.now() - since >= startAfter && Date.now() - this.lastStart > 10_000)) {
            this.lost = null;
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
      this.lost = connection.hello;
      clientLog.info('lost ouid; reconnecting');
      void this.reconnect();
    });
    for (const listener of this.connectListeners) listener(connection.hello, first);
    const fresh = Date.now() - this.callWaitMs;
    for (const { channel, args, at } of this.queuedSends.splice(0)) {
      if (at > fresh) connection.send(channel, args);
    }
    for (const { done } of this.waiting.splice(0)) done(connection);
  }
}
