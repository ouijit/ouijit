import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { output, shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import type { MachineInfo } from '../../../types';

// ssh, stood in for by a script that runs the command here, as another user
// would: under a home of its own, so the remote ouid installs and keeps its
// state there. `bare` is a machine with no Node, whose user cannot linger.
const root = tmpDir('ouijit-machines-');
const remoteHome = path.join(root, 'remote-home');
const bareHome = path.join(root, 'bare-home');
const fakeSsh = path.join(root, 'ssh');
fs.mkdirSync(remoteHome);
fs.mkdirSync(bareHome);
// A Linux that will not let its user linger.
fs.mkdirSync(path.join(bareHome, 'bin'));
fs.writeFileSync(
  path.join(bareHome, 'bin', 'loginctl'),
  '#!/bin/sh\ncase "$1" in show-user) echo no ;; *) exit 1 ;; esac\n',
  { mode: 0o755 },
);
fs.writeFileSync(
  fakeSsh,
  `#!/bin/sh
while [ "$1" = -T ] || [ "$1" = -o ]; do [ "$1" = -o ] && shift; shift; done
home="$FAKE_REMOTE_HOME"
[ "$1" = bare ] && home="$FAKE_BARE_HOME" && PATH="$FAKE_BARE_HOME/bin:/usr/bin:/bin"
shift
unset LINEAR_API_KEY
cd "$home" && HOME="$home" exec /bin/sh -c "$1"
`,
  { mode: 0o755 },
);
fs.mkdirSync(path.join(root, '.ssh'));
fs.writeFileSync(
  path.join(root, '.ssh', 'config'),
  'Host standin\n  HostName localhost\nHost bare\nHost *\n  ServerAliveInterval 30\n',
);

// Linear, stood in for by a server that says who a key belongs to.
const keysSeen: string[] = [];
const linear = http.createServer((req, res) => {
  keysSeen.push(String(req.headers.authorization));
  res.setHeader('content-type', 'application/json');
  res.end(
    JSON.stringify({
      data: { viewer: { id: 'u1', name: 'Ada', displayName: 'ada' }, organization: { id: 'o1', name: 'Acme' } },
    }),
  );
});

let local: OuidProcess;

beforeAll(async () => {
  await new Promise<void>((resolve) => linear.listen(0, '127.0.0.1', resolve));
  local = await startOuid(path.join(root, 'local'), {
    HOME: root,
    OUIJIT_SSH: fakeSsh,
    FAKE_REMOTE_HOME: remoteHome,
    FAKE_BARE_HOME: bareHome,
    LINEAR_API_KEY: 'lin_api_kept_here',
    OUIJIT_LINEAR_API_URL: `http://127.0.0.1:${(linear.address() as AddressInfo).port}`,
  });
}, 60_000);

afterAll(async () => {
  for (const host of ['standin', 'bare']) {
    await local?.connection.invoke('machines:set-enabled', [host, false]).catch(() => undefined);
  }
  if (local) await shutDown(local);
  linear.close();
  // The remote ouid outlives the bridge, as it would on a real machine.
  execSync(`pkill -TERM -f '${root}/.*/.ouijit/ouid/ouid.cjs' || true`);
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
    expect(listed.map((m) => m.host)).toEqual(['standin', 'bare']);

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

    // Linear there reads with the key kept here, which never goes there.
    const linearThere = await connection.invoke('linear:connection', [remoteRepo, true]);
    expect(linearThere).toMatchObject({ connected: true, storage: 'relayed', viewer: { name: 'Ada' } });
    expect(linearThere).not.toHaveProperty('masked');
    expect(keysSeen).toEqual(['lin_api_kept_here']);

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

    // The CLI here lists the terminal there, and works on the machine's own tasks.
    const api = (await connection.invoke('e2e:api', [])) as { url: string; token: string };
    const cli = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, [path.resolve(__dirname, '../../../../dist-cli/ouijit.js'), ...args], {
          env: { ...process.env, OUIJIT_API_URL: api.url, OUIJIT_API_TOKEN: api.token },
          encoding: 'utf8',
        }),
      ) as unknown;
    expect(cli('session', 'list')).toContainEqual(
      expect.objectContaining({ sessionId: spawned.ptyId, projectPath: remoteRepo }),
    );
    expect(cli('task', 'create', 'On the machine', '--project', remoteRepo)).toMatchObject({ success: true });
    expect(cli('task', 'list', '--project', remoteRepo)).toContainEqual(
      expect.objectContaining({ name: 'On the machine' }),
    );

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

    // The task was the machine's: with it let go, this one has no such task.
    await connection.invoke('machines:set-enabled', ['standin', false]);
    let tasks: unknown = [];
    try {
      tasks = cli('task', 'list', '--project', remoteRepo);
    } catch {
      // no such project here
    }
    expect(tasks).not.toContainEqual(expect.objectContaining({ name: 'On the machine' }));
  }, 120_000);

  test('a machine without Node is given the one this ouid runs on, and one whose user cannot linger says how to fix that', async () => {
    const { connection } = local;
    // Already fetched, as one machine like it would have had it fetched.
    const cached = path.join(
      local.userData,
      'ouid',
      'runtimes',
      `node-v${process.versions.node}-${process.platform}-${process.arch}`,
      'bin',
      'node',
    );
    fs.mkdirSync(path.dirname(cached), { recursive: true });
    fs.copyFileSync(process.execPath, cached);

    await connection.invoke('machines:set-enabled', ['bare', true]);
    const connected = await until(
      async () => (await connection.invoke('machines:list', [])) as MachineInfo[],
      (machines) =>
        machines.find((m) => m.host === 'bare')?.status !== 'connecting' &&
        machines.find((m) => m.host === 'bare')?.status !== 'installing',
      'never settled',
    );
    expect(connected.find((m) => m.host === 'bare')).toMatchObject({
      status: 'connected',
      warning: expect.stringContaining(`sudo loginctl enable-linger ${os.userInfo().username}`),
    });
    const shipped = path.join(bareHome, '.ouijit', 'ouid', 'node', 'bin', 'node');
    expect(fs.existsSync(shipped)).toBe(true);

    const repo = path.join(bareHome, 'proj');
    fs.mkdirSync(repo);
    execSync('git init -q', { cwd: repo });
    const there = `ssh://bare${repo}`;
    expect(await connection.invoke('add-project', [there])).toMatchObject({ success: true });
    const spawned = (await connection.invoke('pty:spawn', [
      { cwd: there, projectPath: there, cols: 80, rows: 24 },
    ])) as {
      ptyId: string;
    };
    const printed = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, 'echo "cli=$OUIJIT_CLI_NODE"\r']);
    await printed.waitFor(`cli=${shipped}`);
    connection.send('pty:kill', [spawned.ptyId]);
  }, 120_000);
});
