import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until, type Ouid } from '../harness/ouid';

interface Trigger {
  words: string;
  address?: string;
  kept?: { since: number | null; restarts: number; detail?: string };
}

interface Automation {
  id: string;
  triggers: Trigger[];
  secret?: string;
}

interface Delivery {
  source: string;
  words: string;
  status: string;
  caller: unknown;
}

async function automation<T = Automation>(ouid: Ouid, args: string[]): Promise<T> {
  return ouid.run<T>(['automation', ...args]);
}

const deliveries = async (ouid: Ouid, id: string) =>
  (await automation<Delivery[]>(ouid, ['logs', id, '--deliveries'])).map((d) => [d.source, d.words, d.status]);

describe('Ouijit events', () => {
  test('a task moving and a hook failing reach the automations whose filters they match, with what happened', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid, 'meza');
    const create = (name: string, ...on: string[]) =>
      ouid.run<Automation>(['--project', project, 'automation', 'create', name, '--run', 'true', ...on]);
    const review = await create('Review handoff', '--on', 'task-moved', '--in', project, '--to', 'in_review');
    const anywhere = await ouid.run<Automation>([
      'automation',
      'create',
      'Any move',
      '--run',
      'true',
      '--on',
      'task-moved',
    ]);
    const hooks = await create('Start hooks', '--on', 'hook-failed', '--in', project, '--hook', 'start');

    const task = async (name: string) =>
      (await ouid.call<{ task: { taskNumber: number } }>('task:create', project, name)).task.taskNumber;
    const handedOff = await task('Hand off');
    const begun = await task('Begin');
    expect(await ouid.call('task:set-status', project, handedOff, 'in_review')).toMatchObject({ success: true });
    expect(await ouid.call('task:set-status', project, begun, 'in_progress')).toMatchObject({ success: true });
    await until('both moves reached the automation filtering on none', async () =>
      (await deliveries(ouid, anywhere.id)).length >= 2 ? true : undefined,
    );
    expect(await deliveries(ouid, review.id)).toEqual([['event', `T-${handedOff} moved to In review`, 'accepted']]);
    expect(await deliveries(ouid, anywhere.id)).toEqual([
      ['event', `T-${begun} moved to In progress`, 'accepted'],
      ['event', `T-${handedOff} moved to In review`, 'accepted'],
    ]);

    await ouid.call('automations:hook-failed', project, handedOff, 'review', `T-${handedOff}`, 1);
    await ouid.call('automations:hook-failed', project, 9, 'start', 'T-9', 2);
    await until('the start hook failing reached its automation', async () =>
      (await deliveries(ouid, hooks.id)).length >= 1 ? true : undefined,
    );
    expect(await deliveries(ouid, hooks.id)).toEqual([['event', 'Start hook failed on T-9', 'accepted']]);
    // Moved by the app, outside any call: no one this machine can name.
    const callers = [
      ...(await automation<Delivery[]>(ouid, ['logs', anywhere.id, '--deliveries'])),
      ...(await automation<Delivery[]>(ouid, ['logs', hooks.id, '--deliveries'])),
    ].map((d) => d.caller);
    expect(callers).toEqual([null, null, null]);
  });
});

describe('a schedule', () => {
  test('resumed, wakes a run when it next comes due, and says when it runs after that', async () => {
    const ouid = await startOuid();
    const def = await automation(ouid, [
      'create',
      'Tick',
      '--every',
      '1m',
      '--sandbox',
      'host',
      '--run',
      'echo "woke by $OUIJIT_WOKE"',
      '--paused',
    ]);
    const due = (await automation<{ next: number }>(ouid, ['resume', def.id])).next;
    const run = await until(
      'the schedule ran',
      async () => {
        const runs = await automation<
          Array<{
            outcome: string;
            woke: string;
            wokeSource: string;
            wokeKey: string | null;
            summary: string;
            startedAt: number;
          }>
        >(ouid, ['logs', def.id]);
        return runs.find((r) => r.outcome !== 'running');
      },
      70_000,
    );
    expect(run).toMatchObject({
      outcome: 'done',
      woke: 'Schedule',
      wokeSource: 'schedule',
      wokeKey: null,
      summary: 'woke by Schedule',
    });
    expect(run.startedAt).toBeGreaterThanOrEqual(due);
    expect((await automation<{ next: number }>(ouid, ['get', def.id])).next).toBeGreaterThan(due);
    expect(await deliveries(ouid, def.id)).toEqual([['schedule', 'Schedule', 'accepted']]);
  }, 80_000);
});

