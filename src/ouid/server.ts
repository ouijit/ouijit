import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import { invoke, invokeChannels, onPush, send, sendChannels } from '../ipc/helpers';
import { getLogger } from '../logger';
import { encode, GENERATION, LineReader, type Hello } from './wire';
import { ouidId } from './identity';

const serverLog = getLogger().scope('ouid');

/** A client this far behind on pushes has stopped reading; it reconnects and catches up from scratch. */
const MAX_BACKLOG = 32 * 1024 * 1024;

export interface ServeOptions {
  version: string;
  draining: () => boolean;
  /** Where a call goes; machines routes a remote project's calls to its own ouid. */
  route?: (channel: string, args: unknown[]) => Promise<unknown>;
  sendRoute?: (channel: string, args: unknown[]) => void;
  extraInvoke?: () => string[];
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

/** Serve one client over any duplex stream: a socket connection, or stdin/stdout for a bridge. */
export function serveStream(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream & { writableLength?: number; destroy?: () => void },
  options: ServeOptions,
): () => void {
  const write = (line: string) => {
    if ((output.writableLength ?? 0) > MAX_BACKLOG) {
      serverLog.warn('client stopped reading; dropping it');
      stop();
      output.destroy?.();
      return;
    }
    output.write(line);
  };
  const unsubscribe = onPush((channel, args) => write(encode({ push: channel, args })));
  const stop = () => unsubscribe();
  const reader = new LineReader(input);
  reader.on('message', (message) => {
    if ('call' in message) {
      const route = options.route ?? invoke;
      void Promise.resolve()
        .then(() => route(message.call, message.args))
        .then(
          (ok) => write(encode({ id: message.id, ok: ok ?? null })),
          (error: unknown) =>
            write(encode({ id: message.id, error: error instanceof Error ? error.message : String(error) })),
        );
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
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      socket.on('error', () => socket.destroy());
      serveStream(socket, socket, options);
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
