import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { addProject, createWorld, socketPathFor, startOuid, until, type Ouid } from '../harness/ouid';
import { fakeAcpAgent } from '../harness/fakeAcp';
import { output, pids, signalAll, spawnTerminal } from './terminal';

/** What launchd gives a job: the system's PATH and nothing the user's shell adds. */
const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const LOGIN_SHELL = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';

const squatter = net.createServer();
afterAll(() => squatter.close());

const apiPort = async (ouid: Ouid) => Number(new URL((await ouid.api()).url).port);

describe('a server starting', () => {
  test('takes the API port it had before, or another when something else has it now', async () => {
    const world = createWorld();
    let ouid = await startOuid(world);
    const first = await apiPort(ouid);
    await ouid.stop();

    ouid = await startOuid(world);
    expect(await apiPort(ouid)).toBe(first);
    await ouid.stop();

    await new Promise<void>((resolve) => squatter.listen(first, '127.0.0.1', resolve));
    ouid = await startOuid(world);
    const moved = await apiPort(ouid);
    expect(moved).not.toBe(first);
    expect(moved).toBeGreaterThan(0);
    expect((await ouid.cli(['task', 'list', '--project', await addProject(ouid)])).code).toBe(0);
  }, 60_000);

  test("finds a tool only the user's shell puts on PATH, though launchd started it with the bare one", async () => {
    const world = createWorld();
    const localBin = path.join(world.home, '.local', 'bin');
    fs.mkdirSync(localBin, { recursive: true });
    // A gh of a version no system has, so finding it proves it is this one.
    fs.writeFileSync(path.join(localBin, 'gh'), '#!/bin/sh\necho "gh version 9.9.9 (2099-01-01)"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(localBin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // Slow, as a real rc often is, so a server that looks before the read ends misses it.
    const rc = 'sleep 1\nexport PATH="$HOME/.local/bin:$PATH"\n';
    for (const file of ['.zshrc', '.bash_profile', '.bashrc']) fs.appendFileSync(path.join(world.home, file), rc);

    const ouid = await startOuid(world, {
      env: { PATH: LAUNCHD_PATH, SHELL: LOGIN_SHELL, ZDOTDIR: world.home },
    });
    expect(await ouid.call('health:check')).toMatchObject({ git: true, claude: true, gh: true, ghVersion: '9.9.9' });
  }, 60_000);

  test('brings back terminals after the machine went down, even one whose shell the system ended a moment before', async () => {
    const world = createWorld();
    let ouid = await startOuid(world);
    const project = await addProject(ouid);
    const shellPid = async (label: string) => {
      const { ptyId } = await spawnTerminal(ouid, project, { label });
      const printed = output(ouid, ptyId);
      ouid.send('pty:write', ptyId, 'echo "pid=$$="\r');
      await printed.waitFor('=');
      return Number((await until('the shell printed its pid', () => /pid=(\d+)=/.exec(printed.text())))[1]);
    };
    await shellPid('Server');
    const tests = await shellPid('Tests');
    const holders = path.dirname(socketPathFor(world.userData));

    // A logout or shutdown signals every process at once, so a shell can end before the server hears it is going.
    const exited = new Promise<void>((resolve) =>
      ouid.onPush((channel) => channel.startsWith('pty:exit:') && resolve()),
    );
    process.kill(tests, 'SIGHUP');
    await exited;
    await ouid.stop();
    signalAll(holders, 'KILL');
    await until('the holders went', () => pids(holders) === '');

    ouid = await startOuid(world);
    const labels = async () =>
      (await ouid.call<Array<{ label: string }>>('pty:get-active-sessions')).map((s) => s.label).sort();
    await until('both terminals came back', async () => (await labels()).join() === 'Server,Tests');
  }, 60_000);

  test('brings back the chats it ran, even when another starts while it is still reading the login shell', async () => {
    const world = createWorld();
    const slowShell = path.join(world.root, 'slow-login-shell');
    fs.writeFileSync(slowShell, '#!/bin/sh\nsleep 3\nexec /bin/sh "$@"\n', { mode: 0o755 });
    const env = { SHELL: slowShell };
    let ouid = await startOuid(world, { env });
    const project = await addProject(ouid);
    await fakeAcpAgent(ouid);
    const start = (id: string) =>
      ouid.call('chat:start', { id, agent: 'acp', projectPath: project, cwd: project, taskId: null });
    await start('pty-first');
    await start('pty-second');
    await ouid.stop();

    ouid = await startOuid(world, { env });
    await start('pty-opened-on-launch');
    const live = async () => (await ouid.call<Array<{ id: string }>>('chat:list-live')).map((c) => c.id).sort();
    await until(
      'every chat is live',
      async () => (await live()).join() === 'pty-first,pty-opened-on-launch,pty-second',
      20_000,
    );
  }, 60_000);
});
