import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { OuidClient } from '../ouid/client';
import { connect, connectSocket, encode, GENERATION, LineReader, type Connection, type Hello } from '../ouid/wire';

const servers: net.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function serve(version: string): Promise<() => Promise<Connection>> {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-client-')), 'ouid.sock');
  const hello: Hello = {
    generation: GENERATION,
    id: 'id',
    version,
    pid: process.pid,
    host: 'here',
    invoke: ['echo'],
    send: [],
    draining: false,
  };
  const server = net.createServer((connection) => {
    connection.write(encode({ hello }));
    new LineReader(connection).on('message', (message) => {
      if ('call' in message) connection.write(encode({ id: message.id, ok: message.args[0] }));
    });
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(socket, () => resolve(() => connectSocket(socket))));
}

describe('the app’s client of ouid', () => {
  test('talks to an ouid it accepts, and neither talks to nor starts another in place of one it refuses', async () => {
    const accepts = (hello: Hello) => hello.version !== '2.0.0';
    let starts = 0;
    const start = async () => void starts++;

    const same = new OuidClient(await serve('1.0.0'), start, accepts);
    expect(await same.invoke('echo', ['hi'])).toBe('hi');
    expect(same.refused).toBeNull();
    same.close();

    const newer = new OuidClient(await serve('2.0.0'), start, accepts);
    await expect(newer.ready()).rejects.toThrow('another version (2.0.0)');
    expect(newer.refused?.version).toBe('2.0.0');
    await expect(newer.invoke('echo', ['hi'])).rejects.toThrow('another version (2.0.0)');
    expect(starts).toBe(0);
  });

  test('starts another when the one it reached goes before saying hello', async () => {
    const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouid-client-')), 'ouid.sock');
    const dying = net.createServer((connection) => connection.end());
    await new Promise<void>((resolve) => dying.listen(socket, resolve));
    let starts = 0;
    const client = new OuidClient(
      () => connectSocket(socket),
      async () => {
        starts++;
        dying.close();
      },
    );
    client.send('echo', ['hi']);
    await vi.waitFor(() => expect(starts).toBe(1));
    client.close();
  });

  test('a call over a process that stopped reading fails, rather than taking the caller down', async () => {
    const hello = encode({
      hello: {
        generation: GENERATION,
        id: 'id',
        version: '1.0.0',
        pid: 1,
        host: 'there',
        invoke: [],
        send: [],
        draining: false,
      },
    });
    const script = `require('node:fs').closeSync(0); process.stdout.write(${JSON.stringify(hello)}); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'ignore'] });
    try {
      const connection = await connect(child.stdout, child.stdin);
      await expect(connection.invoke('echo', ['x'.repeat(1 << 20)])).rejects.toThrow();
    } finally {
      child.kill();
    }
  });

  test('what ouid writes after an answer reaches the caller after the caller has the answer, even in one chunk', async () => {
    const fromOuid = new PassThrough();
    const toOuid = new PassThrough();
    const hello: Hello = {
      generation: GENERATION,
      id: 'id',
      version: '1.0.0',
      pid: 1,
      host: 'here',
      invoke: ['pty:reconnect'],
      send: [],
      draining: false,
    };
    fromOuid.write(encode({ hello }));
    const connection = await connect(fromOuid, toOuid);
    const heard: string[] = [];
    connection.onPush((channel) => heard.push(channel));
    for (const ptyId of ['pty-1', 'pty-2']) {
      void connection.invoke('pty:reconnect', [ptyId]).then(() => heard.push(`answer ${ptyId}`));
    }
    const push = (channel: string) => encode({ push: channel, args: [0] });
    const answer = (id: number) => encode({ id, ok: { success: true } });
    fromOuid.write(push('pty:data:pty-1') + answer(1) + push('pty:exit:pty-1') + answer(2) + push('pty:exit:pty-2'));

    await vi.waitFor(() => expect(heard).toHaveLength(5));
    expect(heard).toEqual(['pty:data:pty-1', 'answer pty-1', 'pty:exit:pty-1', 'answer pty-2', 'pty:exit:pty-2']);
    connection.close();
  });
});
