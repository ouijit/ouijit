import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { addProject, startOuid, tmpDir, until } from '../harness/ouid';
import { inProject, openTerminal, passthroughLauncher, startTask, useSandbox } from './sessions';

test('ouijit sandbox runs one command from a host terminal under the launcher, with a token of its own that goes when it ends', async () => {
  const ouid = await startOuid();
  const project = await addProject(ouid);
  const launcher = passthroughLauncher();
  await useSandbox(ouid, project, `${launcher.file} --strict`);
  const task = await startTask(ouid, project, 'Fix auth');
  const terminal = await openTerminal(ouid, project, { task });

  const sandboxedShell = await openTerminal(ouid, project, { task, sandboxed: true });
  const refused = await ouid.cli(['sandbox', '--custom', '--', 'true'], {
    session: sandboxedShell,
    sandboxed: true,
    cwd: task.worktreePath,
  });
  expect(refused.stderr).toMatch(/Forbidden/);

  const dir = tmpDir('ouid-wrapped-');
  const tokenFile = path.join(dir, 'token');
  const go = path.join(dir, 'go');
  const script = `printf %s "$OUIJIT_API_TOKEN" > ${tokenFile}; while [ ! -e ${go} ]; do sleep 0.05; done`;
  const pushes: unknown[] = [];
  ouid.onPush((channel, args) => channel === 'terminal-sandbox' && pushes.push(args[0]));

  const running = ouid.cli(['sandbox', '--custom', '--', 'sh', '-c', script], {
    session: terminal,
    cwd: task.worktreePath,
  });
  const token = await until('the wrapped command has its token', () =>
    fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8') : '',
  );
  expect(launcher.calls()).toContainEqual(['--strict', '--', 'sh', '-c', script]);
  expect(pushes).toEqual([{ ptyId: terminal, sandboxProvider: 'custom' }]);

  const status = async (method: string, route: string, body?: unknown) =>
    (await ouid.request(method, route, { token, body })).status;
  expect(await status('GET', '/api/tasks/current')).toBe(200);
  expect(
    await status('PATCH', inProject(`/api/tasks/${task.taskNumber}/status`, project), { status: 'in_review' }),
  ).toBe(403);
  expect(await status('GET', '/api/hooks')).toBe(403);
  expect(await status('POST', '/api/sandbox/wrap', { argv: ['true'], cwd: task.worktreePath, backend: 'custom' })).toBe(
    403,
  );

  fs.writeFileSync(go, '');
  expect((await running).code).toBe(0);
  expect(await status('GET', '/api/tasks/current')).toBe(401);
  await until('the window hears the terminal is back on the host', () => pushes.length === 2);
  expect(pushes[1]).toEqual({ ptyId: terminal });
});
