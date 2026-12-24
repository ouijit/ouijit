import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import { output, pids } from './ouidProcess';
import { bareHome, managerLog, local, machine, offline, until } from './machinesHarness';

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
    const holders = path.join(bareHome, '.ouijit', 'ouid', 'bin', 'ouijit-holder');
    await until(
      async () => pids(holders),
      (left) => left === '',
      'its terminals never ended',
    );
  }, 120_000);
});
