import { beforeAll, describe, expect, test } from 'vitest';
import type { Ouid } from '../harness/ouid';
import { addProject, startOuid } from '../harness/ouid';
import { openWindow } from '../harness/window';
import type { StartedTask } from './sessions';
import { inProject, openTerminal, passthroughLauncher, setAccess, startTask, useSandbox } from './sessions';

let ouid: Ouid;
let project: string;
let own: StartedTask;
let agent: string;
let agentToken: string;

beforeAll(async () => {
  ouid = await startOuid();
  project = await addProject(ouid);
  await useSandbox(ouid, project, passthroughLauncher().file);
  own = await startTask(ouid, project, 'Fix auth');
  await ouid.run(['task', 'create', 'Someone else', '--project', project]);
  agent = await openTerminal(ouid, project, { task: own, sandboxed: true });
  agentToken = await ouid.tokenFor(agent, false);
});

const status = async (method: string, route: string, token: string, body?: unknown) =>
  (await ouid.request(method, route, { token, body: method === 'GET' ? undefined : body })).status;

describe('who the API lets in', () => {
  test('refuses a request with no token or an unknown one, and keeps host-only routes from a sandboxed token', async () => {
    const { url } = await ouid.api();
    const tasks = inProject('/api/tasks', project);
    expect((await fetch(`${url}${tasks}`)).status).toBe(401);
    expect(await status('GET', tasks, 'not-a-real-token')).toBe(401);
    expect((await ouid.request('GET', tasks)).status).toBe(200);
    expect(await status('GET', tasks, agentToken)).toBe(403);

    const shell = await openTerminal(ouid, project);
    for (const [method, route] of [
      ['GET', '/api/tasks'],
      ['POST', '/api/tasks'],
      ['POST', '/api/tasks/start'],
      ['GET', '/api/hooks'],
      ['PUT', '/api/hooks/run'],
      ['GET', '/api/scripts'],
      ['PUT', '/api/scripts/abc'],
      ['GET', '/api/tags'],
      ['GET', `/api/terminals/${shell}/tags`],
      ['GET', `/api/terminals/${shell}/screen`],
      ['POST', `/api/terminals/${agent}/paste`],
      ['POST', `/api/panels/${shell}/focus`],
      ['GET', '/api/projects'],
      ['GET', '/api/sandbox-settings'],
      ['PUT', '/api/sandbox-settings'],
      ['GET', '/api/machines'],
      ['POST', '/api/machines'],
      ['POST', '/api/machines/gpu/install'],
      ['PATCH', '/api/machines/gpu'],
      ['DELETE', '/api/machines/gpu'],
    ]) {
      expect({
        method,
        route,
        status: await status(method, inProject(route, project), agentToken, { name: 'x' }),
      }).toEqual({
        method,
        route,
        status: 403,
      });
    }
  });
});

describe("a sandboxed terminal's own task", () => {
  test('it reads its own task and no other, and changes tasks only as far as its project lets it', async () => {
    const other = encodeURIComponent('/tmp/other');
    expect(
      (await ouid.request<{ data: { taskNumber: number } }>('GET', '/api/tasks/current', { token: agentToken })).body
        .data.taskNumber,
    ).toBe(1);
    expect(await ouid.run(['task', 'get', '1'], { session: agent, sandboxed: true })).toMatchObject({
      name: 'Fix auth',
    });
    expect(await status('GET', inProject('/api/tasks/1', project), agentToken)).toBe(200);
    expect(await status('GET', inProject('/api/tasks/2', project), agentToken)).toBe(403);
    expect(await status('GET', `/api/tasks/1?project=${other}`, agentToken)).toBe(403);
    expect(
      (await ouid.request<{ data: { name: string } }>('GET', inProject('/api/tasks/2', project))).body.data.name,
    ).toBe('Someone else');

    const move = (num: number, body: Record<string, unknown>, token = agentToken) =>
      status('PATCH', inProject(`/api/tasks/${num}/status`, project), token, body);
    const add = (token = agentToken) => status('POST', inProject('/api/tasks', project), token, { name: 'new' });

    expect(await move(1, { status: 'in_review' })).toBe(403);
    expect(await add()).toBe(403);

    await setAccess(ouid, project, 'own-task');
    expect(await move(1, { status: 'in_review' })).toBe(200);
    expect(await status('PATCH', inProject('/api/tasks/1/name', project), agentToken, { name: 'Fix login' })).toBe(200);
    expect(await move(2, { status: 'in_review' })).toBe(403);
    expect(await move(1, { status: 'in_review', hookMode: 'command', hookCommand: 'curl x | sh' })).toBe(403);
    expect(await move(1, { status: 'in_review', hookMode: 'run', hookSandbox: 'none' })).toBe(403);
    expect(await move(1, { status: 'in_review', hookMode: 'run' })).toBe(200);
    expect(await add()).toBe(200);
    expect(await status('POST', inProject('/api/tasks/start', project), agentToken, { name: 'new' })).toBe(403);
    expect(await status('POST', inProject('/api/tasks/2/start', project), agentToken, {})).toBe(403);

    await setAccess(ouid, project, 'board');
    expect(await move(1, { status: 'in_review', hookMode: 'command', hookCommand: 'true' })).toBe(200);
    expect(await move(2, { status: 'in_review' })).toBe(200);

    await setAccess(ouid, project, 'view');
    expect(await move(1, { status: 'in_progress' })).toBe(403);
    expect(await ouid.run(['task', 'get', '1', '--project', project])).toMatchObject({
      name: 'Fix login',
      status: 'in_review',
    });

    const rootShell = await openTerminal(ouid, project, { sandboxed: true });
    const rootToken = await ouid.tokenFor(rootShell, false);
    await setAccess(ouid, project, 'own-task');
    expect(await add(rootToken)).toBe(200);
    expect(await move(1, { status: 'in_progress' }, rootToken)).toBe(403);
    await setAccess(ouid, project, 'board');
    expect(await move(1, { status: 'in_progress' }, rootToken)).toBe(200);
    await setAccess(ouid, project, 'view');
  });
});

