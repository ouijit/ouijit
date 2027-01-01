import { execFileSync, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, test } from 'vitest';
import type { MachineInfo } from '../../../types';
import { lockedHome, oldlibcHome, sshDown, sshLog, local, until, machine } from './machinesHarness';

describe('another machine', () => {
  test('a machine is saved only once its ouid answers: a login it needs or a system it cannot run on is said so, cancelling keeps nothing, and removing it deletes what was installed', async () => {
    const { connection } = local;
    await expect(connection.invoke('machines:add', ['-oProxyCommand=touch x'])).rejects.toThrow(/Enter a host/);
    const host = 'me@locked:2222';
    const locked = machine(host);
    const listed = async () => ((await connection.invoke('machines:list', [])) as MachineInfo[]).map((m) => m.host);

    await connection.invoke('machines:add', [host, 'lab']);
    expect(await until(locked, (m) => !!m?.adding?.error, 'never failed')).toMatchObject({
      name: 'lab',
      target: host,
      added: false,
      adding: { error: { reason: "Needs login: ssh couldn't log in with your keys.", login: true } },
    });
    expect(fs.readFileSync(sshLog, 'utf8')).toContain('-p 2222 me@locked');
    await connection.invoke('machines:cancel-add', [host]);
    expect(await listed()).not.toContain(host);

    await connection.invoke('machines:add', [host, 'lab']);
    await until(locked, (m) => !!m?.adding?.error, 'never failed again');
    const { command, cwd } = (await connection.invoke('machines:login-command', [host])) as {
      command: string;
      cwd: string;
    };
    expect(command).toContain('ControlMaster=auto');
    execSync(command, { cwd, env: { ...process.env, FAKE_SSH_LOG: sshLog } });
    // Used at once, well inside the two minutes a failed login waits; installing waits for the user's say-so.
    const consent = await until(locked, (m) => !!m?.adding?.consent, 'the login was not used at once');
    expect(consent.adding!.consent!.map((row) => row.where)).toContain('~/.ouijit/ouid/ouid');
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);
    expect(consent.added).toBe(false);

    await connection.invoke('machines:install', [host]);
    const added = await until(locked, (m) => m?.status === 'connected', 'never connected');
    expect(added).toMatchObject({ name: 'lab', added: true });
    expect(added.adding).toBeUndefined();

    // Turned off, it is connected to again to be uninstalled.
    await connection.invoke('machines:set-enabled', [host, false]);
    expect(await connection.invoke('machines:remove', [host])).toMatchObject({ removed: true, uninstalled: true });
    expect(await listed()).not.toContain(host);
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);

    // A host key that has changed, and a glibc older than what would be copied runs on, are refused before anything is.
    await connection.invoke('machines:add', ['rekeyed']);
    expect((await until(machine('rekeyed'), (m) => !!m?.adding?.error, 'rekeyed never failed')).adding).toMatchObject({
      error: { reason: 'Needs login: its host key has changed.', login: true },
    });
    await connection.invoke('machines:cancel-add', ['rekeyed']);
    await connection.invoke('machines:add', ['oldlibc']);
    expect((await until(machine('oldlibc'), (m) => !!m?.adding?.error, 'oldlibc never failed')).adding).toMatchObject({
      error: { reason: 'It has glibc 2.31; Ouijit needs 2.34 or newer', login: false },
    });
    await connection.invoke('machines:cancel-add', ['oldlibc']);
    expect(fs.readdirSync(oldlibcHome)).toEqual(['bin']);
    expect(await listed()).not.toContain('oldlibc');
  }, 90_000);

  test('the CLI does what Settings → Machines does, installing only when told to, and only from a host terminal', async () => {
    const api = (await local.connection.invoke('e2e:api', [])) as { url: string; credentialFile: string };
    const ouijit = (...args: (string | Record<string, string>)[]) =>
      execFileSync(
        process.execPath,
        [
          path.resolve(__dirname, '../../../../dist-cli/ouijit.js'),
          'machine',
          ...args.filter((arg) => typeof arg === 'string'),
        ],
        {
          env: {
            ...process.env,
            OUIJIT_API_URL: api.url,
            OUIJIT_CREDENTIAL_FILE: api.credentialFile,
            ...args.find((a) => typeof a !== 'string'),
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
    const cli = (...args: string[]) => JSON.parse(ouijit(...args)) as MachineInfo & MachineInfo[];
    const host = 'cli@locked:2222';
    const listed = () => cli('list').find((m) => m.host === host);

    expect(cli('hosts')).toContainEqual({ host: 'bare', target: 'builder@bare:2200' });

    expect(cli('add', host, '--name', 'desk')).toMatchObject({
      name: 'desk',
      added: false,
      adding: { error: { login: true } },
    });
    cli('cancel', 'desk');
    expect(listed()).toBeUndefined();

    cli('add', host, '--name', 'desk');
    const { command, cwd } = cli('login', 'desk') as unknown as { command: string; cwd: string };
    execSync(command, { cwd, env: { ...process.env, FAKE_SSH_LOG: sshLog } });
    const waiting = await until(
      async () => listed(),
      (m) => !!m?.adding?.consent,
      'never asked to install',
    );
    expect(waiting.adding!.consent!.map((row) => row.where)).toContain('~/.ouijit/ouid/ouid');
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(false);

    cli('install', 'desk');
    const added = await until(
      async () => listed(),
      (m) => m?.status === 'connected',
      'never connected',
    );
    expect(added).toMatchObject({ name: 'desk', added: true, startAtBoot: false, forwardAgent: false });
    const probed = await until(
      async () => listed(),
      (m) => !!m?.agents,
      'its agents were never checked',
    );
    expect(probed.agents).toEqual(expect.arrayContaining([expect.objectContaining({ agent: 'claude' })]));

    expect(cli('set', 'desk', '--start-at-boot', 'on', '--forward-agent', 'on')).toMatchObject({
      startAtBoot: true,
      forwardAgent: true,
    });
    expect(() => ouijit('set', 'desk', '--start-at-boot', 'maybe')).toThrow(/Must be on or off/);
    await until(
      async () => cli('reconnect', 'desk'),
      (m) => m.status === 'connected',
      'never reconnected',
    );
    await until(
      async () => cli('trust', 'desk'),
      (m) => m.status === 'connected',
      'not trusted again',
    );
    expect(cli('set', 'desk', '--enabled', 'off')).toMatchObject({ enabled: false });
    expect(cli('set', 'desk', '--enabled', 'on')).toMatchObject({ enabled: true });
    expect(() => ouijit('reconnect', 'nowhere')).toThrow(/No machine named nowhere/);

    const sandboxed = (await local.connection.invoke('e2e:credential-for', ['pty-none'])) as string;
    expect(() => ouijit('remove', 'desk', { OUIJIT_CREDENTIAL_FILE: sandboxed })).toThrow(/Forbidden/);

    fs.writeFileSync(sshDown, 'cli@locked\n');
    cli('set', 'desk', '--enabled', 'off');
    expect(() => ouijit('remove', 'desk')).toThrow(
      /Couldn't reach desk, so nothing on it was uninstalled\. To forget it here anyway: ouijit machine remove desk --forget/,
    );
    expect(listed()).toMatchObject({ name: 'desk', added: true });

    expect(cli('remove', 'desk', '--forget')).toMatchObject({ success: true, removed: host, uninstalled: false });
    expect(listed()).toBeUndefined();
    expect(fs.existsSync(path.join(lockedHome, '.ouijit'))).toBe(true);
    fs.rmSync(sshDown);
  }, 120_000);
});
