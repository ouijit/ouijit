import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until, type Ouid } from '../harness/ouid';

interface Trigger {
  words: string;
  next?: number;
  cli?: string;
  address?: string;
}

interface Automation {
  id: string;
  name: string;
  project: string | null;
  state: string;
  agent: string;
  sandbox: string;
  runsIn: string;
  startIn: string;
  cap: number;
  timeLimit: number;
  notes: string;
  next: number | null;
  triggers: Trigger[];
}

interface Delivery {
  key: string;
  status: string;
  source: string;
  caller: { session: string | null; run: string | null; automation: string | null } | null;
}

async function automation<T = Automation>(
  ouid: Ouid,
  args: string[],
  options: { session?: string; sandboxed?: boolean; stdin?: string } = {},
): Promise<T & { failed?: boolean }> {
  const result = await ouid.cli<T>(['automation', ...args], { session: 'pty-host', ...options });
  if (result.json === undefined) throw new Error(result.stderr.trim() || result.stdout.trim());
  const printed = result.json as T & object;
  return result.code === 0 ? printed : { failed: true, ...printed };
}

describe('an automation from the CLI', () => {
  test('created, read, listed, edited, paused and resumed, with its triggers in words and bad flags refused', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid, 'meza');
    const inProject = (args: string[]) =>
      ouid.cli<Automation>(['--project', project, 'automation', ...args], { session: 'pty-host' });
    const made = await inProject([
      'create',
      'Review meza PRs',
      '--instructions',
      'Review what asks for me.',
      '--every',
      '5m',
      '--on',
      'task-moved',
      '--in',
      'meza',
      '--to',
      'in_review',
      '--on',
      'pr-changed',
      '--change',
      'review-requested',
      '--endpoint',
      '--url',
      '--agent',
      'codex',
      '--sandbox',
      'nono',
    ]);
    expect(made.code, made.stderr).toBe(0);
    const review = made.json;
    expect(review).toMatchObject({
      id: 'review-meza-prs',
      name: 'Review meza PRs',
      project,
      state: 'active',
      agent: 'codex',
      sandbox: 'nono',
      runsIn: 'nono',
      startIn: project,
      cap: 30,
      timeLimit: 15,
      notes: '',
    });
    expect(review.triggers.map((t) => t.words)).toEqual([
      'Every 5 minutes',
      'A task in meza moves to In review',
      'A pull request in any project asks for your review',
      'When it’s called',
    ]);
    const endpoint = review.triggers[3];
    expect(endpoint.cli).toBe('ouijit automation trigger review-meza-prs --payload - --id <key>');
    expect(endpoint.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/automations\/review-meza-prs$/);
    expect(review.next).toBe(review.triggers[0].next);
    expect(review.next! % (5 * 60_000)).toBe(0);

    await ouid.run(['--project', project, 'settings', 'tasks', 'set', '--agent', 'pi']);
    const unnamed = await inProject(['create', 'Triage', '--instructions', 'Sort.']);
    expect(unnamed.json).toMatchObject({ project, agent: 'pi' });

    await automation(ouid, ['create', 'Morning brief', '--instructions', 'Six lines.', '--at', 'weekdays 8:00']);
    const ids = (list: Automation[]) => list.map((a) => a.id).sort();
    expect(ids(await automation<Automation[]>(ouid, ['list', '--standalone']))).toEqual(['morning-brief']);
    expect(ids((await inProject(['list'])).json as unknown as Automation[])).toEqual(['review-meza-prs', 'triage']);
    const brief = await automation(ouid, ['get', 'morning-brief']);
    expect(brief).toMatchObject({ project: null });
    expect(path.basename(brief.startIn)).toBe('morning-brief');
    expect(brief.triggers[0].words).toBe('Every weekday at 8:00');

    const edited = await automation(ouid, ['edit', 'review-meza-prs', '--name', 'Review PRs', '--cron', '0 9 * * 1-5']);
    expect(edited).toMatchObject({ id: 'review-meza-prs', name: 'Review PRs', agent: 'codex' });
    expect(edited.triggers.map((t) => t.words)).toEqual(['Every time cron matches 0 9 * * 1-5']);

    const paused = await automation(ouid, ['pause', 'review-meza-prs']);
    expect(paused).toMatchObject({ state: 'paused', next: null });
    expect(paused.triggers[0].next).toBeUndefined();
    expect(await automation(ouid, ['resume', 'review-meza-prs'])).toMatchObject({ state: 'active' });

    const refused = async (args: string[]) => {
      const result = await ouid.cli(['automation', 'create', 'x', '--instructions', 'y', ...args]);
      expect(result.code).not.toBe(0);
      return result.stderr + result.stdout;
    };
    expect(await refused(['--to', 'done'])).toMatch(/--to filters the --on before it/);
    expect(await refused(['--every', 'often'])).toMatch(/Not an interval/);
    expect(await refused(['--cron', '61 * * * *'])).toMatch(/Not a cron field/);
    const missing = await ouid.cli(['automation', 'get', 'no-such']);
    expect(missing.stderr + missing.stdout).toMatch(/No automation no-such/);
  });

  test('its endpoint logs every call with what became of it and who called, and a sandbox may call it but not change it', async () => {
    const ouid = await startOuid();
    await automation(ouid, ['create', 'File inbox', '--run', 'true', '--sandbox', 'host', '--endpoint', '--cap', '2']);
    const call = (args: string[], options: { sandboxed?: boolean; session?: string; stdin?: string } = {}) =>
      automation<{ status: string }>(ouid, ['trigger', 'file-inbox', ...args], options);

    expect(await call(['--payload', '~/Inbox/a.pdf', '--id', 'a'])).toMatchObject({ status: 'accepted' });
    expect(await call(['--payload', '~/Inbox/a.pdf', '--id', 'a'])).toMatchObject({ status: 'duplicate' });
    // Without --id a payload's own id is the key.
    expect(await call(['--payload', '{"id":"evt_1","type":"invoice.payment_failed"}'])).toMatchObject({
      status: 'accepted',
    });
    expect(await call(['--id', 'c'])).toMatchObject({ status: 'capped', failed: true });

    const sandbox = { session: 'pty-sandbox', sandboxed: true };
    expect(await call(['--id', 'evt_1'], sandbox)).toMatchObject({ status: 'duplicate' });
    for (const args of [
      ['pause', 'file-inbox'],
      ['create', 'Mine', '--instructions', 'x'],
    ]) {
      const result = await ouid.cli(['automation', ...args], sandbox);
      expect(result.code).not.toBe(0);
      expect(result.stderr + result.stdout).toMatch(/Forbidden/);
    }

    await automation(ouid, ['pause', 'file-inbox']);
    expect(await call(['--id', 'd'])).toMatchObject({ status: 'paused', failed: true });
    const tooLarge = await ouid.cli(['automation', 'trigger', 'file-inbox', '--payload', '-'], {
      session: 'pty-host',
      stdin: 'x'.repeat(256 * 1024 + 1),
    });
    expect(tooLarge.code).not.toBe(0);
    expect(tooLarge.stderr + tooLarge.stdout).toMatch(/at most 256 KB/);

    const log = await automation<Delivery[]>(ouid, ['logs', 'file-inbox', '--deliveries']);
    expect(log.map((d) => [d.key, d.status, d.source, d.caller?.session])).toEqual([
      ['d', 'paused', 'cli', 'pty-host'],
      ['evt_1', 'duplicate', 'cli', 'pty-sandbox'],
      ['c', 'capped', 'cli', 'pty-host'],
      ['evt_1', 'accepted', 'cli', 'pty-host'],
      ['a', 'duplicate', 'cli', 'pty-host'],
      ['a', 'accepted', 'cli', 'pty-host'],
    ]);
    expect(log[0].caller).toEqual({ session: 'pty-host', run: null, automation: null });
    await until('both accepted calls ran', async () => {
      const runs = await automation<Array<{ outcome: string }>>(ouid, ['logs', 'file-inbox']);
      return runs.length >= 1 && runs.every((run) => run.outcome === 'done');
    });

    const { secret } = await automation<{ secret: string }>(ouid, ['secret', 'file-inbox', '--rotate']);
    expect(secret).toMatch(/^ouat_/);
    expect(JSON.stringify(await automation(ouid, ['get', 'file-inbox']))).not.toContain(secret);
    const unknown = await ouid.cli(['automation', 'trigger', 'no-such'], { session: 'pty-host' });
    expect(unknown.stderr + unknown.stdout).toMatch(/No automation no-such/);
  });
});
