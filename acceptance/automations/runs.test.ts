import { describe, expect, test } from 'vitest';
import { addProject, cliBin, command, startOuid, until, type Ouid } from '../harness/ouid';

interface Automation {
  id: string;
  folder: string;
  state: string;
  next: number | null;
  needsYou: boolean;
  failures: number;
}

interface Run {
  id: string;
  startedAt: number;
  outcome: 'running' | 'done' | 'failed' | 'interrupted';
  summary: string | null;
  sessionId: string | null;
  wokeKey: string | null;
  output: string | null;
  exitCode: number | null;
  caller: Caller | null;
}

interface Caller {
  session: string | null;
  run: string | null;
  automation: string | null;
}

interface Delivery {
  at: number;
  key: string;
  source: string;
  status: string;
  caller: Caller | null;
}

const automation = <T = Automation>(ouid: Ouid, args: string[]) => ouid.run<T>(['automation', ...args]);
const runs = (ouid: Ouid, id: string) => automation<Run[]>(ouid, ['logs', id]);

function ended(ouid: Ouid, id: string, key: string): Promise<Run> {
  return until(
    `the run woken by ${key} ended`,
    async () => (await runs(ouid, id)).find((run) => run.wokeKey === key && run.outcome !== 'running'),
    30_000,
  );
}

const shellQuote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

describe('a run with a command', () => {
  test('alone runs with no agent: Done on exit 0 with its last line, Failed on a non-zero exit, its output kept', async () => {
    const ouid = await startOuid();
    await automation(ouid, [
      'create',
      'Disk space',
      '--sandbox',
      'host',
      '--endpoint',
      '--run',
      'echo "woke by $OUIJIT_WOKE"; echo "payload $OUIJIT_PAYLOAD"; echo "42% used, 9G free"',
    ]);
    await automation(ouid, ['trigger', 'disk-space', '--payload', '{"disk":"/"}', '--id', 'one']);
    expect(await ended(ouid, 'disk-space', 'one')).toMatchObject({
      outcome: 'done',
      summary: '42% used, 9G free',
      sessionId: null,
      exitCode: 0,
      output: 'woke by CLI\npayload {"disk":"/"}\n42% used, 9G free\n',
    });

    await automation(ouid, ['edit', 'disk-space', '--run', 'echo "/ is 93% full" >&2; exit 3']);
    await automation(ouid, ['trigger', 'disk-space', '--id', 'two']);
    expect(await ended(ouid, 'disk-space', 'two')).toMatchObject({
      outcome: 'failed',
      summary: 'Exited 3: / is 93% full',
      exitCode: 3,
    });
    expect(await automation(ouid, ['get', 'disk-space'])).toMatchObject({ state: 'degraded', needsYou: true });

    const emptied = await ouid.cli(['automation', 'edit', 'disk-space', '--run', '']);
    expect(emptied.code).not.toBe(0);
    expect(emptied.stderr + emptied.stdout).toMatch(/a command, instructions, or both/);
  });

  test('names its run on what it triggers and on the event its task move raises', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid, 'meza');
    const [file, args] = command(cliBin, []);
    const cli = [file, ...args].map(shellQuote).join(' ');
    const at = shellQuote(project);
    await automation(ouid, [
      'create',
      'Callee',
      '--sandbox',
      'host',
      '--run',
      'true',
      '--endpoint',
      '--on',
      'task-moved',
      '--in',
      project,
      '--to',
      'in_review',
    ]);
    await automation(ouid, [
      'create',
      'Caller',
      '--sandbox',
      'host',
      '--endpoint',
      '--run',
      [
        `${cli} automation trigger callee --id from-caller`,
        `${cli} task create "Card from a run" --project ${at}`,
        `${cli} task start 1 --skip-hook --project ${at}`,
        `${cli} task set-status 1 in_review --skip-hook --project ${at}`,
      ].join(' && '),
    ]);

    await automation(ouid, ['trigger', 'caller', '--id', 'go']);
    const run = await ended(ouid, 'caller', 'go');
    expect(run).toMatchObject({ outcome: 'done' });
    expect(run.caller).toMatchObject({ run: null, automation: null });
    const byRun = { session: null, run: run.id, automation: 'caller' };

    const calls = await until('both calls reached the callee', async () => {
      const all = await automation<Delivery[]>(ouid, ['logs', 'callee', '--deliveries']);
      return all.length >= 2 ? all : undefined;
    });
    expect(calls.map((d) => [d.source, d.caller])).toEqual([
      ['event', byRun],
      ['cli', byRun],
    ]);
    const calleeRun = await until('the callee ran', async () =>
      (await runs(ouid, 'callee')).find((r) => r.outcome === 'done'),
    );
    expect(calleeRun.caller).toEqual(byRun);
  });
  // ouid leaves createdByRun and startedByRun unset, though the router means to record them.
  test.fails('records the run on a task its command creates and starts', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid, 'meza');
    const cli = command(cliBin, []).flat().map(shellQuote).join(' ');
    await automation(ouid, [
      'create',
      'Carder',
      '--sandbox',
      'host',
      '--endpoint',
      '--run',
      `${cli} task create-and-start "Card from a run" --skip-hook --project ${shellQuote(project)}`,
    ]);
    await automation(ouid, ['trigger', 'carder', '--id', 'go']);
    const run = await ended(ouid, 'carder', 'go');
    expect(run.outcome).toBe('done');
    expect(await ouid.run(['task', 'get', '1', '--project', project])).toMatchObject({
      createdByRun: run.id,
      startedByRun: run.id,
    });
  });
});