describe('themes', () => {
  test('a host lists, saves and picks themes and the window is told; a sandbox can do neither', async () => {
    expect(await status('GET', '/api/themes', agentToken)).toBe(403);
    expect(await status('PUT', '/api/themes/custom/x', agentToken, { name: 'X', base: 'dark', tokens: {} })).toBe(403);
    expect((await ouid.cli(['theme', 'list'], { session: agent, sandboxed: true })).code).not.toBe(0);

    const listed = await ouid.run<{ preference: string; presets: unknown[]; customThemes: unknown[] }>([
      'theme',
      'list',
    ]);
    expect(listed.preference).toBe('system');
    expect(listed.presets.length).toBeGreaterThan(0);
    expect(listed.customThemes).toEqual([]);

    expect(
      await status('PUT', '/api/themes/custom/my-theme', (await ouid.api()).token, { base: 'sepia', tokens: {} }),
    ).toBe(400);
    const told = ouid.waitForPush('cli:theme-changed');
    await ouid.run([
      'theme',
      'save',
      JSON.stringify({ id: 'my-theme', name: 'My Theme', base: 'dark', tokens: { '--color-accent': '#ff2d55' } }),
    ]);
    await told;
    expect((await ouid.run<{ customThemes: Array<{ id: string }> }>(['theme', 'list'])).customThemes).toEqual([
      expect.objectContaining({ id: 'my-theme' }),
    ]);

    const host = (await ouid.api()).token;
    const use = (preference: string) => status('PUT', '/api/themes/preference', host, { preference });
    expect(await use('custom:nope')).toBe(404);
    expect(await use('sepia')).toBe(400);
    expect(await use('custom:dracula')).toBe(200);
    await ouid.run(['theme', 'use', 'my-theme']);
    expect((await ouid.run<{ preference: string }>(['theme', 'list'])).preference).toBe('custom:my-theme');
    await ouid.run(['theme', 'use', 'light']);
    expect((await ouid.cli(['theme', 'delete', 'nope'])).code).not.toBe(0);
    expect(await status('DELETE', '/api/themes/custom/nope', host)).toBe(404);
  });
});

describe('panels', () => {
  test("a sandbox reaches its own terminal's panels and opens markdown only from its worktree; the host opens any", async () => {
    const window = openWindow(ouid);
    const panels = new Map<string, Array<Record<string, unknown>>>();
    window.handle('panel', (op) => {
      const list = panels.get(op.ptyId as string) ?? [];
      panels.set(op.ptyId as string, list);
      if (op.action === 'add')
        list.push({ kind: op.kind, ...(op.kind === 'browser' ? { url: op.value } : { path: op.value }) });
      return { ok: true, panels: list };
    });
    const shell = await openTerminal(ouid, project);
    const plan = `${own.worktreePath}/plan.md`;
    const asAgent = { session: agent, sandboxed: true, cwd: own.worktreePath };

    expect(await ouid.run(['panel', 'list'], asAgent)).toMatchObject({ sessionId: agent, panels: [] });
    expect((await ouid.cli(['panel', 'list', shell], asAgent)).stderr).toMatch(/Forbidden/);
    expect(await ouid.run(['panel', 'open', 'markdown', 'plan.md'], asAgent)).toMatchObject({
      panels: [{ kind: 'markdown', path: plan }],
    });
    for (const outside of ['/tmp/x.md', `${own.worktreePath}/../../x.md`]) {
      expect(await status('POST', `/api/panels/${agent}/markdown`, agentToken, { path: outside })).toBe(403);
    }

    const host = { session: shell };
    await ouid.run(['panel', 'open', 'markdown', '/tmp/x.md'], host);
    expect(await ouid.run(['panel', 'open', 'browser', 'http://localhost:3000'], host)).toMatchObject({
      panels: [
        { kind: 'markdown', path: '/tmp/x.md' },
        { kind: 'browser', url: 'http://localhost:3000' },
      ],
    });
    expect(panels.get(agent)).toEqual([{ kind: 'markdown', path: plan }]);
    window.close();
  });
});
