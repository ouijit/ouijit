import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { createTask, _resetCacheForTesting } from '../../db';
import { addExistingProject } from '../../services/projectRegistration';
import { getProjectList } from '../../projectList';
import { listFolder } from '../../folders';
import { listTrash, purgeTrash } from '../../trash';
import { trashTask } from '../../taskTrash';
import { guardDirectories, probeAgentBinary, resolveAgentBinary, UNSEEN, type AgentClient } from '../../agents';
import { checkHealth } from '../../healthCheck';
import { chatReadPaths } from '../../chat/sessionLaunch';
import { getWorktreesRoot } from '../../paths';
import { isProtected, protectedLast, setProtectedRootsForTesting } from '../../protectedPaths';

const DAY = 24 * 60 * 60 * 1000;
const realHome = process.env.HOME;

let home: string;
let icloud: string;
let volumes: string;

async function repo(dir: string): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x'], {
    cwd: dir,
  });
}

async function executable(file: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, '#!/bin/sh\n', { mode: 0o755 });
}

/** What macOS does to an app that has not been allowed in: nothing under the root can be read. */
function guard(...roots: string[]): void {
  for (const root of roots) fs.chmodSync(root, 0o000);
}

beforeEach(async () => {
  _resetCacheForTesting();
  guardDirectories(isProtected);
  home = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'ouijit-protected-')));
  process.env.HOME = home;
  icloud = path.join(home, 'Library', 'Mobile Documents');
  volumes = path.join(home, 'Volumes');
  await fsp.mkdir(icloud, { recursive: true });
  await fsp.mkdir(volumes);
  setProtectedRootsForTesting([icloud, volumes]);
});

afterEach(async () => {
  for (const root of [icloud, volumes]) fs.chmodSync(root, 0o755);
  setProtectedRootsForTesting(null);
  process.env.HOME = realHome;
  await fsp.rm(home, { recursive: true, force: true });
});

describe('a folder macOS guards', () => {
  test('is not read for the project list, the folder browser or the trash until the user works there', async () => {
    const plain = path.join(home, 'plain');
    const synced = path.join(icloud, 'synced');
    const onShare = path.join(volumes, 'share', 'app');
    for (const dir of [plain, synced, onShare]) {
      await repo(dir);
      expect((await addExistingProject(dir)).success).toBe(true);
    }
    await createTask(synced, 1, 'Old task');
    expect((await trashTask(synced, 1)).success).toBe(true);
    await fsp.rm(plain, { recursive: true });
    guard(icloud, volumes);

    expect((await getProjectList()).map((project) => project.path).sort()).toEqual([onShare, synced].sort());

    const atHome = await listFolder('~');
    expect(atHome.recent).toEqual(expect.arrayContaining([{ path: synced }, { path: onShare }]));

    await purgeTrash({ all: false, now: Date.now() + 31 * DAY });
    expect(listTrash().tasks).toHaveLength(1);

    fs.chmodSync(icloud, 0o755);
    const inside = await listFolder(icloud);
    expect(inside.entries).toEqual([{ name: 'synced', path: synced, branch: 'main' }]);
    expect(inside.recent).toEqual(expect.arrayContaining([{ path: synced, branch: 'main' }, { path: onShare }]));

    await purgeTrash({ all: true });
    expect(listTrash().tasks).toEqual([]);
  });

  test('on PATH is searched last, and a probe that cannot look there still finds the agent installed', async () => {
    const bin = path.join(home, 'bin');
    const syncedBin = path.join(icloud, 'bin');
    await executable(path.join(bin, 'claude'));
    await executable(path.join(syncedBin, 'claude'));
    await executable(path.join(syncedBin, 'pi'));
    const envPath = [syncedBin, bin].join(path.delimiter);
    const client = { name: 'test', title: 'Test', instructionsTag: 'test', dataDir: () => home } satisfies AgentClient;

    expect(protectedLast(envPath)).toBe([bin, syncedBin].join(path.delimiter));
    expect(resolveAgentBinary('claude', client, { envPath })).toBe(path.join(bin, 'claude'));

    guard(icloud);
    expect(probeAgentBinary('claude', client, { envPath })).toBe(path.join(bin, 'claude'));
    expect(probeAgentBinary('pi', client, { envPath })).toBe(UNSEEN);
    expect(probeAgentBinary('pi', client, { envPath: bin })).toBeNull();

    const realPath = process.env.PATH;
    try {
      process.env.PATH = [bin, syncedBin, '/usr/bin', '/bin'].join(path.delimiter);
      expect(await checkHealth()).toMatchObject({ claude: true, pi: true, codex: true });
      process.env.PATH = [bin, '/usr/bin', '/bin'].join(path.delimiter);
      expect(await checkHealth()).toMatchObject({ claude: true, pi: false, codex: false });
    } finally {
      process.env.PATH = realPath;
    }

    fs.chmodSync(icloud, 0o755);
    expect(resolveAgentBinary('pi', client, { envPath })).toBe(path.join(syncedBin, 'pi'));
    guard(icloud);
    expect(probeAgentBinary('pi', client, { envPath })).toBe(path.join(syncedBin, 'pi'));
  });

  test("is granted to Chat's sandbox unasked only once a launch the user asked for was let in", async () => {
    const plain = path.join(home, 'plain');
    const synced = path.join(icloud, 'synced');
    const onShare = path.join(volumes, 'share', 'app');
    for (const dir of [plain, synced, onShare]) {
      await repo(dir);
      expect((await addExistingProject(dir)).success).toBe(true);
    }
    guard(icloud, volumes);

    expect(await chatReadPaths(true)).toEqual([plain, getWorktreesRoot()]);
    expect(await chatReadPaths(true)).toEqual([plain, getWorktreesRoot()]);

    fs.chmodSync(icloud, 0o755);
    expect((await chatReadPaths(false)).sort()).toEqual([plain, synced, getWorktreesRoot()].sort());

    guard(icloud);
    expect((await chatReadPaths(true)).sort()).toEqual([plain, synced, getWorktreesRoot()].sort());
  });
});
