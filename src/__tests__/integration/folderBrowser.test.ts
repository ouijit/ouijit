import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { removeProject, _resetCacheForTesting } from '../../db';
import { addExistingProject } from '../../services/projectRegistration';
import { listFolder } from '../../folders';

let home: string;
const realHome = process.env.HOME;

async function repo(dir: string, branch: string): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', branch], { cwd: dir });
}

beforeEach(async () => {
  _resetCacheForTesting();
  home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'ouijit-folders-')));
  process.env.HOME = home;
});

afterEach(async () => {
  process.env.HOME = realHome;
  await fsp.rm(home, { recursive: true, force: true });
});

describe('the folder browser', () => {
  test('lists the folders at a path, with git branches, and the git folders opened lately', async () => {
    await fsp.mkdir(path.join(home, 'datasets'));
    await fsp.mkdir(path.join(home, '.cache'));
    await fsp.writeFile(path.join(home, 'notes.txt'), '');
    await repo(path.join(home, 'Notebooks'), 'main');
    await repo(path.join(home, 'work', 'ml-train'), 'dedupe-shards');
    const worktree = path.join(home, 'work', 'checkout');
    execFileSync('git', ['-C', path.join(home, 'work', 'ml-train'), 'commit', '-q', '--allow-empty', '-m', 'x'], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    });
    execFileSync('git', ['-C', path.join(home, 'work', 'ml-train'), 'worktree', 'add', '-q', '-b', 'side', worktree]);

    const atHome = await listFolder('~');
    expect(atHome.path).toBe(home);
    expect(atHome.home).toBe(home);
    expect(atHome.entries).toEqual([
      { name: 'datasets', path: path.join(home, 'datasets'), branch: undefined },
      { name: 'Notebooks', path: path.join(home, 'Notebooks'), branch: 'main' },
      { name: 'work', path: path.join(home, 'work'), branch: undefined },
    ]);
    expect(atHome.recent).toEqual([]);

    // Another machine names its home and the folders under it with its own host in front.
    expect((await listFolder('/~')).path).toBe(home);
    const work = await listFolder('ssh://gpu-server/~/work');
    expect(work.entries.map((entry) => [entry.name, entry.branch])).toEqual([
      ['checkout', 'side'],
      ['ml-train', 'dedupe-shards'],
    ]);

    // A folder added as a project is offered again, and still is once the project is gone.
    const mlTrain = path.join(home, 'work', 'ml-train');
    expect((await addExistingProject(mlTrain)).success).toBe(true);
    expect((await listFolder('~')).recent).toEqual([{ path: mlTrain, branch: 'dedupe-shards' }]);
    await removeProject(mlTrain);
    expect((await listFolder('~')).recent).toEqual([{ path: mlTrain, branch: 'dedupe-shards' }]);

    await expect(listFolder('~/missing')).rejects.toThrow();
  });
});
