import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { writeFakeExecutable } from '../../fakeExecutable';
import { getOuidSocketDir, setUserDataPath } from '../../../paths';
import { output, pids, shutDown, signalAll, startOuid, tmpDir, type OuidProcess } from './ouidProcess';

const root = tmpDir('ouijit-machine-down-');
let ouid: OuidProcess | undefined;

afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

async function shell(connection: OuidProcess['connection'], cwd: string, label: string): Promise<number> {
  const { ptyId } = (await connection.invoke('pty:spawn', [{ cwd, projectPath: cwd, label, cols: 80, rows: 24 }])) as {
    ptyId: string;
  };
  const printed = output(connection, ptyId);
  connection.send('pty:write', [ptyId, 'echo "pid=$$="\r']);
  await printed.waitFor('pid=');
  await expect.poll(() => /pid=(\d+)=/.exec(printed.text())).toBeTruthy();
  return Number(/pid=(\d+)=/.exec(printed.text())![1]);
}

const labels = async (connection: OuidProcess['connection']) =>
  ((await connection.invoke('pty:get-active-sessions', [])) as { label: string }[]).map((s) => s.label).sort();

test('terminals come back after the machine goes down, even one whose shell the system ended a moment before ouid', async () => {
  const userData = path.join(root, 'd');
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: project });
  ouid = await startOuid(userData);
  expect(await ouid.connection.invoke('add-project', [project])).toMatchObject({ success: true });
  await shell(ouid.connection, project, 'Server');
  const first = await shell(ouid.connection, project, 'Tests');
  setUserDataPath(userData);
  const holders = getOuidSocketDir();

  // A logout or shutdown signals every process at once, so a shell can end before ouid hears it is going.
  const exited = new Promise<void>((resolve) =>
    ouid!.connection.onPush((channel) => channel.startsWith('pty:exit:') && resolve()),
  );
  process.kill(first, 'SIGHUP');
  await exited;
  await ouid.stop();
  signalAll(holders, 'KILL');
  await expect.poll(() => pids(holders)).toBe('');

  ouid = await startOuid(userData);
  await expect.poll(() => labels(ouid!.connection)).toEqual(['Server', 'Tests']);
  await shutDown(ouid);
}, 60_000);

test('chats ouid ran come back even when another starts while ouid is still reading the login shell', async () => {
  const userData = path.join(root, 'slow-shell');
  const project = path.join(root, 'chats-project');
  fs.mkdirSync(project, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: project });
  const shell = path.join(root, 'slow-login-shell');
  const slow = `${shell}.slow`;
  writeFakeExecutable(shell, '#!/bin/sh\nwhile [ -e "$0.slow" ]; do sleep 0.05; done\nexec /bin/sh "$@"\n');
  const env = { SHELL: shell };
  const start = (connection: OuidProcess['connection'], id: string) =>
    connection.invoke('chat:start', [{ id, agent: 'claude', projectPath: project, cwd: project, taskId: null }]);
  const live = async () =>
    ((await ouid!.connection.invoke('chat:list-live', [])) as { id: string }[]).map((c) => c.id).sort();

  ouid = await startOuid(userData, env);
  expect(await ouid.connection.invoke('add-project', [project])).toMatchObject({ success: true });
  await start(ouid.connection, 'pty-first');
  await start(ouid.connection, 'pty-second');
  await ouid.stop();

  fs.writeFileSync(slow, '');
  ouid = await startOuid(userData, env);
  const opened = start(ouid.connection, 'pty-opened-on-launch');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  fs.rmSync(slow);
  await opened;
  await expect.poll(live, { timeout: 20_000 }).toEqual(['pty-first', 'pty-opened-on-launch', 'pty-second']);
}, 60_000);
