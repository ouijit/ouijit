import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { output, shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-ouid-service-');
const userData = path.join(root, 'data');
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

describe('ouid', () => {
  test('keeps terminals and card layouts running across its own restarts, and an asked-for restart exits to be started again', async () => {
    ouid = await startOuid(userData);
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

    // With no chat mid-turn, a restart goes at once, with the status that asks to be started again.
    await connection.invoke('ouid:restart', []);
    expect(await ouid.exited).toBe(75);
    ouid = await startOuid(userData);
    const still = (await ouid.connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[];
    expect(still.map((s) => s.ptyId)).toEqual([spawned.ptyId]);
  }, 60_000);
});
