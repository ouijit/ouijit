import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { addProject, createWorld, startOuid, tmpDir, until, type Ouid } from '../harness/ouid';
import { openWindow } from '../harness/window';
import { recordPushes } from './pushes';

const exec = promisify(execFile);

async function shell(ouid: Ouid, project: string, command?: string): Promise<string> {
  const spawned = await ouid.call<{ success: boolean; ptyId: string; error?: string }>('pty:spawn', {
    cwd: project,
    projectPath: project,
    cols: 80,
    rows: 24,
    ...(command && { command }),
  });
  if (!spawned.success) throw new Error(`pty:spawn: ${spawned.error}`);
  return spawned.ptyId;
}

async function postHook(ouid: Ouid, body: string, token?: string, method = 'POST', route = '/hook') {
  const { url } = await ouid.api();
  const response = await fetch(`${url}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    ...(method === 'POST' && { body }),
  });
  return response.status;
}

/**
 * Stands in for Claude Code at the process boundary: given the `--settings`
 * the wrapper adds, it runs its UserPromptSubmit hook as Claude would.
 */
const FAKE_CLAUDE = `#!/bin/bash
while [ $# -gt 0 ]; do
  if [ "$1" = "--settings" ]; then
    shift
    eval "$(node -e 'console.log(JSON.parse(process.argv[1]).hooks.UserPromptSubmit[0].hooks[0].command)' "$1")"
    echo fake-claude-hooked
    exit 0
  fi
  shift
done
echo fake-claude-bare
`;

describe("an agent's status", () => {
  test('reaches the window only for the live terminal whose token sent it', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const pushes = recordPushes(ouid);
    const ptyId = await shell(ouid, project);
    const own = await ouid.tokenFor(ptyId, true);
    const status = (body: unknown, token = own) => postHook(ouid, JSON.stringify(body), token);

    expect(await status({ action: 'status', ptyId, status: 'thinking' })).toBe(200);
    expect(await pushes.next('agent-hook-status')).toEqual([ptyId, 'thinking']);
    expect(await status({ action: 'status', ptyId, status: 'ready' })).toBe(200);
    expect(await pushes.next('agent-hook-status')).toEqual([ptyId, 'ready']);
    expect(await ouid.call('hooks:get-status', ptyId)).toEqual({ status: 'ready', thinkingCount: 1 });
    expect(await ouid.call('hooks:get-status', 'pty-never-reported')).toBeNull();

    expect(await status({ action: 'status', ptyId, status: 'running' })).toBe(200);
    expect(await status({ action: 'status', status: 'thinking' })).toBe(400);
    expect(await status({ action: 'status', ptyId: 123, status: 'thinking' })).toBe(400);
    expect(await status({ action: 'unknown-action', ptyId })).toBe(200);
    for (const action of ['plan', 'plan-ready']) {
      expect(await status({ action, ptyId, filename: 'a-plan.md' })).toBe(200);
    }
    const sibling = await ouid.tokenFor('pty-sibling', false);
    expect(await status({ action: 'status', ptyId, status: 'thinking' }, sibling)).toBe(403);
    const gone = await ouid.tokenFor('pty-not-running', true);
    expect(await status({ action: 'status', ptyId: 'pty-not-running', status: 'thinking' }, gone)).toBe(200);
    expect(await postHook(ouid, JSON.stringify({ action: 'status', ptyId, status: 'thinking' }))).toBe(401);
    expect(await postHook(ouid, 'not-json{{{', own)).toBe(400);
    expect(await postHook(ouid, '', own, 'GET')).toBe(404);
    expect(await postHook(ouid, '{}', own, 'POST', '/other')).toBe(404);

    expect(await status({ action: 'status', ptyId, status: 'thinking' })).toBe(200);
    expect(await pushes.next('agent-hook-status')).toEqual([ptyId, 'thinking']);
    expect(pushes.of('agent-hook-status')).toHaveLength(3);
  });

  test('the ouijit-hook script ouid installs reports as the session it runs in, and stays quiet outside one', async () => {
    const ouid = await startOuid();
    const project = await addProject(ouid);
    const pushes = recordPushes(ouid);
    const ptyId = await shell(ouid, project);
    const script = path.join(ouid.world.home, '.config', 'Ouijit', 'bin', 'ouijit-hook');
    const { url } = await ouid.api();
    const token = await ouid.tokenFor(ptyId, true);
    const run = (status: string, env: Record<string, string>) =>
      exec('bash', [script, 'status', `status=${status}`], { env: { PATH: process.env.PATH ?? '', ...env } });

    await run('thinking', { OUIJIT_API_URL: url, OUIJIT_SESSION_ID: ptyId, OUIJIT_API_TOKEN: token });
    expect(await pushes.next('agent-hook-status')).toEqual([ptyId, 'thinking']);

    const quiet: Array<Record<string, string>> = [
      { OUIJIT_SESSION_ID: ptyId, OUIJIT_API_TOKEN: token },
      { OUIJIT_API_URL: url, OUIJIT_SESSION_ID: ptyId },
      { OUIJIT_API_URL: url, OUIJIT_SESSION_ID: 'pty with spaces', OUIJIT_API_TOKEN: token },
    ];
    for (const env of quiet) expect((await run('thinking', env)).stderr).toBe('');

    await run('ready', { OUIJIT_API_URL: url, OUIJIT_SESSION_ID: ptyId, OUIJIT_API_TOKEN: token });
    expect(await pushes.next('agent-hook-status')).toEqual([ptyId, 'ready']);
    expect(pushes.of('agent-hook-status')).toHaveLength(2);
  });

  test("Claude started in an ouid terminal reports through the wrapper, even when the user's shell startup puts another claude first", async () => {
    const world = createWorld();
    const realClaude = tmpDir('real-claude-');
    fs.writeFileSync(path.join(realClaude, 'claude'), FAKE_CLAUDE, { mode: 0o755 });
    for (const rc of ['.zshrc', '.bashrc']) {
      fs.writeFileSync(path.join(world.home, rc), `export PATH="${realClaude}:$PATH"\necho user-rc-ran\n`);
    }
    const ouid = await startOuid(world);
    const project = await addProject(ouid);
    const window = openWindow(ouid);
    const pushes = recordPushes(ouid);

    const ptyId = await shell(ouid, project, 'claude');
    expect(await pushes.next('agent-hook-status')).toEqual([ptyId, 'thinking']);
    await until('claude ran with the wrapper', () => window.output(ptyId).includes('fake-claude-hooked'));
    expect(window.output(ptyId)).toContain('user-rc-ran');
    expect(window.output(ptyId)).not.toContain('fake-claude-bare');
  });
});
