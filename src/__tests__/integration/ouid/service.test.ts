import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { output, pids, shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-service-');
const userData = path.join(root, 'data');
let ouid: OuidProcess | undefined;

// Claude stands in as a process that never answers: what is under test is that its chat comes back.
const bin = path.join(root, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(
  path.join(bin, 'claude'),
  '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.0 (Claude Code)" || exec sleep 60\n',
  { mode: 0o755 },
);
const withClaude = { PATH: `${bin}:${process.env.PATH}` };

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

describe('ouid', () => {
  test('keeps terminals, card layouts and chats across its own restarts and updates', async () => {
    ouid = await startOuid(userData, withClaude);
    let { connection } = ouid;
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
  }, 60_000);

  test('ends its terminals and exits once its app is deleted and no window is connected', async () => {
    const app = path.join(root, 'app', 'ouijit');
    fs.mkdirSync(path.dirname(app));
    fs.writeFileSync(app, '');
    const orphan = await startOuid(path.join(root, 'orphaned'), { OUIJIT_E2E_APP_GONE_MS: '300' }, [`--app=${app}`]);
    const spawned = (await orphan.connection.invoke('pty:spawn', [
      { cwd: root, projectPath: root, cols: 80, rows: 24 },
    ])) as { ptyId: string };
    const printed = output(orphan.connection, spawned.ptyId);
    orphan.connection.send('pty:write', [spawned.ptyId, 'echo shell-$$\r']);
    await printed.waitFor('shell-');
    const shell = /shell-(\d+)/.exec(printed.text())![1];

    // Deleted while a window is still connected, as when a newer build is unpacked over it: it stays.
    fs.rmSync(path.dirname(app), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(orphan.child.exitCode).toBe(null);

    orphan.connection.close();
    expect(await orphan.exited).toBe(0);
    expect(pids(`ouijit-holder.*${spawned.ptyId.split('-').at(-1)}`)).toBe('');
    expect(() => process.kill(Number(shell), 0)).toThrow();
    const log = fs.readFileSync(path.join(root, 'orphaned', 'ouid', 'ouid.log'), 'utf8');
    expect(log).toContain(`its app, ${app}, is gone`);
  }, 30_000);
});
