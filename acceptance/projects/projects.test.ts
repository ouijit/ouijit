import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addProject, startOuid } from '../harness/ouid';

interface Listed {
  name: string;
  path: string;
}

describe('projects', () => {
  test('are created in the projects folder, added from disk, listed in order, reordered and removed', async () => {
    const ouid = await startOuid();
    const list = async () => (await ouid.run<Listed[]>(['project', 'list'])).map((p) => p.name);
    const projectsFolder = path.join(ouid.world.home, 'Ouijit', 'projects');
    expect(await ouid.call('projects:get-default-folder')).toBe(projectsFolder);

    const created = await ouid.run<{ success: boolean; projectPath: string }>(['project', 'create', 'made']);
    expect(created).toEqual({ success: true, projectPath: path.join(projectsFolder, 'made') });
    expect(fs.existsSync(path.join(created.projectPath, '.git'))).toBe(true);
    expect(await ouid.run(['project', 'create', 'made'])).toEqual({
      success: false,
      error: 'A project with this name already exists',
    });

    const elsewhere = path.join(ouid.world.root, 'elsewhere');
    const placed = await ouid.call<{ success: boolean; projectPath: string }>('create-project', {
      name: 'placed',
      parentDir: elsewhere,
    });
    expect(placed).toEqual({ success: true, projectPath: path.join(elsewhere, 'placed') });
    expect(await ouid.call('projects:get-default-folder')).toBe(elsewhere);

    const plain = path.join(ouid.world.root, 'plain');
    fs.mkdirSync(plain);
    expect(await ouid.run(['project', 'add', plain])).toEqual({
      success: false,
      error: 'Selected folder is not a git repository. Run `git init` or pick another folder.',
      reason: 'not-a-git-repo',
    });
    expect(await ouid.call('init-git-repo', plain, false)).toEqual({ success: true });
    expect(await ouid.run(['project', 'add', plain])).toEqual({ success: true });
    const cloned = await addProject(ouid, 'cloned');
    expect(await list()).toEqual(['made', 'placed', 'plain', 'cloned']);

    expect(await ouid.call('reorder-projects', [cloned, plain])).toEqual({ success: true });
    expect(await list()).toEqual(['cloned', 'plain', 'made', 'placed']);
    expect(await ouid.call('remove-project', plain)).toEqual({ success: true });
    fs.rmSync(placed.projectPath, { recursive: true });
    expect(await list()).toEqual(['cloned', 'made']);
    expect((await ouid.call<Listed[]>('get-projects')).map((p) => p.path)).toEqual([cloned, created.projectPath]);
  });

  test("a project's scripts are saved by name, listed in order, and deleted, from the CLI and the app alike", async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const script = (...args: string[]) => ouid.run<any>(['script', ...args, '--project', project]);

    const build = await script('set', '--name', 'build', '--command', 'npm run build');
    expect(build).toEqual({
      id: expect.any(String),
      name: 'build',
      command: 'npm run build',
      sortOrder: 0,
      restartIfRunning: false,
    });
    await script('set', '--name', 'test', '--command', 'npm test', '--restart-if-running');
    const rebuilt = await script('set', '--name', 'build', '--command', 'make');
    expect(rebuilt).toMatchObject({ id: build.id, command: 'make', sortOrder: 0 });

    const ids = (await script('list')).map((s: { id: string }) => s.id);
    expect(await ouid.call('scripts:reorder', project, [...ids].reverse())).toEqual({ success: true });
    expect(await ouid.call('scripts:get-all', project)).toEqual([
      expect.objectContaining({ name: 'test', sortOrder: 0, restartIfRunning: true }),
      expect.objectContaining({ name: 'build', sortOrder: 1 }),
    ]);

    expect(await script('delete', build.id)).toEqual({ success: true });
    expect((await script('list')).map((s: { name: string }) => s.name)).toEqual(['test']);
  });

  test('themes are chosen from the presets or saved as custom ones, and deleting the chosen one goes back to the system theme', async () => {
    const ouid = await startOuid();
    const pushes: string[] = [];
    ouid.onPush((channel) => pushes.push(channel));
    const themes = await ouid.run<{ preference: string; presets: Array<{ id: string }>; customThemes: unknown[] }>([
      'theme',
      'list',
    ]);
    expect(themes.preference).toBe('system');
    expect(themes.presets.map((t) => t.id)).toContain('dracula');
    expect(themes.customThemes).toEqual([]);

    expect(await ouid.run(['theme', 'use', 'custom:dracula'])).toEqual({ success: true, preference: 'custom:dracula' });
    expect((await ouid.cli(['theme', 'use', 'custom:nope'])).stderr).toContain("No theme with id 'nope'");
    expect((await ouid.cli(['theme', 'use', 'sepia-ish'])).code).not.toBe(0);

    const mine = { name: 'Mine', base: 'light', tokens: { '--color-accent': '#ff2d55' } };
    expect(await ouid.run(['theme', 'save', JSON.stringify({ id: 'mine', ...mine })])).toEqual({
      success: true,
      theme: { id: 'mine', ...mine },
    });
    const bad = { name: 'Bad', base: 'light', tokens: { '--color-accent': 'red; }' } };
    expect((await ouid.cli(['theme', 'save', JSON.stringify({ id: 'bad', ...bad })])).code).not.toBe(0);
    await ouid.run(['theme', 'use', 'custom:mine']);
    expect((await ouid.run<{ customThemes: unknown[] }>(['theme', 'list'])).customThemes).toEqual([
      { id: 'mine', ...mine },
    ]);

    expect(await ouid.run(['theme', 'delete', 'mine'])).toEqual({ success: true });
    expect((await ouid.run<{ preference: string }>(['theme', 'list'])).preference).toBe('system');
    expect((await ouid.cli(['theme', 'delete', 'mine'])).stderr).toContain("No custom theme with id 'mine'");
    expect(pushes.filter((channel) => channel === 'cli:theme-changed').length).toBeGreaterThanOrEqual(4);
  });

  test('the app reads and writes only the global settings it owns', async () => {
    const ouid = await startOuid();
    expect(await ouid.call('settings:set-global', 'ui:sidebar', 'wide')).toEqual({ success: true });
    expect(await ouid.call('settings:get-global', 'ui:sidebar')).toBe('wide');
    expect(await ouid.call('settings:set-global', 'secret:token', 'x')).toEqual({ success: false });
    expect(await ouid.call('settings:set-global', 'ui:huge', 'x'.repeat(65537))).toEqual({ success: false });
    expect(await ouid.call('settings:get-global', 'projects:folder')).toBeNull();
  });
});
