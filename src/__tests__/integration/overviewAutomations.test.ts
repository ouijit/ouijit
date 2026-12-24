import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import {
  _resetCacheForTesting,
  addProject,
  createTask,
  getAutomationRepo,
  setGlobalSetting,
  setTaskRun,
} from '../../db';
import { experimentalStorageKey } from '../../experimentalFlags';
import { refreshHealth } from '../../healthCheck';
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

  test("says why pull requests can't be read, and nothing for a project GitHub is off for", async () => {
    await setGlobalSetting(experimentalStorageKey(project), JSON.stringify({ github: true }));
    await createTask(project, 4, 'Has a branch', { status: 'in_progress', branch: 'has-a-branch-4' });
    const path = process.env.PATH;
    process.env.PATH = fs.mkdtempSync(`${tmp}/bin-`);
    try {
      await refreshHealth();
      _resetOrchestrationForTesting();
      await watch('trouble');
      await vi.waitFor(
        async () => {
          const local = (await watch('trouble')).parts.find((p) => p.host === 'local');
          expect(local?.prTrouble).toBe("Pull requests can't be read: the GitHub CLI isn't installed");
        },
        { timeout: 5000, interval: 100 },
      );

      await setGlobalSetting(experimentalStorageKey(project), JSON.stringify({ github: false }));
      _resetOrchestrationForTesting();
      await watch('trouble');
      await new Promise((resolve) => setTimeout(resolve, 600));
      const local = (await watch('trouble')).parts.find((p) => p.host === 'local');
      expect(local?.prTrouble ?? null).toBeNull();
    } finally {
      unwatch('trouble');
      process.env.PATH = path;
      await refreshHealth();
    }
  });
});
