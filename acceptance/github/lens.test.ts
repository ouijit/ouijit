import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import type { FakeLensAgents } from '../harness/fakeLensAgents';
import { installFakeLensAgents } from '../harness/fakeLensAgents';
import type { Ouid } from '../harness/ouid';
import { addProject, createWorld, startOuid } from '../harness/ouid';
import type { FakeGh } from './fakeGh';
import { installFakeGh } from './fakeGh';

let ouid: Ouid;
let gh: FakeGh;
let agents: FakeLensAgents;
let project: string;
let base: string;
let head: string;
let lensId: string;

const git = (...args: string[]) => {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: project,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};
const call = <T = unknown>(channel: string, ...args: unknown[]) => ouid.call<T>(channel, project, ...args);
const prLens = (args: string[], stdin?: string) => ouid.cli(['--project', project, 'pr', 'lens', ...args], { stdin });

const bySession = {
  groups: [
    { title: 'Session handling', summary: 'Where the cookie lives', slices: [{ path: 'auth.ts', ranges: [[2, 3]] }] },
  ],
};

beforeAll(async () => {
  const world = createWorld();
  gh = installFakeGh(world);
  agents = installFakeLensAgents(world);
  ouid = await startOuid(world, { env: agents.env });
  project = await addProject(ouid);
  git('remote', 'add', 'origin', 'git@github.com:acme/app.git');
  fs.writeFileSync(path.join(project, 'auth.ts'), 'export function login() {\n  return null;\n}\n');
  git('add', '.');
  git('commit', '-qm', 'auth');
  base = git('rev-parse', 'HEAD');
  fs.writeFileSync(
    path.join(project, 'auth.ts'),
    'export function login() {\n  const cookie = keepTheCookie();\n  return cookie;\n}\n',
  );
  git('commit', '-qam', 'keep the cookie');
  head = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', base);
  gh.setPull(7, { headRefOid: head, baseRefOid: base });
  await ouid.call('settings:set-global', `experimental:${project}`, JSON.stringify({ github: true }));
  lensId = (await call<{ id: string }>('lens:save', { name: 'By risk', instruction: 'Lead with what could break' })).id;
}, 60_000);

describe("a pull request's lens", () => {
  test('an agent groups the pull request from its title, body and diff, and the lens drops once the head moves', async () => {
    expect(await call('github:lens', 7, head)).toBeNull();
    agents.answer(bySession);
    const announced = ouid.waitForPush('lens:changed', (args) => {
      const [change] = args as [{ projectPath: string; subjectKey: string }];
      return change.subjectKey === 'pr:7';
    });
    expect(await call('github:run-lens', 7, lensId)).toEqual({ success: true });
    expect((await announced)[0]).toEqual({ projectPath: project, subjectKey: 'pr:7' });

    const [run] = agents.calls();
    expect(run.agent).toBe('claude');
    expect(run.stdin).toContain('# Pull request #7: PR 7');
    expect(run.stdin).toContain('Fixes the login.');
    expect(run.stdin).toContain('Lead with what could break');
    expect(run.stdin).toContain('keepTheCookie()');

    expect(await call('github:lens', 7, head)).toEqual({
      groups: bySession.groups,
      lensId,
      lensName: 'By risk',
      stale: false,
      omitted: 0,
      running: null,
    });
    expect(await call('github:lens', 7, 'f'.repeat(40))).toEqual({
      groups: null,
      lensId,
      lensName: 'By risk',
      stale: true,
      omitted: 0,
      running: null,
    });

    agents.answer(null);
    expect(await call('github:run-lens', 7, lensId)).toEqual({
      success: false,
      error: expect.stringMatching(/^No grouping in the reply/),
    });
    expect(await call('github:lens', 7, head)).toMatchObject({ groups: bySession.groups, stale: false });
    expect(await call('github:run-lens', 7, 'gone')).toEqual({
      success: false,
      error: 'That lens is no longer part of this project',
    });
  });

  test('a lens set over the CLI is pinned to the head it names, and clear removes it', async () => {
    const set = await prLens(['set', '7', '--body', '-'], JSON.stringify({ headSha: head, ...bySession }));
    expect(set.json).toEqual({ success: true, groups: bySession.groups });
    expect((await prLens(['get', '7', '--head-sha', head])).json).toMatchObject({
      groups: bySession.groups,
      lensId: null,
      lensName: null,
      stale: false,
    });
    expect((await prLens(['get', '7', '--head-sha', base])).json).toMatchObject({ groups: null, stale: true });
    const refused = await prLens(['set', '7', '--body', JSON.stringify({ headSha: head, groups: [] })]);
    expect(JSON.parse(refused.stderr).error).toMatch(/^Expected \{"groups"/);
    expect((await prLens(['clear', '7'])).json).toEqual({ success: true });
    expect((await prLens(['get', '7', '--head-sha', head])).stdout.trim()).toBe('null');
  });
});
