import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import type { Ouid } from '../harness/ouid';
import { addProject, createWorld, startOuid, until } from '../harness/ouid';
import type { FakeLensAgents } from '../harness/fakeLensAgents';
import { installFakeLensAgents } from '../harness/fakeLensAgents';
import { recordPushes, type Pushes } from './pushes';

interface Lens {
  id: string;
  name: string;
  instruction: string;
}

interface StoredLens {
  groups: Array<{ title: string; summary?: string; slices: Array<{ path: string; ranges?: number[][] }> }> | null;
  lensId: string | null;
  lensName: string | null;
  stale: boolean;
  omitted: number;
  running: unknown;
}

let ouid: Ouid;
let agents: FakeLensAgents;
let pushes: Pushes;
let project: string;
let worktree: string;
let target: Record<string, unknown>;

const run = <T>(...args: string[]) => ouid.run<T>([...args, '--project', project]);

function git(dir: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir: string, file: string, body: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), body);
}

const nested = (n: number) =>
  `export function rows() {\n  if (ready) {\n    for (const row of all) {\n      keep(row, ${n});\n    }\n  }\n}\n`;

/** The renderer's half of a part's id: folds under a part belong to one writing of a lens. */
function writingOf(groups: unknown): string {
  const body = JSON.stringify(groups);
  let low = 0x811c9dc5;
  let high = 0xc2b2ae35;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    low = Math.imul(low ^ c, 0x01000193);
    high = Math.imul(high ^ c, 0x85ebca6b);
  }
  return (low >>> 0).toString(36) + (high >>> 0).toString(36);
}

const byLayer = {
  groups: [
    {
      title: 'Where it is stored',
      summary: 'The rows and how they are kept',
      slices: [{ path: 'src/store.ts', ranges: [[9, 1]] }],
    },
    { title: 'Invented', summary: null, slices: [{ path: 'nowhere.ts', ranges: null }, { nope: 1 }] },
    { title: 'New code', summary: null, slices: [{ path: 'src/new.ts', ranges: null }] },
  ],
};

beforeAll(async () => {
  const world = createWorld();
  agents = installFakeLensAgents(world);
  ouid = await startOuid(world, { env: agents.env });
  pushes = recordPushes(ouid);
  project = await addProject(ouid);
  for (let n = 1; n <= 3; n++) {
    write(project, 'src/store.ts', nested(n));
    write(project, 'src/schema.ts', `export const version = ${n};\n`);
    git(project, 'add', '.');
    git(project, 'commit', '-q', '-m', `rows ${n}`);
  }

  const started = await run<{ worktreePath: string; task: { branch: string } }>(
    'task',
    'create-and-start',
    'Lens task',
    '--prompt',
    'Keep the rows somewhere',
  );
  worktree = started.worktreePath;
  write(worktree, 'src/store.ts', `${nested(4)}export const more = true;\n`);
  write(worktree, 'src/new.ts', 'export const fresh = 1;\n');
  target = {
    projectPath: project,
    worktreePath: worktree,
    base: 'main',
    branch: started.task.branch,
    title: 'Lens task',
    description: 'Keep the rows somewhere',
  };
}, 60_000);

