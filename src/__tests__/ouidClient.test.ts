import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { OuidClient } from '../ouid/client';
import { connect, encode, GENERATION, LineReader, type Hello } from '../ouid/wire';

const servers: net.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

function serve(version: string): Promise<string> {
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
  return new Promise((resolve) => server.listen(socket, () => resolve(socket)));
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
});
