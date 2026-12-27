import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import { invoke, invokeChannels, onPush, send, sendChannels } from '../ipc/helpers';
import { getLogger } from '../logger';
import { encode, GENERATION, LineReader, type Hello } from './wire';
import { ouidId } from './identity';
import { ensureSecret, sameSecret } from './secret';

const serverLog = getLogger().scope('ouid');

/**
 * A client whose backlog has not shrunk for this long has stopped reading; it
 * reconnects and catches up from scratch. One reading slowly, as the app does
 * while it parses large transcripts, is kept up to the cap.
 */
const STALL_MS = 15_000;
const MAX_BACKLOG = 512 * 1024 * 1024;
const WRITE_SLICE = 1024 * 1024;

const RECENT_CALL_MS = 5 * 60_000;
const RECENT_CALLS = 2000;
/** A result this big is not kept once sent: it comes from a read, which can run again. */
const KEEP_RESULT_BYTES = 1024 * 1024;

type Reply = { ok: unknown } | { error: string };

/** Calls by request id, so one a client retries after losing the reply is answered without running twice. */
const recentCalls = new Map<string, { reply: Promise<Reply>; at: number }>();

function answerOnce(rid: string | undefined, run: () => Promise<Reply>): Promise<Reply> {
  if (!rid) return run();
  const now = Date.now();
  for (const [key, entry] of recentCalls) {
    if (now - entry.at < RECENT_CALL_MS && recentCalls.size <= RECENT_CALLS) break;
    recentCalls.delete(key);
  }
  const seen = recentCalls.get(rid);
  if (seen) return seen.reply;
  const reply = run();
  recentCalls.set(rid, { reply, at: now });
  return reply;
}

export interface ServeOptions {
  version: string;
  draining: () => boolean;
  /** Where a call goes; machines routes a remote project's calls to its own ouid. */
  route?: (channel: string, args: unknown[]) => Promise<unknown>;
  sendRoute?: (channel: string, args: unknown[]) => void;
  extraInvoke?: () => string[];
  /** Once true, calls go unanswered, so a client retries them on the next ouid. */
  closing?: () => boolean;
  backlog?: { stallMs: number; maxBytes: number };
}

export function hello(options: ServeOptions): Hello {
  return {
    generation: GENERATION,
    id: ouidId(),
    version: options.version,
    pid: process.pid,
    host: os.hostname(),
    invoke: [...new Set([...invokeChannels(), ...(options.extraInvoke?.() ?? [])])],
    send: sendChannels(),
    draining: options.draining(),
  };
}

/**
 * Serve one client over any duplex stream. Before it shows `secret` it hears
 * only the hello, which holds nothing private and lets an app of another
 * version say which this is.
 */
export function serveStream(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream & { writableLength?: number; writableNeedDrain?: boolean; destroy?: () => void },
  options: ServeOptions,
  secret: string,
): () => void {
  const { stallMs, maxBytes } = options.backlog ?? { stallMs: STALL_MS, maxBytes: MAX_BACKLOG };
  // A stream reports progress only as whole writes finish, and batches what is
  // buffered into one; so lines go out in slices, each once the last has drained.
  const held: Buffer[] = [];
  let heldBytes = 0;
  let progressAt = Date.now();
  let dropped = false;
  const pump = () => {
    while (held.length && !output.writableNeedDrain) {
      const slice = held.shift()!;
      heldBytes -= slice.length;
      output.write(slice);
    }
  };
  output.on('drain', () => {
    progressAt = Date.now();
    pump();
  });
  const write = (line: string) => {
    if (dropped) return;
    const backlog = heldBytes + (output.writableLength ?? 0);
    if (backlog === 0) progressAt = Date.now();
    if (backlog > maxBytes || Date.now() - progressAt > stallMs) {
      serverLog.warn('client stopped reading; dropping it', { backlog });
      dropped = true;
      stop();
      output.destroy?.();
      return;
    }
    const bytes = Buffer.from(line);
    for (let at = 0; at < bytes.length; at += WRITE_SLICE) held.push(bytes.subarray(at, at + WRITE_SLICE));
    heldBytes += bytes.length;
    pump();
  };
  let unsubscribe: (() => void) | null = null;
  let stopped = false;
  const stop = () => {
    stopped = true;
    unsubscribe?.();
  };
  const reader = new LineReader(input);
  reader.on('message', (message) => {
    if (stopped) return;
    if (!unsubscribe) {
      if (message && typeof message === 'object' && 'auth' in message && sameSecret(message.auth, secret)) {
        unsubscribe = onPush((channel, args) => write(encode({ push: channel, args })));
        return;
      }
      serverLog.warn('refused a client without the secret');
      stop();
      output.destroy?.();
      return;
    }
    if ('call' in message) {
      if (options.closing?.()) return;
      const route = options.route ?? invoke;
      const { id, rid } = message;
      void answerOnce(rid, () =>
        Promise.resolve()
          .then(() => route(message.call, message.args))
          .then(
            (ok): Reply => ({ ok: ok ?? null }),
            (error: unknown): Reply => ({ error: error instanceof Error ? error.message : String(error) }),
          ),
      ).then((reply) => {
        if ('error' in reply && options.closing?.()) return;
        const line = encode({ id, ...reply });
        if (rid && line.length > KEEP_RESULT_BYTES) recentCalls.delete(rid);
        write(line);
      });
    } else if ('send' in message) {
      try {
        (options.sendRoute ?? send)(message.send, message.args);
      } catch (error) {
        serverLog.warn('send failed', { channel: message.send, error: String(error) });
      }
    }
  });
  input.on('close', stop);
  input.on('end', stop);
  write(encode({ hello: hello(options) }));
  return stop;
}

export function listen(socketPath: string, options: ServeOptions): Promise<net.Server> {
  // A client reads it before it connects, so it is there before the socket is.
  ensureSecret();
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      socket.on('error', () => socket.destroy());
      serveStream(socket, socket, options, ensureSecret());
    });
    server.once('error', reject);
    const old = process.umask(0o077);
    server.listen(socketPath, () => {
      process.umask(old);
      fs.chmodSync(socketPath, 0o600);
      resolve(server);
    });
  });
}
