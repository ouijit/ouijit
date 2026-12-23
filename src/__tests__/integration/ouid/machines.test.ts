import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { output, pids, shutDown, signalAll, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import type { MachineInfo } from '../../../types';

// ssh, stood in for by a script that runs the command here, as another user
// would: under a home of its own, so the remote ouid installs and keeps its
// state there. `bare` is a machine with no Node, whose user cannot linger.
const root = tmpDir('ouijit-machines-');
const bareHome = path.join(root, 'bare-home');
const fakeSsh = path.join(root, 'ssh');
fs.mkdirSync(bareHome);
// Its systemd user manager: none to run a unit, and one that notes what it is asked to enable.
const managerBin = path.join(root, 'manager-bin');
const managerLog = path.join(root, 'systemctl.log');
fs.mkdirSync(managerBin);
fs.writeFileSync(path.join(managerBin, 'systemd-run'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
fs.writeFileSync(
  path.join(managerBin, 'systemctl'),
  `#!/bin/sh\necho "$*" >> '${managerLog}'\n[ "$2" = start ] && exit 1\nexit 0\n`,
  { mode: 0o755 },
);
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
while [ $# -gt 1 ]; do
  case "$1" in
    -S|-o|-p|-O) shift 2 ;;
    -A|-T) shift ;;
    *) break ;;
  esac
done
shift
PATH="${bareHome}/bin:${managerBin}:/usr/bin:/bin"
cd "${bareHome}" && HOME="${bareHome}" exec /bin/sh -c "$1"
`,
  { mode: 0o755 },
);
fs.mkdirSync(path.join(root, '.ssh'));
fs.writeFileSync(path.join(root, '.ssh', 'config'), 'Host bare\n  User builder\n');

let local: OuidProcess;

beforeAll(async () => {
  local = await startOuid(path.join(root, 'local'), { HOME: root, OUIJIT_SSH: fakeSsh });
}, 60_000);

afterAll(async () => {
  await local?.connection.invoke('machines:set-enabled', ['bare', false]).catch(() => undefined);
  if (local) await shutDown(local);
  // The remote ouid outlives the bridge, as it would on a real machine, and writes its state as it stops.
  await stopRemote(bareHome);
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

function machine(host: string): () => Promise<MachineInfo> {
  return async () =>
    ((await local.connection.invoke('machines:list', [])) as MachineInfo[]).find((m) => m.host === host)!;
}

/** End the ouid running in a stand-in home, as a reboot there would. */
async function stopRemote(home: string): Promise<void> {
  const pattern = `${home}/.ouijit/ouid/ouid.cjs`;
  const running = pids(pattern).split('\n').filter(Boolean);
  signalAll(pattern, 'TERM');
  // The machine's connection may start the next one before this looks, so it waits for these to go.
  await until(
    async () => pids(pattern).split('\n'),
    (now) => !running.some((pid) => now.includes(pid)),
    'the remote ouid never stopped',
  );
}

/** Let go of a machine, change what is on it while nothing is connected, and turn it back on. */
async function offline(host: string, home: string, change: () => void): Promise<void> {
  await local.connection.invoke('machines:set-enabled', [host, false]);
  await stopRemote(home);
  change();
  await local.connection.invoke('machines:set-enabled', [host, true]);
}

describe('another machine', () => {
  test('a machine without Node is given the one this ouid runs on; it says how to keep agents past logout, starts at login when asked, and refuses sandboxes without a verified nono', async () => {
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

    const bare = machine('bare');
    await connection.invoke('machines:set-enabled', ['bare', true]);
    await connection.invoke('machines:install', ['bare']);
    expect(await bare()).toMatchObject({
      status: 'connected',
      linger: `sudo loginctl enable-linger ${os.userInfo().username}`,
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
    connection.send('pty:write', [spawned.ptyId, 'ouijit --help >/dev/null && echo "cli=$(command -v ouijit)"\r']);
    await printed.waitFor(`cli=${path.join(bareHome, '.config', 'Ouijit', 'bin', 'ouijit')}`);
    connection.send('pty:kill', [spawned.ptyId]);

    // A Mac there starts it at login with a launch agent of its own; a Linux, with a systemd user unit.
    await connection.invoke('machines:set-option', ['bare', 'startAtBoot', true]);
    if (process.platform === 'darwin') {
      const plist = path.join(bareHome, 'Library', 'LaunchAgents', 'com.ouijit.ouid.remote.plist');
      expect(fs.readFileSync(plist, 'utf8')).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
      expect(fs.readFileSync(plist, 'utf8')).toContain(path.join(bareHome, '.ouijit', 'ouid', 'ouid'));
      await connection.invoke('machines:set-option', ['bare', 'startAtBoot', false]);
      expect(fs.existsSync(plist)).toBe(false);
    } else {
      const unit = path.join(bareHome, '.config', 'systemd', 'user', 'ouijit-ouid.service');
      expect(fs.readFileSync(unit, 'utf8')).toContain('ExecStart=%h/.ouijit/ouid/ouid');
      expect(fs.readFileSync(managerLog, 'utf8')).toContain('--user enable ouijit-ouid.service');
      await connection.invoke('machines:set-option', ['bare', 'startAtBoot', false]);
      expect(fs.existsSync(unit)).toBe(false);
      expect(fs.readFileSync(managerLog, 'utf8')).toContain('--user disable ouijit-ouid.service');
    }

    const reason = 'No sandbox here: nono could not be verified (no release for it)';
    await offline('bare', bareHome, () =>
      fs.writeFileSync(path.join(bareHome, '.ouijit', 'ouid', 'no-sandbox'), reason),
    );
    await connection.invoke('machines:connect', ['bare']);
    expect(await bare()).toMatchObject({ status: 'connected', noSandbox: reason });
    const refused = (await connection
      .invoke('pty:spawn', [{ cwd: there, projectPath: there, cols: 80, rows: 24, sandbox: 'nono' }])
      .catch((error: Error) => ({ success: false, error: error.message }))) as { success: boolean; error?: string };
    expect(refused).toMatchObject({ success: false, error: expect.stringContaining(reason) });

    // Trying again puts a verified nono beside the same release, which takes it up without restarting.
    await connection.invoke('machines:retry-sandbox', ['bare']);
    const verified = await bare();
    expect(verified.status).toBe('connected');
    expect(verified.noSandbox).toBeUndefined();
    expect(fs.existsSync(path.join(bareHome, '.ouijit', 'ouid', 'no-sandbox'))).toBe(false);
    const sandboxed = (await connection
      .invoke('pty:spawn', [{ cwd: there, projectPath: there, cols: 80, rows: 24, sandbox: 'nono' }])
      .catch((error: Error) => ({ success: false, error: error.message }))) as { success: boolean; ptyId?: string };
    expect(sandboxed).toMatchObject({ success: true });
    connection.send('pty:kill', [sandboxed.ptyId!]);
  }, 120_000);
});
