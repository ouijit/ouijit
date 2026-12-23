import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { addProject, createWorld, startOuid, type World } from '../harness/ouid';
import { spawnTerminal } from './terminal';

/**
 * Puts a nono in place of the world's own, where the server finds the one it ships: `pull` waits
 * until the test lets it finish, or fails, and `run` execs what comes after `--` unconfined.
 */
function fakeNono(world: World): { finishPulls(): void; failPulls(): void; pulled(): string[] } {
  const go = path.join(world.root, 'pulls-may-finish');
  const fail = path.join(world.root, 'pulls-fail');
  const log = path.join(world.root, 'pulled');
  const nono = path.join(world.root, 'resources', 'bin', 'nono');
  fs.rmSync(nono, { force: true });
  fs.writeFileSync(
    nono,
    `#!/bin/sh
case "$1" in
  pull)
    echo "$2" >> '${log}'
    while [ ! -f '${go}' ] && [ ! -f '${fail}' ]; do sleep 0.05; done
    if [ -f '${fail}' ]; then echo "registry unreachable" >&2; exit 1; fi
    exit 0 ;;
  run)
    while [ "$1" != "--" ]; do shift; done
    shift
    exec "$@" ;;
esac
exit 2
`,
    { mode: 0o755 },
  );
  return {
    finishPulls: () => fs.writeFileSync(go, ''),
    failPulls: () => fs.writeFileSync(fail, ''),
    pulled: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []),
  };
}

type Spawned = { success: boolean; ptyId?: string; error?: string };

test("a nono terminal waits for nono's agent packs to be pulled while everything else carries on, and every one waiting fails if they cannot be", async () => {
  const world = createWorld();
  const ouid = await startOuid(world);
  const nono = fakeNono(world);
  const project = await addProject(ouid);
  const options = { cwd: project, projectPath: project, cols: 80, rows: 24, sandbox: 'nono' };

  let settled = false;
  const waiting = ouid.call<Spawned>('pty:spawn', options).finally(() => (settled = true));
  await expect.poll(() => nono.pulled(), { timeout: 10_000 }).toEqual(['nolabs-ai/claude']);
  const host = await spawnTerminal(ouid, { cwd: project });
  host.write('echo "host-$((6 * 7))"');
  await host.waitFor(/host-42/);
  expect(await ouid.call('settings:get-global', 'nothing-here')).toBeNull();
  expect(settled).toBe(false);

  nono.finishPulls();
  const spawned = await waiting;
  expect(spawned.success).toBe(true);
  expect(nono.pulled()).toEqual(['nolabs-ai/claude', 'nolabs-ai/codex', 'nolabs-ai/opencode', 'nolabs-ai/pi']);

  const failing = createWorld();
  const other = await startOuid(failing);
  const broken = fakeNono(failing);
  const elsewhere = await addProject(other);
  const shell = await spawnTerminal(other, { cwd: elsewhere });
  const both = [1, 2].map(() =>
    other.call<Spawned>('pty:spawn', { ...options, cwd: elsewhere, projectPath: elsewhere }),
  );
  await expect.poll(() => broken.pulled(), { timeout: 10_000 }).toEqual(['nolabs-ai/claude']);
  const wrapped = other.request<{ error?: string }>('POST', '/api/sandbox/wrap', {
    token: await other.tokenFor(shell.id, true),
    body: { argv: ['true'], cwd: elsewhere, backend: 'nono' },
  });
  broken.failPulls();
  const why = "Could not install the nono agent profile 'nolabs-ai/claude' (needed for sandboxing)";
  for (const result of await Promise.all(both)) {
    expect(result.success).toBe(false);
    expect(result.error).toContain(why);
    expect(result.error).toContain('registry unreachable');
  }
  const refused = await wrapped;
  expect(refused.status).toBe(409);
  expect(refused.body.error).toContain(why);
}, 60_000);