describe("a task's diff read through a lens", () => {
  test('a run hands the configured agent the change on stdin, held to the schema, and stores what it answers', async () => {
    const lens = await run<Lens>('settings', 'lens', 'add', 'By layer', '--instruction', 'data model first');
    expect(await ouid.call('diff-lens:get', target)).toBeNull();

    await run('settings', 'lens', 'agent', 'set', 'claude');
    agents.answer(byLayer);
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({ success: true });
    const subjectKey = `wt:${worktree}:main`;
    expect(await pushes.next('lens:changed')).toEqual({ projectPath: project, subjectKey });

    const [call] = agents.calls();
    expect(call.agent).toBe('claude');
    expect(call.args.slice(0, 7)).toEqual([
      '-p',
      '--safe-mode',
      '--tools',
      '',
      '--output-format',
      'json',
      '--json-schema',
    ]);
    expect(call.schema).toMatchObject({ required: ['groups'], additionalProperties: false });
    expect(call.env).toEqual({ OUIJIT_LENS: '1' });
    expect(call.cwd.startsWith(project) || call.cwd.startsWith(worktree)).toBe(false);
    expect(fs.existsSync(call.cwd)).toBe(false);
    expect(call.stdin).toMatch(
      /^You are grouping the changes against main in a working tree so they can be read in a sensible order\.\n\n# Lens task\n\nKeep the rows somewhere\n\n# Files changed \(2\)\n\n/,
    );
    expect(call.stdin).toContain('src/store.ts — M, +2 -1\n  [0] lines 1-8\n');
    expect(call.stdin).toContain('src/new.ts — ?, +1 -0\n  [0] lines 1-1');
    expect(call.stdin).toContain('\n--- src/new.ts [0] lines 1-1 ---\n+export const fresh = 1;');
    expect(call.stdin).toContain('# How to group it\n\ndata model first\n\n# The grouping');
    expect(call.stdin).not.toContain('# What the history says');

    const stored = await ouid.call<StoredLens>('diff-lens:get', target);
    expect(stored).toEqual({
      groups: [
        {
          title: 'Where it is stored',
          summary: 'The rows and how they are kept',
          slices: [{ path: 'src/store.ts', ranges: [[1, 9]] }],
        },
        { title: 'Invented', slices: [{ path: 'nowhere.ts' }] },
        { title: 'New code', slices: [{ path: 'src/new.ts' }] },
      ],
      lensId: lens.id,
      lensName: 'By layer',
      stale: false,
      omitted: 0,
      running: null,
    });
    expect(await ouid.call<StoredLens>('diff-lens:get', { ...target, base: null })).toBeNull();

    agents.answer(null);
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({
      success: false,
      error: expect.stringMatching(/^No grouping in the reply\. It ended: \{/),
    });
    await pushes.next('lens:changed');
    expect(await ouid.call('diff-lens:get', target)).toEqual(stored);

    await run('settings', 'lens', 'agent', 'set', 'codex');
    agents.answer({
      groups: [{ title: 'All of it', summary: null, slices: [{ path: 'src/store.ts', ranges: null }] }],
    });
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({ success: true });
    const codex = agents.calls().at(-1)!;
    expect(codex.agent).toBe('codex');
    expect(codex.args.slice(0, 8)).toEqual([
      'exec',
      '-',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '-s',
      'read-only',
    ]);
    expect(codex.args.slice(8, 11)).toEqual(['--output-schema', expect.any(String), '-o']);
    expect(codex.schema).toEqual(call.schema);
    expect((await ouid.call<StoredLens>('diff-lens:get', target)).groups).toEqual([
      { title: 'All of it', slices: [{ path: 'src/store.ts' }] },
    ]);

    await run('settings', 'lens', 'agent', 'set', 'pi');
    agents.answer({ groups: [{ title: 'From pi', summary: 'one', slices: [{ path: 'src/new.ts', ranges: null }] }] });
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({ success: true });
    const pi = agents.calls().at(-1)!;
    expect(pi.agent).toBe('pi');
    expect(pi.args).toContain('--no-context-files');
    expect(pi.args.slice(pi.args.indexOf('--tools'), pi.args.indexOf('--tools') + 2)).toEqual(['--tools', 'submit']);
    expect(Object.keys(pi.env).sort()).toEqual(['OUIJIT_LENS', 'OUIJIT_LENS_ANSWER', 'OUIJIT_LENS_SCHEMA']);
    expect(pi.schema).toEqual(call.schema);
    agents.answer(null);
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({
      success: false,
      error: 'pi finished without submitting a grouping.',
    });

    const fromPi = await ouid.call<StoredLens>('diff-lens:get', target);
    expect(fromPi).toMatchObject({ groups: [{ title: 'From pi', summary: 'one' }], stale: false });
    fs.appendFileSync(path.join(worktree, 'src/new.ts'), 'export const later = 2;\n');
    expect(await ouid.call<StoredLens>('diff-lens:get', target)).toEqual({ ...fromPi, stale: true });

    await run('settings', 'lens', 'remove', lens.id);
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({
      success: false,
      error: 'That lens is no longer part of this project',
    });
    expect(agents.calls()).toHaveLength(5);
  });

  test("folds hold while the file is as it was and the lens part's writing is still stored", async () => {
    const lens = await run<Lens>('settings', 'lens', 'add', 'Folding', '--instruction', 'anything');
    await run('settings', 'lens', 'agent', 'set', 'claude');
    agents.answer(byLayer);
    agents.hold();
    const running = ouid.call('diff-lens:run', target, lens.id);
    const during = await until('the run shows as live', async () => {
      const stored = await ouid.call<StoredLens>('diff-lens:get', target);
      return (stored.running as { live?: boolean } | null)?.live && stored;
    });
    expect(during.running).toEqual({
      lensId: lens.id,
      lensName: 'Folding',
      since: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
      live: true,
    });
    expect(during.groups).not.toBeNull();
    agents.release();
    expect(await running).toEqual({ success: true });
    expect((await ouid.call<StoredLens>('diff-lens:get', target)).running).toBeNull();
    const writing = writingOf((await ouid.call<StoredLens>('diff-lens:get', target)).groups);

    expect(await ouid.call('diff-folds:list', worktree)).toEqual([]);
    const held = await ouid.call<string[]>('diff-folds:set', worktree, [
      { id: 'src/store.ts', folded: true, file: 'src/store.ts' },
      { id: 'src/schema.ts', folded: true, file: 'src/schema.ts' },
      { id: 'src/', folded: true },
      { id: `${writing}:0`, folded: true },
      { id: `${writing}:2:src/new.ts`, folded: true, file: 'src/new.ts' },
      { id: 'gone:0', folded: true },
    ]);
    expect([...held].sort()).toEqual(
      ['src/store.ts', 'src/schema.ts', 'src/', `${writing}:0`, `${writing}:2:src/new.ts`, 'gone:0'].sort(),
    );

    fs.appendFileSync(path.join(worktree, 'src/store.ts'), '// touched\n');
    expect([...(await ouid.call<string[]>('diff-folds:list', worktree))].sort()).toEqual(
      ['src/schema.ts', 'src/', `${writing}:0`, `${writing}:2:src/new.ts`, 'gone:0'].sort(),
    );

    expect(
      [...(await ouid.call<string[]>('diff-folds:set', worktree, [{ id: 'src/', folded: false }]))].sort(),
    ).toEqual(['src/schema.ts', `${writing}:0`, `${writing}:2:src/new.ts`, 'gone:0'].sort());

    agents.answer({ groups: [{ title: 'Rewritten', summary: null, slices: [{ path: 'src/new.ts', ranges: null }] }] });
    expect(await ouid.call('diff-lens:run', target, lens.id)).toEqual({ success: true });
    expect([...(await ouid.call<string[]>('diff-folds:list', worktree))].sort()).toEqual(['gone:0', 'src/schema.ts']);
  });

  test('analysis is off until its flag is, then reads the history behind the files a diff touches', async () => {
    const flag = (on: boolean) =>
      ouid.call('settings:set-global', `experimental:${project}`, JSON.stringify({ analysis: on }));
    await ouid.call('analysis:refresh', project, true);
    expect(await ouid.call('analysis:diff-signals', project, ['src/store.ts'])).toBeNull();
    expect(await ouid.call('analysis:overview', project)).toBeNull();

    await flag(true);
    await ouid.call('analysis:refresh', project, true);
    const signals = await ouid.call<Record<string, { signal: Record<string, unknown>; missing: unknown[] }>>(
      'analysis:diff-signals',
      project,
      ['src/store.ts', 'src/new.ts'],
    );
    expect(Object.keys(signals)).toEqual(['src/store.ts']);
    expect(signals['src/store.ts'].missing).toEqual([{ path: 'src/schema.ts', degree: 1 }]);
    expect(signals['src/store.ts'].signal).toMatchObject({
      commits: 3,
      added: 9,
      deleted: 2,
      topAuthors: [{ name: 'Test', share: 1 }],
      authorCount: 1,
      complexity: { loc: 7, indentTotal: 3, indentMax: 1 },
      trend: { direction: 'steady', recent: 3, total: 3 },
    });
    expect(signals['src/store.ts'].signal.monthly).toHaveLength(12);

    const now = new Date();
    const overview = await ouid.call<Record<string, unknown>>('analysis:overview', project);
    expect(overview).toMatchObject({
      commitCount: 4,
      fileCount: 3,
      endMonth: now.getUTCFullYear() * 12 + now.getUTCMonth(),
      trend: { direction: 'new', recent: 4, total: 4 },
      couplings: [{ a: 'src/schema.ts', b: 'src/store.ts', shared: 3, degree: 1 }],
      moduleCouplings: [],
      owners: [{ name: 'Test', mainOf: 3, share: 1 }],
      modules: [{ path: 'src', commits: 3, share: 0.75, files: 2, hotspots: 0, children: [] }],
    });
    expect((overview.monthly as number[]).at(-1)).toBe(4);
    expect(overview.hotspots).toEqual([
      expect.objectContaining({ path: 'src/store.ts', partner: { path: 'src/schema.ts', degree: 1 } }),
      expect.objectContaining({ path: 'src/schema.ts', partner: { path: 'src/store.ts', degree: 1 } }),
    ]);

    write(project, 'src/schema.ts', 'export const version = 5;\n');
    git(project, 'commit', '-qam', 'schema 5');
    expect(await ouid.call('analysis:overview', project)).toEqual(overview);
    await ouid.call('analysis:refresh', project, true);
    expect(await ouid.call('analysis:overview', project)).toMatchObject({
      commitCount: 5,
      couplings: [{ a: 'src/schema.ts', b: 'src/store.ts', shared: 3, degree: 0.75 }],
    });

    await flag(false);
    expect(await ouid.call('analysis:overview', project)).toBeNull();
  });
});
