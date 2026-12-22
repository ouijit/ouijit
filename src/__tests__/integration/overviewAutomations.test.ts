import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { _resetCacheForTesting, addProject, createTask, getAutomationRepo, setTaskRun } from '../../db';
import { setAutomationsRoot } from '../../paths';
import { automationKey } from '../../chat/preferences';
import { createAutomation } from '../../automations/service';
import { _resetOrchestrationForTesting, unwatch, watch } from '../../orchestration/service';

let tmp: string;
let project: string;

beforeAll(async () => {
  _resetCacheForTesting();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-overview-automations-')));
  project = path.join(tmp, 'app');
  fs.mkdirSync(project);
  execSync('git init -q', { cwd: project });
  setAutomationsRoot(path.join(tmp, 'automations'));
  await addProject(project);
});

afterAll(() => {
  _resetOrchestrationForTesting();
  setAutomationsRoot(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the Overview's automations", () => {
  test('say which automation called them and which automation a task came from, as recorded and no further', async () => {
    const watcher = await createAutomation({
      name: 'Watch CI on main',
      project,
      agent: 'claude',
      triggers: [{ kind: 'schedule', every: 5 }],
      instructions: 'Look.',
    });
    const fixer = await createAutomation({
      name: 'Fix red main',
      project,
      agent: 'claude',
      triggers: [{ kind: 'endpoint' }],
      instructions: 'Fix it.',
    });
    const repo = getAutomationRepo();
    const run = (id: string, automation: string, at: number, caller: string | null) =>
      repo.addRun({
        id,
        automation_id: automation,
        session_id: null,
        trial: 0,
        started_at: at,
        ended_at: at + 1000,
        outcome: 'done',
        summary: null,
        notes_before: '',
        notes_after: null,
        output: null,
        exit_code: null,
        caller_session: null,
        caller_run: caller && 'watch-1',
        caller_automation: caller,
      });
    const delivery = (automation: string, at: number, caller: string | null) =>
      repo.addDelivery({
        automation_id: automation,
        at,
        source: 'manual',
        key: `call:${at}`,
        words: 'Called',
        payload: null,
        status: 'accepted',
        run_id: null,
        caller_session: null,
        caller_run: caller && 'watch-1',
        caller_automation: caller,
      });
    run('watch-1', watcher.id, 1000, null);
    delivery(watcher.id, 900, null);
    delivery(fixer.id, 1500, watcher.id);
    delivery(fixer.id, 2500, null);
    run('fix-1', fixer.id, 1600, watcher.id);
    await createTask(project, 1, 'Started by the fix', { status: 'in_progress' });
    setTaskRun(project, 1, 'created', 'watch-1');
    setTaskRun(project, 1, 'started', 'fix-1');
    await createTask(project, 2, 'Created by the watch', { status: 'in_progress' });
    setTaskRun(project, 2, 'created', 'watch-1');
    await createTask(project, 3, 'By hand', { status: 'in_progress' });

    const snapshot = await watch('panel');
    unwatch('panel');
    const local = snapshot?.parts.find((p) => p.host === 'local');
    const called = Object.fromEntries((local?.automations ?? []).map((a) => [a.name, a.calledBy ?? null]));
    expect(called).toEqual({
      'Watch CI on main': null,
      'Fix red main': { automation: automationKey(watcher.id), at: 1500 },
    });
    const from = Object.fromEntries((local?.tasks ?? []).map((t) => [t.name, t.byAutomation ?? null]));
    expect(from).toEqual({
      'Started by the fix': automationKey(fixer.id),
      'Created by the watch': automationKey(watcher.id),
      'By hand': null,
    });
  });
});
