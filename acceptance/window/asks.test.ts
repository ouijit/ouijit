import { describe, expect, test } from 'vitest';
import { addProject, startOuid, until, type Ouid } from '../harness/ouid';
import { openWindow, type OpResponse } from '../harness/window';
import { opsOf } from './board';

interface Decision {
  id: string;
  from: string;
  kind: 'ask';
  message?: string;
  ask: { command: string; cwd: string; wait?: boolean };
}

function held(ouid: Ouid, command: string): Promise<Decision> {
  return until(command, async () =>
    (await ouid.call<Decision[]>('decisions:list')).find((decision) => decision.ask.command === command),
  );
}

describe("a terminal's ask", () => {
  test('waits on the user, runs once approved where the window starts it, is read back by its asker however it went, and goes declined with its terminal', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const started = await ouid.call<{ success: boolean; task: { taskNumber: number }; worktreePath: string }>(
      'task:create-and-start',
      project,
      'Fix auth',
    );
    const worktree = started.worktreePath;
    const spawned = await ouid.call<{ ptyId: string }>('pty:spawn', {
      cwd: worktree,
      projectPath: project,
      taskId: started.task.taskNumber,
      worktreePath: worktree,
      cols: 80,
      rows: 24,
    });
    const from = spawned.ptyId;
    const window = openWindow(ouid);
    const answers: OpResponse[] = [];
    window.handle('ask', () => answers.shift() ?? { ok: true, started: 'running' });
    const changes: Decision[][] = [];
    ouid.onPush((channel, args) => {
      if (channel === 'decisions:changed') changes.push(args[0] as Decision[]);
    });
    const ouijit = <T>(...args: string[]) => ouid.run<T>(args, { session: from });
    const decide = (id: string, choice: { kind: 'run'; privately?: boolean } | { kind: 'decline' }) =>
      ouid.call<boolean>('decisions:decide', id, choice);
    const end = (id: string, run: { exitCode: number | null; output: string; stopped?: boolean }) =>
      ouid.call('cli-asks:ended', id, run);

    const signing = ouijit('ask', 'run', '--wait', '-m', 'Needs the keychain', '--', 'npm', 'run', 'sign');
    const sign = await held(ouid, 'npm run sign');
    expect(sign).toMatchObject({
      from,
      kind: 'ask',
      message: 'Needs the keychain',
      ask: { command: 'npm run sign', cwd: worktree, wait: true },
    });
    expect(changes.at(-1)).toEqual([sign]);

    expect(await decide(sign.id, { kind: 'run', privately: true })).toBe(true);
    expect(opsOf(window, 'ask')).toEqual([
      { askId: sign.id, fromPtyId: from, privately: true, ask: expect.objectContaining({ command: 'npm run sign' }) },
    ]);
    expect(changes.at(-1)).toEqual([]);
    expect(await ouijit('ask', 'get', sign.id)).toEqual({
      command: 'npm run sign',
      cwd: worktree,
      id: sign.id,
      status: 'running',
    });
    await end(sign.id, { exitCode: 0, output: 'signed with the keychain' });
    const signed = {
      command: 'npm run sign',
      cwd: worktree,
      id: sign.id,
      status: 'exited',
      exitCode: 0,
      private: true,
    };
    expect(await signing).toEqual(signed);
    expect(await ouijit('ask', 'get', sign.id)).toEqual(signed);
    expect(await decide(sign.id, { kind: 'decline' })).toBe(false);

    const cleaning = ouijit('ask', 'run', '--wait', '--', 'rm', '-rf', 'dist');
    const clean = await held(ouid, 'rm -rf dist');
    await decide(clean.id, { kind: 'decline' });
    expect(await cleaning).toEqual({ command: 'rm -rf dist', cwd: worktree, id: clean.id, status: 'declined' });

    const pushing = await ouijit<{ id: string }>('ask', 'run', '--', 'git', 'push');
    expect(pushing).toEqual({ command: 'git push', cwd: worktree, id: pushing.id, status: 'pending' });
    await decide(pushing.id, { kind: 'run' });
    await end(pushing.id, { exitCode: 1, output: `${'noise\n'.repeat(150)}rejected: non-fast-forward` });
    const pushed = await ouijit<{ status: string; exitCode: number; output: string }>('ask', 'get', pushing.id);
    expect(pushed).toMatchObject({ status: 'exited', exitCode: 1 });
    expect(pushed.output.split('\n')).toHaveLength(100);
    expect(pushed.output.endsWith('rejected: non-fast-forward')).toBe(true);
    await end(pushing.id, { exitCode: 0, output: 'again' });
    expect(await ouijit('ask', 'get', pushing.id)).toMatchObject({ exitCode: 1 });

    const serving = await ouijit<{ id: string }>('ask', 'run', '--', 'npm', 'run', 'serve');
    await decide(serving.id, { kind: 'run' });
    await end(serving.id, { exitCode: 0, output: 'bye', stopped: true });
    expect(await ouijit('ask', 'get', serving.id)).toMatchObject({ status: 'exited', exitCode: 0, stopped: true });

    // What the window makes of an approval: a tab it opened, or nothing it could run.
    answers.push({ ok: true, started: 'opened' }, { ok: false, error: 'The card is gone' });
    const opening = await ouijit<{ id: string }>('ask', 'run', '--', 'open', 'http://localhost:3000');
    await decide(opening.id, { kind: 'run' });
    expect(await ouijit('ask', 'get', opening.id)).toMatchObject({ status: 'opened' });
    const failing = await ouijit<{ id: string }>('ask', 'run', '--', 'make');
    await decide(failing.id, { kind: 'run' });
    expect(await ouijit('ask', 'get', failing.id)).toMatchObject({ status: 'declined' });

    const stranger = await ouid.tokenFor('pty-stranger', true);
    expect((await ouid.request('GET', `/api/ask/${pushing.id}`, { token: stranger })).status).toBe(404);
    expect((await ouid.cli(['ask', 'get', 'no-such-ask'], { session: from })).stderr).toContain('No ask with that id');
    expect((await ouid.cli(['ask', 'script', 'Deploy'], { session: from })).stderr).toContain('No script named Deploy');

    const before = window.ops.length;
    const tagging = await ouijit<{ id: string }>('ask', 'run', '--', 'git', 'tag', 'v2');
    const deploying = ouijit('ask', 'run', '--wait', '--', 'make', 'deploy');
    const deploy = await held(ouid, 'make deploy');
    expect((await ouid.call<Decision[]>('decisions:list')).map((d) => d.ask.command)).toEqual([
      'git tag v2',
      'make deploy',
    ]);
    ouid.send('pty:kill', from);
    expect(await deploying).toEqual({ command: 'make deploy', cwd: worktree, id: deploy.id, status: 'declined' });
    await until('nothing waits', async () => (await ouid.call<Decision[]>('decisions:list')).length === 0);
    expect(changes.at(-1)).toEqual([]);
    const tag = await ouid.request<{ data: unknown }>('GET', `/api/ask/${tagging.id}`, {
      token: await ouid.tokenFor(from, true),
    });
    expect(tag.body.data).toMatchObject({ status: 'declined' });
    expect(opsOf(window, 'ask', before)).toEqual([]);
  });
});
