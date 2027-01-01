/**
 * What delivers to an automation — its schedule, Ouijit's events and its URL —
 * against a real database and automations folder. No runner is started, so an
 * accepted delivery waits.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { _resetCacheForTesting, addProject } from '../../../db';
import { setAutomationsRoot } from '../../../paths';
import { taskEvents } from '../../../taskEvents';
import * as api from '../../../automations/api';
import { tick } from '../../../automations/scheduler';
import { hookFailed, installAutomationEvents, stopAutomationEvents } from '../../../automations/events';
import { prChanges } from '../../../github/prNews';
import { keptLog, keptRestarting, stopAllKept, syncKept } from '../../../automations/keepRunning';
import { setEndpointPort, startEndpoints, stopEndpoints, syncEndpoints } from '../../../automations/endpoint';
import {
  createAutomation,
  deliveriesOf,
  editAutomation,
  rotateSecret,
  setStoredState,
} from '../../../automations/service';
import type { Trigger } from '../../../automations/definition';

let tmp: string;
let project: string;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-automation-triggers-')));
  project = path.join(tmp, 'meza');
  fs.mkdirSync(project);
  execSync('git init -q', { cwd: project });
});

afterAll(() => {
  setAutomationsRoot(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  _resetCacheForTesting();
  setAutomationsRoot(fs.mkdtempSync(path.join(tmp, 'automations-')));
  await addProject(project);
});

const make = (name: string, triggers: Trigger[]) =>
  createAutomation({ name, project, agent: 'claude', triggers, instructions: 'Look.' });

const log = (id: string) => deliveriesOf(id).map((d) => [d.source, d.words, d.status]);

async function until(read: () => unknown[], length: number): Promise<void> {
  const started = Date.now();
  while (read().length < length) {
    if (Date.now() - started > 5000) throw new Error(`timed out at ${JSON.stringify(read())}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('a schedule', () => {
  test('runs at its first due time from when it is created, once for what came due while it was away, logging the times it missed, and not while one waits', async () => {
    const def = await make('Watch CI', [{ kind: 'schedule', every: 5 }]);
    const first = new Date();
    first.setSeconds(0, 0);
    first.setMinutes(first.getMinutes() - (first.getMinutes() % 5) + 5);
    const minutes = (n: number) => first.getTime() + n * 60_000;

    // The scheduler's timer fires first at the due time itself.
    tick(minutes(0));
    expect(log(def.id)).toEqual([['schedule', 'Schedule', 'accepted']]);

    // Asleep through the next three: the latest delivers, the others are logged as skipped, but one already waits.
    tick(minutes(17));
    expect(log(def.id)).toEqual([
      ['schedule', 'Schedule', 'skipped'],
      ['schedule', 'Schedule', 'skipped'],
      ['schedule', 'Schedule', 'accepted'],
    ]);
    expect(deliveriesOf(def.id).map((d) => d.caller)).toEqual([null, null, null]);

    setStoredState(def.id, 'paused');
    tick(minutes(40));
    expect(log(def.id)).toHaveLength(3);

    // A schedule added to one already active counts from then too.
    const called = await make('Called', [{ kind: 'endpoint' }]);
    await editAutomation(called.id, { triggers: [{ kind: 'schedule', every: 5 }] });
    tick(minutes(0));
    expect(log(called.id)).toEqual([['schedule', 'Schedule', 'accepted']]);
  });
});

describe('Ouijit events', () => {
  beforeAll(() => installAutomationEvents());
  afterAll(() => stopAutomationEvents());

  test('a task moving and a hook failing reach the automations whose filters they match, with what happened', async () => {
    const review = await make('Review handoff', [{ kind: 'event', on: 'task-moved', project, to: 'in_review' }]);
    const anywhere = await make('Any move', [{ kind: 'event', on: 'task-moved' }]);
    const hooks = await make('Start hooks', [{ kind: 'event', on: 'hook-failed', project, hook: 'start' }]);

    taskEvents.emit('status', { projectPath: project, taskNumber: 7, from: 'in_progress', to: 'in_review' });
    taskEvents.emit('status', { projectPath: project, taskNumber: 8, from: 'todo', to: 'in_progress' });
    await until(() => deliveriesOf(anywhere.id), 2);
    expect(log(review.id)).toEqual([['event', 'T-7 moved to In review', 'accepted']]);
    expect(log(anywhere.id)).toEqual([
      ['event', 'T-8 moved to In progress', 'accepted'],
      ['event', 'T-7 moved to In review', 'accepted'],
    ]);

    hookFailed({ projectPath: project, taskNumber: 7, hook: 'review', label: 'T-7', exitCode: 1 });
    hookFailed({ projectPath: project, taskNumber: 9, hook: 'start', label: 'T-9', exitCode: 2 });
    await until(() => deliveriesOf(hooks.id), 1);
    expect(log(hooks.id)).toEqual([['event', 'Start hook failed on T-9', 'accepted']]);
    // Moved outside any call, by no one this machine can name.
    expect([...deliveriesOf(anywhere.id), ...deliveriesOf(hooks.id)].map((d) => d.caller)).toEqual([null, null, null]);
  });

  test('a pull request is news when it asks for review, is reviewed, gets a comment, finishes its checks or merges', () => {
    const before = {
      reviewRequested: false,
      reviewDecision: 'REVIEW_REQUIRED' as const,
      commentCount: 2,
      checksState: 'pending' as const,
      state: 'open' as const,
    };
    expect(prChanges(before, before)).toEqual([]);
    expect(
      prChanges(before, {
        reviewRequested: true,
        reviewDecision: 'APPROVED',
        commentCount: 3,
        checksState: 'failure',
        state: 'merged',
      }),
    ).toEqual(['review-requested', 'reviewed', 'commented', 'checks', 'merged']);
    expect(prChanges({ ...before, checksState: 'success' }, { ...before, checksState: 'failure' })).toEqual([]);
  });
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

describe('a URL', () => {
  afterAll(() => stopEndpoints());

  test('takes a call with its secret, once per idempotency key, and only for an automation that has one', async () => {
    const port = await freePort();
    setEndpointPort(port);
    startEndpoints();
    const created = await api.create({
      name: 'Failed payments',
      project,
      agent: 'claude',
      instructions: 'Draft an email.',
      triggers: [{ kind: 'endpoint', url: 'machine' }],
    });
    const cliOnly = await make('Inbox', [{ kind: 'endpoint' }]);
    syncEndpoints();
    expect(created.secret).toMatch(/^ouat_/);
    expect(created.triggers[0].address).toBe(`http://127.0.0.1:${port}/automations/${created.id}`);

    const call = (id: string, init: { secret?: string; key?: string; body?: string } = {}) =>
      fetch(`http://127.0.0.1:${port}/automations/${id}`, {
        method: 'POST',
        headers: {
          ...(init.secret && { Authorization: `Bearer ${init.secret}` }),
          ...(init.key && { 'Idempotency-Key': init.key }),
        },
        body: init.body ?? '{"type":"invoice.payment_failed"}',
      }).then(async (res) => [res.status, ((await res.json()) as { status?: string }).status]);

    await expect(call(created.id)).resolves.toEqual([401, undefined]);
    await expect(call(created.id, { secret: 'ouat_wrong' })).resolves.toEqual([401, undefined]);
    await expect(call(cliOnly.id, { secret: created.secret })).resolves.toEqual([404, undefined]);
    await expect(call(created.id, { secret: created.secret, key: 'evt_1' })).resolves.toEqual([202, 'accepted']);
    await expect(call(created.id, { secret: created.secret, key: 'evt_1' })).resolves.toEqual([200, 'duplicate']);
    await expect(call(created.id, { secret: created.secret, body: 'x'.repeat(300 * 1024) })).resolves.toEqual([
      413,
      undefined,
    ]);
    setStoredState(created.id, 'paused');
    await expect(call(created.id, { secret: created.secret, key: 'evt_2' })).resolves.toEqual([409, 'paused']);
    expect(log(created.id)).toEqual([
      ['url', 'URL', 'paused'],
      ['url', 'URL', 'duplicate'],
      ['url', 'URL', 'accepted'],
    ]);
    expect(deliveriesOf(created.id).map((d) => d.caller)).toEqual([null, null, null]);

    const rotated = rotateSecret(created.id);
    await expect(call(created.id, { secret: created.secret, key: 'evt_3' })).resolves.toEqual([401, undefined]);
    await expect(call(created.id, { secret: rotated.secret, key: 'evt_3' })).resolves.toEqual([409, 'paused']);
  });
});

describe('a kept command', () => {
  afterAll(() => stopAllKept());

  test('runs while its automation is active, with a way to call it, restarts when it exits, and stops on pause', async () => {
    const def = await createAutomation({
      name: 'Mail watcher',
      project,
      agent: 'claude',
      sandbox: 'none',
      triggers: [
        {
          kind: 'endpoint',
          keepRunning:
            'echo "up, token $(test -s "$OUIJIT_CREDENTIAL_FILE" && echo given)${OUIJIT_API_TOKEN:+ exposed}"; exit 3',
        },
      ],
      instructions: 'File what came.',
    });
    syncKept();
    const lines = () => keptLog(def.id, 50).lines;
    await until(lines, 4);
    expect(lines().slice(0, 4)).toEqual(['up, token given', '! exited with 3', 'up, token given', '! exited with 3']);
    expect(keptRestarting(def.id)).toBe(true);

    setStoredState(def.id, 'paused');
    syncKept();
    expect(keptLog(def.id, 50)).toEqual({ lines: [], running: false });
    const none = await make('No command', [{ kind: 'endpoint' }]);
    expect(() => keptLog(none.id, 50)).toThrow('keeps no command');
  });
});
