import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { addProject, createWorld, sleep, startOuid, until, type Ouid } from '../harness/ouid';
import { openWindow } from '../harness/window';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function shellPid(ouid: Ouid, cwd: string): Promise<number> {
  const window = openWindow(ouid);
  const { ptyId } = await ouid.call<{ ptyId: string }>('pty:spawn', { cwd, projectPath: cwd, cols: 80, rows: 24 });
  ouid.send('pty:write', ptyId, 'echo "pid=$$="\r');
  const match = await until('the shell printed its pid', () => /pid=(\d+)=/.exec(window.output(ptyId)));
  window.close();
  return Number(match[1]);
}

function appResources(root: string, name: string): string {
  const resources = path.join(root, name, 'Contents', 'Resources');
  fs.mkdirSync(path.join(resources, 'ouid'), { recursive: true });
  return resources;
}

describe('an app from before ouid, and one that is gone', () => {
  test('the terminals and chats the app from before ouid had open start again once, sandboxed ones in their sandbox', async () => {
    const world = createWorld();
    let ouid = await startOuid(world);
    const project = await addProject(ouid);
    const desktop = path.join(world.home, 'Desktop', 'project');
    fs.mkdirSync(desktop, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: desktop });
    expect(await ouid.call('add-project', desktop)).toMatchObject({ success: true });
    const launcher = path.join(world.root, 'launcher.sh');
    fs.writeFileSync(launcher, '#!/bin/sh\n[ "$1" = -- ] && shift\nexec "$@"\n', { mode: 0o755 });
    expect(await ouid.call('sandbox:set-custom-config', project, { command: launcher })).toMatchObject({
      success: true,
    });
    await fakeAcpAgent(ouid);
    await ouid.call('chat:start', {
      id: 'pty-chat-from-before',
      agent: 'acp',
      projectPath: project,
      cwd: project,
      taskId: null,
    });
    await ouid.call('chat:stop', 'pty-chat-from-before');
    const terminal = { projectPath: project, taskNumber: null, worktreePath: null, label: 'Server' };
    const snapshot = {
      version: 1,
      terminals: [
        terminal,
        { ...terminal, label: 'Sandboxed', sandboxProvider: 'custom' },
        { ...terminal, label: 'A chat', surface: 'chat', ptyId: 'pty-chat-from-before' },
        // This server has no grant there yet, so it does not ask unprompted.
        { ...terminal, label: 'On the Desktop', projectPath: desktop, worktreePath: desktop },
      ],
    };
    expect(await ouid.call('settings:set-global', 'lastSession:snapshot', JSON.stringify(snapshot))).toMatchObject({
      success: true,
    });
    expect(await ouid.stop()).toBe(0);

    const terminals = async () =>
      (
        await ouid.call<Array<{ label: string; projectPath: string; sandbox?: { provider: string } | null }>>(
          'pty:get-active-sessions',
        )
      )
        .map((s) => `${s.label} on ${s.sandbox?.provider ?? 'host'}`)
        .sort();
    // Only macOS asks before a folder is read.
    const back = [
      ...(process.platform === 'darwin' ? [] : ['On the Desktop on host']),
      'Sandboxed on custom',
      'Server on host',
    ];
    ouid = await startOuid(world);
    await until('the terminals are back', async () => (await terminals()).length >= back.length);
    expect(await terminals()).toEqual(back);
    const chats = async () => (await ouid.call<Array<{ id: string }>>('chat:list-live')).map((c) => c.id);
    await until('the chat is back', async () => (await chats()).includes('pty-chat-from-before'));

    expect(await ouid.stop()).toBe(0);
    ouid = await startOuid(world);
    expect(await terminals()).toEqual(back);
  });

  test('a server whose app is gone ends its terminals and leaves once nothing has connected for a while, unless macOS runs the app from a copy', async () => {
    const world = createWorld();
    const installed = appResources(world.root, 'Ouijit.app');
    const moved = appResources(world.root, 'Moved.app');
    const ouid = await startOuid(world, {
      env: { OUIJIT_RETIRE_IDLE_MS: '300' },
      args: [`--app-resources=${installed}`],
    });
    const project = await addProject(ouid);
    const shell = await shellPid(ouid, project);

    await ouid.call('ouid:owner', moved);
    fs.rmSync(path.join(installed, 'ouid'), { recursive: true });
    await sleep(1500);
    expect(ouid.child.exitCode).toBeNull();
    fs.rmSync(path.join(moved, 'ouid'), { recursive: true });
    await sleep(1500);
    expect(ouid.child.exitCode).toBeNull();
    expect(alive(shell)).toBe(true);

    ouid.connection.close();
    expect(await ouid.exited).toBe(0);
    await until('its shell ended', () => !alive(shell), 5000);

    const translocated = path.join(world.root, 'AppTranslocation', 'A1B2', 'd', 'Ouijit.app', 'Contents', 'Resources');
    const copied = await startOuid(createWorld(), {
      env: { OUIJIT_RETIRE_IDLE_MS: '300' },
      args: [`--app-resources=${translocated}`],
    });
    copied.connection.close();
    await sleep(1500);
    expect(copied.child.exitCode).toBeNull();
    expect(await copied.stop()).toBe(0);
  });
});
