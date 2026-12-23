/**
 * An automation's schedule against a real database and automations folder. No
 * runner is started, so an accepted delivery waits.
 */

import { describe, test, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { _resetCacheForTesting, addProject } from '../../../db';
import { setAutomationsRoot } from '../../../paths';
import { tick } from '../../../automations/scheduler';
import { prChanges } from '../../../github/prNews';
import { createAutomation, deliveriesOf, setStoredState } from '../../../automations/service';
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

describe('a schedule', () => {
  test('runs once for what came due while it was away, logging the times it missed, and not while one waits', async () => {
    const def = await make('Watch CI', [{ kind: 'schedule', every: 5 }]);
    const nine = new Date(2026, 11, 21, 9, 2).getTime();
    const minutes = (n: number) => nine + n * 60_000;

    tick(nine);
    expect(log(def.id)).toEqual([]);
    tick(minutes(2));
    expect(log(def.id)).toEqual([]);
    tick(minutes(3));
    expect(log(def.id)).toEqual([['schedule', 'Schedule', 'accepted']]);

    // Asleep through 9:10, 9:15 and 9:20: the latest delivers, the others are logged as skipped, but one already waits.
    tick(minutes(19));
    expect(log(def.id)).toEqual([
      ['schedule', 'Schedule', 'skipped'],
      ['schedule', 'Schedule', 'skipped'],
      ['schedule', 'Schedule', 'accepted'],
    ]);
    expect(deliveriesOf(def.id).map((d) => d.caller)).toEqual([null, null, null]);

    setStoredState(def.id, 'paused');
    tick(minutes(40));
    expect(log(def.id)).toHaveLength(3);
  });
});

describe('a pull request', () => {
  test('is news when it asks for review, is reviewed, gets a comment, finishes its checks or merges', () => {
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
