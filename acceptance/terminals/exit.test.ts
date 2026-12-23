import { describe, expect, test } from 'vitest';
import { addProject, socketPathFor, startOuid, type Ouid } from '../harness/ouid';
import { Connection } from '../harness/wire';
import { spawnTerminal } from './terminal';

const exitSeenBy = (client: Ouid['connection'], id: string) =>
  client.waitForPush<[number | null]>(`pty:exit:${id}`, () => true, 10_000);

describe('every client hears a terminal end', () => {
  // ouid drops a killed terminal's listeners before it exits, so pty:kill sends no pty:exit.
  test.fails(
    'whether its program exits or it is killed, from this client or another',
    async () => {
      const ouid = await startOuid();
      const project = await addProject(ouid);
      const other = await Connection.connect(socketPathFor(ouid.world.userData));
      try {
        const exiting = await spawnTerminal(ouid, { cwd: project });
        const heardExit = Promise.all([exitSeenBy(ouid.connection, exiting.id), exitSeenBy(other, exiting.id)]);
        exiting.write('exit 3');
        expect(await heardExit).toEqual([[3], [3]]);

        const killed = await spawnTerminal(ouid, { cwd: project });
        const heardKill = Promise.all([exitSeenBy(ouid.connection, killed.id), exitSeenBy(other, killed.id)]);
        ouid.send('pty:kill', killed.id);
        await heardKill;
      } finally {
        other.close();
      }
    },
    30_000,
  );
});
