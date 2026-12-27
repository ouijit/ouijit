import * as net from 'node:net';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { OuidClient } from '../../../ouid/client';
import { listen } from '../../../ouid/server';
import { pushRaw } from '../../../ipc/helpers';
import { connectOuid, ensureSecret } from '../../../ouid/secret';
import { connectSocket, encode } from '../../../ouid/wire';
import { setUserDataPath } from '../../../paths';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-reconnect-');
const running: OuidProcess[] = [];
const clients: OuidClient[] = [];

afterAll(async () => {
  for (const client of clients) client.close();
  for (const ouid of running) await shutDown(ouid);
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await wait(20);
  }
}

describe('the app’s calls to ouid', () => {
  test('ride out ouid being killed, and being replaced for an update, with calls in flight', async () => {
    const userData = path.join(root, 'data');
    running.push(await startOuid(userData));
    const latest = () => running.at(-1)!;
    let startedAt = 0;
    const client = new OuidClient(
      () => connectOuid(userData, { timeoutMs: 5000 }),
      async () => {
        startedAt = Date.now();
        running.push(await startOuid(userData));
      },
    );
    clients.push(client);
    const status = () => client.invoke('ouid:status', []) as Promise<{ pid: number }>;
    const first = latest();
    expect((await status()).pid).toBe(first.child.pid);

    // Stopped first, so the calls are surely sent and unanswered when it dies.
    first.child.kill('SIGSTOP');
    const inFlight = Array.from({ length: 5 }, status);
    await wait(200);
    first.child.kill('SIGKILL');
    await first.exited;
    client.send('card:set-state', ['pty-kept', { focusedAt: 3 }]);
    const second = await Promise.all(inFlight);
    expect(latest()).not.toBe(first);
    expect(second.map((s) => s.pid)).toEqual(Array(5).fill(latest().child.pid));
    expect(await client.invoke('card:states', [])).toEqual({ 'pty-kept': { focusedAt: 3 } });

    // Asked to exit for good, the next one is started as soon as it goes: nothing else would start it.
    const old = latest();
    const goneAt = old.exited.then(() => Date.now());
    const during: Promise<{ pid: number }>[] = [];
    const stopping = client.invoke('ouid:stop-for-update', []);
    while (old.child.exitCode === null) {
      during.push(status());
      await wait(5);
    }
    await stopping;
    during.push(status());
    const answers = await Promise.all(during);
    expect(latest()).not.toBe(old);
    expect(answers.at(-1)!.pid).toBe(latest().child.pid);
    expect(answers.every((a) => a.pid === old.child.pid || a.pid === latest().child.pid)).toBe(true);
    expect(startedAt - (await goneAt)).toBeLessThan(500);
  }, 60_000);

  test('run once across a dropped connection, wait out a slow reader, drop a stalled one, and give up at the deadline', async () => {
    setUserDataPath(path.join(root, 'in-process'));
    const socketPath = path.join(root, 'in-process.sock');
    const sockets: net.Socket[] = [];
    let runs = 0;
    const server = await listen(socketPath, {
      version: '1.0.0',
      draining: () => false,
      backlog: { stallMs: 1000, maxBytes: 512 * 1024 * 1024 },
      route: async (channel) => {
        if (channel === 'chunk') return 'x'.repeat(1024 * 1024);
        if (channel === 'never') return new Promise(() => undefined);
        runs++;
        for (const socket of sockets) socket.destroy();
        await wait(100);
        return 'done';
      },
    });
    server.on('connection', (socket) => sockets.push(socket));
    const pushing = setInterval(() => pushRaw('tick', []), 50);
    const client = new OuidClient(
      () => connectSocket(socketPath, { secret: ensureSecret() }),
      async () => undefined,
      undefined,
      1500,
    );
    clients.push(client);

    expect(await client.invoke('work', [])).toBe('done');
    expect(runs).toBe(1);

    const rawClient = async () => {
      const socket = net.connect(socketPath);
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write(encode({ auth: ensureSecret() }));
      for (let i = 0; i < 8; i++) socket.write(`${JSON.stringify({ id: i, call: 'chunk', args: [] })}\n`);
      return { socket, served: () => sockets.at(-1)! };
    };

    // 8 MB read at 4 MB/s: always behind, never stalled.
    const slow = await rawClient();
    let received = 0;
    const startedAt = Date.now();
    slow.socket.on('data', (chunk) => {
      received += chunk.length;
      const ahead = received / 4_000 - (Date.now() - startedAt);
      if (ahead > 0) {
        slow.socket.pause();
        setTimeout(() => slow.socket.resume(), ahead);
      }
    });
    await until(() => received > 8 * 1024 * 1024);
    expect(slow.served().destroyed).toBe(false);
    slow.socket.destroy();

    const stalled = await rawClient();
    stalled.socket.pause();
    const stalledAt = Date.now();
    await until(() => stalled.served().destroyed);
    expect(Date.now() - stalledAt).toBeGreaterThanOrEqual(1000);
    stalled.socket.destroy();

    const calledAt = Date.now();
    const never = client.invoke('never', []).catch((error: Error) => error);
    await wait(100);
    server.close();
    for (const socket of sockets) socket.destroy();
    const failure = await never;
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('not answering');
    expect(Date.now() - calledAt).toBeGreaterThanOrEqual(1500);
    clearInterval(pushing);
  }, 60_000);
});