describe('a URL', () => {
  test('takes a call with its secret, once per idempotency key, and only for an automation that has one', async () => {
    const ouid = await startOuid();
    const created = await automation(ouid, [
      'create',
      'Failed payments',
      '--run',
      'true',
      '--sandbox',
      'host',
      '--endpoint',
      '--url',
    ]);
    await automation(ouid, ['create', 'Inbox', '--run', 'true', '--endpoint']);
    expect(created.secret).toMatch(/^ouat_/);
    const address = created.triggers[0].address!;
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/automations\/failed-payments$/);

    const call = (id: string, init: { secret?: string; key?: string; body?: string } = {}) =>
      fetch(address.replace(/[^/]+$/, id), {
        method: 'POST',
        headers: {
          ...(init.secret && { Authorization: `Bearer ${init.secret}` }),
          ...(init.key && { 'Idempotency-Key': init.key }),
        },
        body: init.body ?? '{"type":"invoice.payment_failed"}',
      }).then(async (res) => [res.status, ((await res.json()) as { status?: string }).status]);

    const secret = created.secret!;
    expect(await call(created.id)).toEqual([401, undefined]);
    expect(await call(created.id, { secret: 'ouat_wrong' })).toEqual([401, undefined]);
    expect(await call('inbox', { secret })).toEqual([404, undefined]);
    expect(await call(created.id, { secret, key: 'evt_1' })).toEqual([202, 'accepted']);
    expect(await call(created.id, { secret, key: 'evt_1' })).toEqual([200, 'duplicate']);
    expect(await call(created.id, { secret, body: 'x'.repeat(300 * 1024) })).toEqual([413, undefined]);
    await automation(ouid, ['pause', created.id]);
    expect(await call(created.id, { secret, key: 'evt_2' })).toEqual([409, 'paused']);
    expect(await deliveries(ouid, created.id)).toEqual([
      ['url', 'URL', 'paused'],
      ['url', 'URL', 'duplicate'],
      ['url', 'URL', 'accepted'],
    ]);
    const callers = (await automation<Delivery[]>(ouid, ['logs', created.id, '--deliveries'])).map((d) => d.caller);
    expect(callers).toEqual([null, null, null]);

    const rotated = await automation<{ secret: string }>(ouid, ['secret', created.id, '--rotate']);
    expect(await call(created.id, { secret, key: 'evt_3' })).toEqual([401, undefined]);
    expect(await call(created.id, { secret: rotated.secret, key: 'evt_3' })).toEqual([409, 'paused']);
  });
});

describe('a kept command', () => {
  test('runs while its automation is active, with a way to call it, restarts when it exits, and stops on pause', async () => {
    const ouid = await startOuid();
    const def = await automation(ouid, [
      'create',
      'Mail watcher',
      '--instructions',
      'File what came.',
      '--sandbox',
      'host',
      '--endpoint',
      '--keep-running',
      'echo "up, token ${OUIJIT_API_TOKEN:+given}"; exit 3',
    ]);
    const kept = () => automation<{ lines: string[]; running: boolean }>(ouid, ['logs', def.id, '--kept']);
    const lines = await until('it ran twice', async () => {
      const { lines } = await kept();
      return lines.length >= 4 ? lines : undefined;
    });
    expect(lines.slice(0, 4)).toEqual(['up, token given', '! exited with 3', 'up, token given', '! exited with 3']);
    expect((await automation(ouid, ['get', def.id])).triggers[0].kept?.restarts).toBeGreaterThan(0);

    await automation(ouid, ['pause', def.id]);
    expect(await kept()).toEqual({ lines: [], running: false });
    await automation(ouid, ['create', 'No command', '--run', 'true', '--endpoint']);
    const none = await ouid.cli(['automation', 'logs', 'no-command', '--kept']);
    expect(none.code).not.toBe(0);
    expect(none.stderr + none.stdout).toMatch(/keeps no command/);
  });
});