describe('a run that fails', () => {
  test('counts toward Degraded until seen, and the third in a row pauses it as Failed, in Inbox until resumed', async () => {
    const ouid = await startOuid();
    // An ACP agent with no command set fails as it starts.
    await automation(ouid, [
      'create',
      'Watch CI',
      '--agent',
      'acp',
      '--sandbox',
      'host',
      '--endpoint',
      '--instructions',
      'Look at CI.',
    ]);
    const fail = async (key: string) => {
      await automation(ouid, ['trigger', 'watch-ci', '--id', key]);
      return ended(ouid, 'watch-ci', key);
    };
    const first = await fail('one');
    expect(first.outcome).toBe('failed');
    expect(first.summary).toBeTruthy();
    const degraded = await automation(ouid, ['get', 'watch-ci']);
    expect(degraded).toMatchObject({ state: 'degraded', needsYou: true });
    await ouid.call('automations:seen', degraded.folder);
    expect(await automation(ouid, ['get', 'watch-ci'])).toMatchObject({ state: 'degraded', needsYou: false });

    await fail('two');
    expect((await automation(ouid, ['get', 'watch-ci'])).state).toBe('degraded');
    await fail('three');
    expect(await automation(ouid, ['get', 'watch-ci'])).toMatchObject({ state: 'failed', next: null, needsYou: true });
    const four = await ouid.cli<{ status: string }>(['automation', 'trigger', 'watch-ci', '--id', 'four']);
    expect(four.json.status).toBe('paused');
    await automation(ouid, ['resume', 'watch-ci']);
    expect(await automation(ouid, ['get', 'watch-ci'])).toMatchObject({ state: 'active', needsYou: false });
  });
});

describe('its history', () => {
  test('reads a page at a time, newest first, with none missed or repeated', async () => {
    const ouid = await startOuid();
    const def = await automation(ouid, ['create', 'Sentinel', '--sandbox', 'host', '--endpoint', '--run', 'true']);
    for (let i = 0; i < 12; i++) {
      await automation(ouid, ['trigger', 'sentinel', '--id', `call-${i}`]);
      await ended(ouid, 'sentinel', `call-${i}`);
    }
    const all = await ouid.call<Run[]>('automations:runs', def.folder, 100);
    expect(all).toHaveLength(12);
    const paged: string[] = [];
    for (let before: string | undefined, page = await ouid.call<Run[]>('automations:runs', def.folder, 5); ;) {
      if (page.length === 0) break;
      paged.push(...page.map((run) => run.id));
      before = page.at(-1)!.id;
      page = await ouid.call<Run[]>('automations:runs', def.folder, 5, before);
    }
    expect(paged).toEqual(all.map((run) => run.id));
    expect(all.map((run) => run.startedAt)).toEqual([...all.map((run) => run.startedAt)].sort((a, b) => b - a));
  });

  test('names the calls that started no run, each duplicate with when the call it repeats ran, from a time when given', async () => {
    const ouid = await startOuid();
    const def = await automation(ouid, [
      'create',
      'Sentinel',
      '--sandbox',
      'host',
      '--endpoint',
      '--run',
      'true',
      '--cap',
      '2',
    ]);
    const call = async (key: string) =>
      (await ouid.cli<{ status: string }>(['automation', 'trigger', 'sentinel', '--id', key])).json.status;
    expect(await call('#561')).toBe('accepted');
    const first = await ended(ouid, 'sentinel', '#561');
    expect(await call('#561')).toBe('duplicate');
    expect(await call('#562')).toBe('accepted');
    await ended(ouid, 'sentinel', '#562');
    expect(await call('#563')).toBe('capped');

    const log = await automation<Delivery[]>(ouid, ['logs', 'sentinel', '--deliveries']);
    const at = (key: string, status: string) => log.find((d) => d.key === key && d.status === status)!.at;
    const skipped = await ouid.call('automations:skipped', def.folder);
    expect(skipped).toEqual([
      { id: expect.any(Number), at: at('#563', 'capped'), words: 'CLI', key: '#563', reason: 'capped', original: null },
      {
        id: expect.any(Number),
        at: at('#561', 'duplicate'),
        words: 'CLI',
        key: '#561',
        reason: 'duplicate',
        original: { at: first.startedAt, ran: true },
      },
    ]);
    const since = await ouid.call<Array<{ key: string }>>('automations:skipped', def.folder, at('#562', 'accepted'));
    expect(since.map((s) => s.key)).toEqual(['#563']);
  });
});

describe('ouid starting again', () => {
  test('ends the run it was in the middle of as interrupted, uncounted, and starts what waited', async () => {
    const first = await startOuid();
    const world = first.world;
    await automation(first, [
      'create',
      'Morning brief',
      '--sandbox',
      'host',
      '--endpoint',
      '--run',
      'if [ "$OUIJIT_PAYLOAD" = hold ]; then sleep 20; fi; echo "ran $OUIJIT_PAYLOAD"',
    ]);
    await automation(first, ['trigger', 'morning-brief', '--payload', 'hold', '--id', 'cut-off']);
    await until('the run started', async () =>
      (await runs(first, 'morning-brief')).find((run) => run.wokeKey === 'cut-off' && run.outcome === 'running'),
    );
    expect(
      await automation<{ status: string }>(first, ['trigger', 'morning-brief', '--payload', 'next', '--id', 'waited']),
    ).toMatchObject({ status: 'accepted' });
    await first.stop();

    const again = await startOuid(world);
    expect(await ended(again, 'morning-brief', 'cut-off')).toMatchObject({
      outcome: 'interrupted',
      summary: 'Ouijit stopped during the run',
    });
    expect(await ended(again, 'morning-brief', 'waited')).toMatchObject({ outcome: 'done', summary: 'ran next' });
    expect(await automation(again, ['get', 'morning-brief'])).toMatchObject({ state: 'active', failures: 0 });
  });
});
