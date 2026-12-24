import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { localLabel } from '../../../ouid/launch';
import { output, shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import { writeFakeExecutable } from '../../fakeExecutable';

const root = tmpDir('ouijit-going-back-');
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function shellPid(connection: OuidProcess['connection'], cwd: string): Promise<number> {
  const { ptyId } = (await connection.invoke('pty:spawn', [{ cwd, projectPath: cwd, cols: 80, rows: 24 }])) as {
    ptyId: string;
  };
  const printed = output(connection, ptyId);
  connection.send('pty:write', [ptyId, 'echo "pid=$$="\r']);
  await printed.waitFor('pid=');
  await expect.poll(() => /pid=(\d+)=/.exec(printed.text())).toBeTruthy();
  return Number(/pid=(\d+)=/.exec(printed.text())![1]);
}

describe('going back to a release from before ouid', () => {
  test('the database is copied as it was before this build migrates it, once', async () => {
    const userData = path.join(root, 'migrated');
    ouid = await startOuid(userData);
    await shutDown(ouid);
    const dbPath = path.join(userData, 'ouijit.db');
    const db = new Database(dbPath);
    const latest = db.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get() as number;
    // As a release from before the newest migrations left it.
    db.prepare('DELETE FROM schema_migrations WHERE version > ?').run(latest - 2);
    db.prepare("INSERT INTO global_settings (key, value) VALUES ('kept', 'from before')").run();
    db.close();

    ouid = await startOuid(userData);
    await shutDown(ouid);
    const backup = path.join(userData, 'backups', `ouijit-v${latest - 2}.db`);
    const copy = new Database(backup, { readonly: true });
    expect(copy.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get()).toBe(latest - 2);
    expect(copy.prepare("SELECT value FROM global_settings WHERE key = 'kept'").pluck().get()).toBe('from before');
    copy.close();
    const migrated = new Database(dbPath, { readonly: true });
    expect(migrated.prepare('SELECT MAX(version) FROM schema_migrations').pluck().get()).toBe(latest);
    migrated.close();

    const taken = fs.statSync(backup).mtimeMs;
    ouid = await startOuid(userData);
    await shutDown(ouid);
    expect(fs.readdirSync(path.join(userData, 'backups'))).toEqual([`ouijit-v${latest - 2}.db`]);
    expect(fs.statSync(backup).mtimeMs).toBe(taken);
  });

  test('the terminals and chats the app from before ouid had open start again once, as after a reboot, sandboxed ones in their sandbox', async () => {
    const userData = path.join(root, 'snapshot');
    const project = path.join(root, 'snapshot-project');
    fs.mkdirSync(project, { recursive: true });
    const desktop = path.join(process.env.HOME!, 'Desktop', 'project');
    fs.mkdirSync(desktop, { recursive: true });
    for (const dir of [project, desktop]) execFileSync('git', ['init', '-q'], { cwd: dir });
    const launcher = path.join(root, 'launcher.sh');
    writeFakeExecutable(launcher, '#!/bin/sh\n[ "$1" = -- ] && shift\nexec "$@"\n');
    ouid = await startOuid(userData);
    for (const dir of [project, desktop])
      expect(await ouid.connection.invoke('add-project', [dir])).toMatchObject({ success: true });
    expect(await ouid.connection.invoke('sandbox:set-custom-config', [project, { command: launcher }])).toMatchObject({
      success: true,
    });
    await ouid.connection.invoke('chat:start', [
      { id: 'pty-chat-from-before', agent: 'claude', projectPath: project, cwd: project, taskId: null },
    ]);
    await shutDown(ouid);
    const terminal = { projectPath: project, taskNumber: null, worktreePath: null, label: 'Server' };
    const db = new Database(path.join(userData, 'ouijit.db'));
    db.prepare("INSERT INTO global_settings (key, value) VALUES ('lastSession:snapshot', ?)").run(
      JSON.stringify({
        version: 1,
        terminals: [
          terminal,
          { ...terminal, label: 'Sandboxed', sandboxProvider: 'custom' },
          { ...terminal, label: 'A chat', surface: 'chat', ptyId: 'pty-chat-from-before' },
          // The server has no grant there yet, so it does not ask unprompted.
          { ...terminal, label: 'On the Desktop', projectPath: desktop, worktreePath: desktop },
        ],
      }),
    );
    db.close();

    const terminals = async () =>
      (
        (await ouid!.connection.invoke('pty:get-active-sessions', [])) as {
          label: string;
          projectPath: string;
          sandbox: { provider: string } | null;
        }[]
      )
        .filter((s) => s.projectPath === project || s.projectPath === desktop)
        .map((s) => `${s.label} on ${s.sandbox?.provider ?? 'host'}`)
        .sort();
    const chats = async () =>
      ((await ouid!.connection.invoke('chat:list-live', [])) as { id: string }[]).map((c) => c.id);
    // Only macOS asks before a folder is read.
    const back = [
      ...(process.platform === 'darwin' ? [] : ['On the Desktop on host']),
      'Sandboxed on custom',
      'Server on host',
    ];
    ouid = await startOuid(userData);
    await expect.poll(terminals).toEqual(back);
    await expect.poll(chats).toContain('pty-chat-from-before');
    await ouid.stop();
    ouid = await startOuid(userData);
    await expect.poll(terminals).toEqual(back);
    await shutDown(ouid);
  }, 60_000);

  test('a server whose app is gone ends its terminals and removes itself once nothing has connected for a while', async () => {
    const userData = path.join(root, 'retiring');
    const project = path.join(root, 'project');
    fs.mkdirSync(project, { recursive: true });
    const app = (name: string) => {
      const resources = path.join(root, name, 'Contents', 'Resources');
      fs.mkdirSync(path.join(resources, 'ouid'), { recursive: true });
      return resources;
    };
    const installed = app('Ouijit.app');
    const moved = app('Moved.app');
    // What the app installed and started it from.
    const install = path.join(userData, 'ouid', 'install', '9.9.9');
    const plist = path.join(userData, 'ouid', 'launchd', `${localLabel(userData)}.plist`);
    fs.mkdirSync(install, { recursive: true });
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, '');

    ouid = await startOuid(userData, { OUIJIT_RETIRE_IDLE_MS: '100' }, [`--app-resources=${installed}`]);
    const shell = await shellPid(ouid.connection, project);

    // An app that moved says where it runs from now; one connected is never left.
    await ouid.connection.invoke('ouid:owner', [moved]);
    fs.rmSync(path.join(installed, 'ouid'), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ouid.child.exitCode).toBeNull();
    fs.rmSync(path.join(moved, 'ouid'), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ouid.child.exitCode).toBeNull();
    expect(alive(shell)).toBe(true);

    ouid.connection.close();
    expect(await ouid.exited).toBe(0);
    await expect.poll(() => alive(shell), { timeout: 5000 }).toBe(false);
    expect(fs.existsSync(path.join(userData, 'ouid', 'install'))).toBe(false);
    expect(fs.existsSync(plist)).toBe(false);
    expect(fs.existsSync(path.join(userData, 'ouijit.db'))).toBe(true);
  });

  test('a server started by an app macOS runs from a copy that goes when it quits stays', async () => {
    const translocated = path.join(root, 'AppTranslocation', 'A1B2', 'd', 'Ouijit.app', 'Contents', 'Resources');
    ouid = await startOuid(path.join(root, 'translocated'), { OUIJIT_RETIRE_IDLE_MS: '100' }, [
      `--app-resources=${translocated}`,
    ]);
    ouid.connection.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(ouid.child.exitCode).toBeNull();
    await ouid.stop();
  });
});
