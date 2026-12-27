import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { attachHolder, endStartingHolders, holderToken, spawnHolder } from '../../../ouid/holderLink';
import { compiled } from '../../fakeExecutable';
import { tmpDir } from './ouidProcess';

const root = tmpDir('ouijit-holder-');
const token = holderToken();

/** macOS's own answer to which process is held responsible for each pid. */
function responsibleFor(pids: number[]): number[] {
  const binary = compiled(
    '#include <stdio.h>\n#include <stdlib.h>\n#include <unistd.h>\n' +
      'int responsibility_get_pid_responsible_for_pid(pid_t pid);\n' +
      'int main(int argc, char **argv) { for (int i = 1; i < argc; i++) ' +
      'printf("%d\\n", responsibility_get_pid_responsible_for_pid(atoi(argv[i]))); return 0; }\n',
  );
  return execFileSync(binary, pids.map(String), { encoding: 'utf8' }).trim().split('\n').map(Number);
}

test('the terminal holder hands the next ouid the last megabyte of output, in order', async () => {
  const socketPath = path.join(root, 'tail.sock');
  const first = await spawnHolder({
    socketPath,
    token,
    cols: 80,
    rows: 24,
    cwd: root,
    file: '/bin/sh',
    args: ['-c', 'seq 1 300000; echo END; sleep 30'],
    env: { PATH: '/usr/bin:/bin' },
  });
  const chunks = [first.tail];
  first.link.on('output', (chunk) => chunks.push(chunk));
  first.link.start();
  await expect.poll(() => Buffer.concat(chunks.slice(-8)).toString('latin1'), { timeout: 15_000 }).toMatch(/END\r?\n$/);
  first.link.detach();

  const next = await attachHolder(socketPath, token);
  try {
    const all = Buffer.concat(chunks);
    expect(all.length).toBeGreaterThan(1024 * 1024);
    expect(next.tail.equals(all.subarray(all.length - 1024 * 1024))).toBe(true);
  } finally {
    next.link.release();
  }
});

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('a terminal whose socket is deleted ends once no ouid is attached, since none could attach again', async () => {
  const socketPath = path.join(root, 'gone.sock');
  const { link, welcome } = await spawnHolder({
    socketPath,
    token,
    cols: 80,
    rows: 24,
    cwd: root,
    file: '/bin/sh',
    args: ['-c', 'sleep 60'],
    env: { PATH: '/usr/bin:/bin' },
  });
  const holder = Number(execFileSync('pgrep', ['-f', socketPath], { encoding: 'utf8' }).trim());
  fs.rmSync(socketPath);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(running(holder)).toBe(true);

  link.detach();
  await expect.poll(() => running(holder) || running(welcome.pid), { timeout: 5000 }).toBe(false);
});

test('a closed terminal ends a program that ignores the hangup, with no ouid left to see to it, and one ouid never reached ends too', async () => {
  const deaf = (name: string, env: Record<string, string> = {}) => ({
    socketPath: path.join(root, `${name}.sock`),
    token,
    cols: 80,
    rows: 24,
    cwd: root,
    file: '/bin/sh',
    args: ['-c', 'trap "" HUP TERM; echo ready; while :; do sleep 1; done'],
    env: { PATH: '/usr/bin:/bin', ...env },
  });
  const ready = async (spec: ReturnType<typeof deaf>) => {
    const { link, welcome, tail } = await spawnHolder(spec);
    let output = tail.toString();
    link.on('output', (chunk) => (output += chunk.toString()));
    link.start();
    await expect.poll(() => output).toContain('ready');
    const holder = Number(execFileSync('pgrep', ['-f', spec.socketPath], { encoding: 'utf8' }).trim());
    return { link, gone: () => !running(holder) && !running(welcome.pid) };
  };

  const closed = await ready(deaf('closed'));
  closed.link.release();
  await expect.poll(closed.gone, { timeout: 10_000 }).toBe(true);

  const owner = spawn('/bin/sleep', ['60']);
  const owned = await ready(deaf('owned', { OUIJIT_E2E_OWNER: String(owner.pid) }));
  owned.link.detach();
  owner.kill('SIGKILL');
  await expect.poll(owned.gone, { timeout: 10_000 }).toBe(true);

  const starting = spawnHolder(deaf('starting'));
  endStartingHolders();
  await expect(starting).rejects.toThrow('exited');
  expect(fs.existsSync(path.join(root, 'starting.sock'))).toBe(false);

  // Nothing here runs between connecting and the holder's end, so the token is written to a closed socket.
  const reached = deaf('reached');
  const connect = net.Socket.prototype.connect;
  let endedOnceReached = false;
  const spy = vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args) {
    const socket = Reflect.apply(connect, this, args) as net.Socket;
    if (!endedOnceReached && fs.existsSync(reached.socketPath)) {
      endStartingHolders();
      const deadline = Date.now() + 5000;
      while (fs.existsSync(reached.socketPath) && Date.now() < deadline) continue;
      endedOnceReached = !fs.existsSync(reached.socketPath);
    }
    return socket;
  });
  try {
    await expect(spawnHolder(reached)).rejects.toThrow('exited');
    expect(endedOnceReached).toBe(true);
  } finally {
    spy.mockRestore();
  }
}, 40_000);

describe.skipIf(process.platform !== 'darwin')('the terminal holder on macOS', () => {
  test('answers for its program itself, rather than the app that started it, and leaves its environment alone', async () => {
    const socketPath = path.join(root, 'h.sock');
    const { link, welcome, tail } = await spawnHolder({
      socketPath,
      token,
      cols: 80,
      rows: 24,
      cwd: root,
      file: '/bin/sh',
      args: ['-c', 'echo "marker=[$OUIJIT_HOLDER_DISCLAIMED]"; sleep 30'],
      env: { PATH: '/usr/bin:/bin' },
    });
    let output = tail.toString('utf8');
    link.on('output', (chunk) => (output += chunk.toString('utf8')));
    link.start();
    try {
      await expect.poll(() => output).toContain('marker=[]');
      const holder = Number(execFileSync('pgrep', ['-f', socketPath], { encoding: 'utf8' }).trim());
      expect(responsibleFor([holder, welcome.pid])).toEqual([holder, holder]);
    } finally {
      link.release();
    }
  });
});
