import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { connectSocket } from '../../../ouid/wire';
import { getOuidDir, getOuidSocketPath, setUserDataPath } from '../../../paths';
import { output, shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import { writeFakeExecutable } from '../../fakeExecutable';

const root = tmpDir('ouijit-ouid-service-');
const userData = path.join(root, 'data');
let ouid: OuidProcess | undefined;

// Claude stands in as a process that never answers: what is under test is that its chat comes back.
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
writeFakeExecutable(
  path.join(bin, 'claude'),
  '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.0 (Claude Code)" || exec sleep 60\n',
);
const withClaude = { PATH: `${bin}:${process.env.PATH}` };

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

describe('ouid', () => {
  test('keeps terminals, card layouts and chats across its own restarts and updates', async () => {
    ouid = await startOuid(userData, withClaude);
    let { connection } = ouid;
    execFileSync('git', ['init', '-q'], { cwd: root });
    expect(await connection.invoke('add-project', [root])).toMatchObject({ success: true });
    const spawned = (await connection.invoke('pty:spawn', [{ cwd: root, projectPath: root, cols: 80, rows: 24 }])) as {
      ptyId: string;
    };
    const first = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, 'echo before-$((40+2))\r']);
    await first.waitFor('before-42');
    connection.send('card:set-state', [spawned.ptyId, { focusedAt: 7, ui: { panels: [], tags: ['kept'] } }]);
    await new Promise((resolve) => setTimeout(resolve, 700));

    // Stopped and started again, as an update or a crash does: the shell is the same one, and still listening.
    expect(await ouid.stop()).toBe(0);
    // Every exit says why, in the log a user sends with a bug report.
    const exits = fs
      .readFileSync(path.join(userData, 'ouid', 'ouid.log'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('"msg":"exited"'));
    expect(exits.at(-1)).toContain('"reason":"received SIGTERM"');
    ouid = await startOuid(userData);
    connection = ouid.connection;
    const sessions = (await connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[];
    expect(sessions.map((s) => s.ptyId)).toEqual([spawned.ptyId]);
    const replay = (await connection.invoke('pty:reconnect', [spawned.ptyId])) as { bufferedOutput: string };
    expect(replay.bufferedOutput).toContain('before-42');
    const after = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, 'echo after-$((40+3))\r']);
    await after.waitFor('after-43');
    expect(await connection.invoke('card:states', [])).toEqual({
      [spawned.ptyId]: { focusedAt: 7, ui: { panels: [], tags: ['kept'] } },
    });

    const chat = { id: 'pty-chat', agent: 'claude', projectPath: root, cwd: root, taskId: null, eager: true };
    await connection.invoke('chat:start', [chat]);

    // With no chat mid-turn, a restart goes at once, with the status that asks to be started again.
    await connection.invoke('ouid:restart', []);
    expect(await ouid.exited).toBe(75);
    ouid = await startOuid(userData, withClaude);
    const still = (await ouid.connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[];
    expect(still.map((s) => s.ptyId)).toEqual([spawned.ptyId]);
    const live = (await ouid.connection.invoke('chat:list-live', [])) as { id: string }[];
    expect(live.map((c) => c.id)).toEqual([chat.id]);

    // Before an update installs, ouid goes with a status that is not started again, and leaves the terminal running.
    await ouid.connection.invoke('ouid:stop-for-update', []);
    expect(await ouid.exited).toBe(0);
    ouid = await startOuid(userData, withClaude);
    const kept = (await ouid.connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[];
    expect(kept.map((s) => s.ptyId)).toEqual([spawned.ptyId]);

    // Its project removed while they ran on, by an ouid that left them running: they end when ouid starts.
    await ouid.connection.invoke('ouid:stop-for-update', []);
    expect(await ouid.exited).toBe(0);
    const db = new Database(path.join(userData, 'ouijit.db'));
    db.prepare('DELETE FROM projects WHERE path = ?').run(root);
    db.close();
    ouid = await startOuid(userData, withClaude);
    expect(await ouid.connection.invoke('pty:get-active-sessions', [])).toEqual([]);
    expect(await ouid.connection.invoke('chat:list-live', [])).toEqual([]);
  }, 60_000);

  test('one ouid serves a user data however many start at once, and a terminal for a machine it does not know is refused', async () => {
    const shared = path.join(root, 'shared');
    setUserDataPath(shared);
    const claimed: string[] = [];
    const watcher = fs.watch(getOuidDir(), (_event, name) => {
      if (name !== 'serving.pid') return;
      try {
        claimed.push(fs.readFileSync(path.join(getOuidDir(), name), 'utf8'));
      } catch {
        // Gone again: a stale claim removed, or a server stopping.
      }
    });
    const started = await Promise.all(Array.from({ length: 8 }, () => startOuid(shared)));
    await new Promise((resolve) => setTimeout(resolve, 2000));
    watcher.close();
    expect(started.filter((o) => o.child.exitCode === null)).toHaveLength(1);
    expect(claimed).not.toHaveLength(0);
    expect(claimed.every((pid) => /^\d+$/.test(pid))).toBe(true);
    const serving = started.find((o) => o.child.exitCode === null)!;
    expect(
      await serving.connection.invoke('pty:spawn', [{ cwd: 'ssh://nowhere/home/me', cols: 80, rows: 24 }]),
    ).toMatchObject({ success: false, error: expect.stringContaining('Not connected') });
    await shutDown(serving);
    for (const o of started) o.connection.close();
  }, 60_000);

  test('every client hears a terminal end, and a kill reads as one', async () => {
    const own = await startOuid(path.join(root, 'ends'));
    const other = await connectSocket(getOuidSocketPath(), { timeoutMs: 2000 });
    const exits = new Map<string, unknown[]>();
    other.onPush((channel, args) => channel.startsWith('pty:exit:') && exits.set(channel.slice(9), args));
    const spawn = async () =>
      ((await own.connection.invoke('pty:spawn', [{ cwd: root, cols: 80, rows: 24 }])) as { ptyId: string }).ptyId;
    const heard = async (ptyId: string) => {
      const deadline = Date.now() + 10_000;
      while (!exits.has(ptyId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      return exits.get(ptyId);
    };

    try {
      const exiting = await spawn();
      own.connection.send('pty:write', [exiting, 'exit 3\r']);
      expect(await heard(exiting)).toEqual([3]);

      const killed = await spawn();
      own.connection.send('pty:kill', [killed]);
      expect(await heard(killed)).toEqual([129, { killed: true }]);
    } finally {
      other.close();
      await shutDown(own);
    }
  }, 60_000);
});
