import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { output, shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import type { MachineInfo } from '../../../types';

// ssh, stood in for by a script that runs the command here, as another user
// would: under a home of its own, so the remote ouid installs and keeps its
// state there.
const root = tmpDir('ouijit-machines-');
const remoteHome = path.join(root, 'remote-home');
const fakeSsh = path.join(root, 'ssh');
fs.mkdirSync(remoteHome);
fs.writeFileSync(
  fakeSsh,
  `#!/bin/sh
while [ "$1" = -T ] || [ "$1" = -o ]; do [ "$1" = -o ] && shift; shift; done
shift
cd "$FAKE_REMOTE_HOME" && HOME="$FAKE_REMOTE_HOME" exec /bin/sh -c "$1"
`,
  { mode: 0o755 },
);
fs.mkdirSync(path.join(root, '.ssh'));
fs.writeFileSync(
  path.join(root, '.ssh', 'config'),
  'Host standin\n  HostName localhost\nHost *\n  ServerAliveInterval 30\n',
);

let local: OuidProcess;

beforeAll(async () => {
  local = await startOuid(path.join(root, 'local'), {
    HOME: root,
    OUIJIT_SSH: fakeSsh,
    FAKE_REMOTE_HOME: remoteHome,
  });
}, 60_000);

afterAll(async () => {
  await local?.connection.invoke('machines:set-enabled', ['standin', false]).catch(() => undefined);
  if (local) await shutDown(local);
  // The remote ouid outlives the bridge, as it would on a real machine.
  execSync(`pkill -TERM -f '${remoteHome}/.ouijit/ouid/ouid.cjs' || true`);
});

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 45_000;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe('another machine', () => {
  test('installs ouid there over ssh, and its projects and terminals join this one, each call going to the machine it is about', async () => {
    const { connection } = local;
    const listed = (await connection.invoke('machines:list', [])) as MachineInfo[];
    expect(listed.map((m) => m.host)).toEqual(['standin']);

    await connection.invoke('machines:set-enabled', ['standin', true]);
    await until(
      async () => (await connection.invoke('machines:list', [])) as MachineInfo[],
      (machines) => machines[0]?.status === 'connected',
      'never connected',
    );
    expect(fs.existsSync(path.join(remoteHome, '.ouijit', 'ouid', 'ouid.cjs'))).toBe(true);
    expect(fs.existsSync(path.join(remoteHome, '.ouijit', 'ouid', 'bin', 'ouijit-holder'))).toBe(true);

    // A project on the machine, added from here under its ssh:// name.
    const repo = path.join(remoteHome, 'proj');
    fs.mkdirSync(repo);
    execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
    const remoteRepo = `ssh://standin${repo}`;
    const added = (await connection.invoke('add-project', [remoteRepo])) as { success: boolean; error?: string };
    expect(added).toMatchObject({ success: true });
    const projects = (await connection.invoke('get-projects', [])) as { path: string }[];
    expect(projects.map((p) => p.path)).toContain(remoteRepo);

    // A terminal there: spawned, typed into and listed by id, like a local one.
    const spawned = (await connection.invoke('pty:spawn', [
      { cwd: remoteRepo, projectPath: remoteRepo, cols: 80, rows: 24 },
    ])) as { success: boolean; ptyId: string; error?: string };
    expect(spawned).toMatchObject({ success: true });
    const printed = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, 'echo "on $HOME"\r']);
    await printed.waitFor(`on ${remoteHome}`);
    const sessions = (await connection.invoke('pty:get-active-sessions', [])) as {
      ptyId: string;
      projectPath: string;
    }[];
    expect(sessions).toContainEqual(expect.objectContaining({ ptyId: spawned.ptyId, projectPath: remoteRepo }));

    connection.send('pty:kill', [spawned.ptyId]);
    await until(
      async () => (await connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[],
      (live) => !live.some((s) => s.ptyId === spawned.ptyId),
      'the remote terminal never ended',
    );
    await until(
      async () =>
        execSync(`pgrep -f -- '--${spawned.ptyId.split('-').pop()}.sock' || true`)
          .toString()
          .trim(),
      (pids) => pids === '',
      'its process outlived it',
    );
  }, 120_000);
});
