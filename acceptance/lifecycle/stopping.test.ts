import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { addProject, createWorld, sleep, socketPathFor, startOuid, until, type Ouid } from '../harness/ouid';
import { Connection } from '../harness/wire';
import { RawClient } from './raw';

interface Status {
  version: string;
  pid: number;
  apiPort: number;
  draining: boolean;
}

const status = (ouid: Ouid) => ouid.call<Status>('ouid:status');

async function busyChat(ouid: Ouid, project: string, id: string): Promise<void> {
  await ouid.call('chat:start', { id, agent: 'acp', projectPath: project, cwd: project, taskId: null });
  await ouid.call('chat:prompt', id, { text: `work for ${id}` }, 'auto');
  await until(
    `${id} is mid-turn`,
    async () => (await ouid.call<{ info: { status: string } }>('chat:snapshot', id)).info.status === 'running',
  );
}

async function taskNames(ouid: Ouid, project: string): Promise<string[]> {
  const tasks = await ouid.run<Array<{ name: string }>>(['task', 'list', '--project', project]);
  return tasks.map((task) => task.name).sort();
}

describe('stopping ouid', () => {
  test('a restart answers at once and waits for running turns, can be called off, and exits to be started again', async () => {
    const world = createWorld();
    const ouid = await startOuid(world);
    const before = await status(ouid);
    expect(before).toEqual({
      version: ouid.hello.version,
      pid: ouid.child.pid,
      apiPort: Number(new URL((await ouid.api()).url).port),
      draining: false,
    });
    expect(ouid.hello.draining).toBe(false);

    const project = await addProject(ouid);
    const agent = await fakeAcpAgent(ouid);
    await busyChat(ouid, project, 'pty-busy');

    await ouid.call('ouid:restart');
    expect(await status(ouid)).toMatchObject({ draining: true });
    const late = await Connection.connect(socketPathFor(world.userData));
    expect(late.hello.draining).toBe(true);
    late.close();
    await sleep(500);
    expect(ouid.child.exitCode).toBeNull();

    expect(await ouid.call('ouid:cancel-restart')).toBe(true);
    expect(await status(ouid)).toMatchObject({ draining: false });
    expect(await ouid.call('ouid:cancel-restart')).toBe(false);

    await ouid.call('ouid:restart');
    agent.release('pty-busy');
    expect(await ouid.exited).toBe(75);

    const next = await startOuid(world);
    expect(await status(next)).toMatchObject({ apiPort: before.apiPort, draining: false });
    const snapshot = await next.call<{ nodes: Array<{ kind: string; text?: string }> }>('chat:snapshot', 'pty-busy');
    expect(snapshot.nodes.filter((node) => node.kind === 'assistant_message').map((node) => node.text)).toEqual([
      'reply 1',
    ]);
  });

  test('stopping for an update replies once running turns end, exits for good, and answers nothing after', async () => {
    const world = createWorld();
    const ouid = await startOuid(world);
    const project = await addProject(ouid);
    const agent = await fakeAcpAgent(ouid);
    await busyChat(ouid, project, 'pty-busy');

    let replied = false;
    const stopping = ouid.call('ouid:stop-for-update').then(() => (replied = true));
    await until('ouid drains', async () => (await status(ouid)).draining);
    await sleep(500);
    expect(replied).toBe(false);
    expect(ouid.child.exitCode).toBeNull();

    const raw = await RawClient.connect(socketPathFor(world.userData));
    agent.release('pty-busy');
    await stopping;
    const rid = randomUUID();
    expect(await raw.call('task:create', [project, 'Sent while it went'], rid)).toBeUndefined();
    expect(await ouid.exited).toBe(0);

    const next = await startOuid(world);
    const retried = await RawClient.connect(socketPathFor(world.userData));
    const again = await RawClient.connect(socketPathFor(world.userData));
    const replies = await Promise.all([
      retried.call('task:create', [project, 'Sent while it went'], rid),
      again.call('task:create', [project, 'Sent while it went'], rid),
    ]);
    expect(replies[0]).toEqual(replies[1]);
    expect(replies[0]).toMatchObject({ ok: { success: true } });
    expect(await taskNames(next, project)).toEqual(['Sent while it went']);
    retried.close();
    again.close();
  });

  test('a signal stops it at once, mid-turn, with a clean exit', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    await fakeAcpAgent(ouid);
    await busyChat(ouid, project, 'pty-busy');
    const startedAt = Date.now();
    expect(await ouid.stop()).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(5000);
  });

  test('a second ouid on a world one already serves leaves it be', async () => {
    const world = createWorld();
    const serving = await startOuid(world);
    const project = await addProject(serving);
    const second = await startOuid(world);
    expect(await second.exited).toBe(0);
    expect(second.hello.pid).toBe(serving.child.pid);
    expect(serving.child.exitCode).toBeNull();
    expect((await status(serving)).pid).toBe(serving.child.pid);
    expect(await serving.call('get-projects')).toEqual([expect.objectContaining({ path: project })]);
  });

  test('of several ouids started on one world at once, one serves and the rest leave', async () => {
    const shared = createWorld();
    const started = await Promise.all([startOuid(shared), startOuid(shared), startOuid(shared)]);
    await until('all but one leave', () => started.filter((o) => o.child.exitCode === null).length === 1);
    const pids = new Set(started.map((o) => o.hello.pid));
    expect(pids).toEqual(new Set([started.find((o) => o.child.exitCode === null)!.child.pid]));
    expect(await started[0].call('pty:spawn', { cwd: 'ssh://nowhere/home/me', cols: 80, rows: 24 })).toMatchObject({
      success: false,
      error: expect.stringContaining('Not connected'),
    });
  });
});
