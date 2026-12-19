import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildOnce, output, shutDown, startOuid, type OuidProcess } from './ouidProcess';
import type { MachineInfo } from '../../../types';

// Real machines over the system ssh, set up and run by
// scripts/smoke-machines-containers.sh, which names them in the ~/.ssh/config
// of the account's own home (ssh reads that one, not the test's HOME):
// zsh-box (alice under /srv/users, zsh, sudo that wants a password), fish-box
// (x86_64 under emulation, fish, no procps), dash (Ubuntu 22.04, sh, reached
// as a typed user@host:2222), focal-box and bionic-box (glibc 2.31 and 2.27),
// hidden-box (port 2222, only through a jump host), systemd-box (Ubuntu 24.04
// booted with systemd, sudo that wants a password) and zsh-rekeyed (zsh-box
// under a host key that has changed). Each starts its shell's chatty dotfiles.
const containers = process.env.MACHINE_CONTAINERS;
const repo = path.resolve(__dirname, '../../../..');
const builds = path.join(repo, 'dist-ouid', 'containers');
const apps: OuidProcess[] = [];

afterAll(async () => {
  for (const app of apps) await shutDown(app);
  fs.rmSync(builds, { recursive: true, force: true });
});

/** The same ouid stamped as another release, as a different build of the app runs it. */
async function app(name: string, version: string, generation?: number): Promise<OuidProcess> {
  await buildOnce();
  const dir = path.join(builds, name);
  fs.mkdirSync(dir, { recursive: true });
  let bundle = fs.readFileSync(path.join(repo, 'dist-ouid', 'ouid.cjs'), 'utf8');
  if (generation) {
    const was = bundle;
    bundle = bundle.replace(/\bGENERATION = \d+;/, `GENERATION = ${generation};`);
    expect(bundle).not.toBe(was);
  }
  fs.writeFileSync(path.join(dir, 'ouid.cjs'), bundle);
  fs.writeFileSync(path.join(dir, 'version'), version);
  const userData = path.join(os.userInfo().homedir, 'apps', name);
  fs.rmSync(userData, { recursive: true, force: true });
  const started = await startOuid(
    userData,
    {},
    [`--cli=${path.join(repo, 'dist-cli', 'ouijit.js')}`, `--resources=${path.join(repo, 'resources')}`],
    path.join(dir, 'ouid.cjs'),
  );
  apps.push(started);
  return started;
}

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string, ms = 120_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > deadline) throw new Error(`${what}: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function machine(ouid: OuidProcess, host: string): () => Promise<MachineInfo | undefined> {
  return async () =>
    ((await ouid.connection.invoke('machines:list', [])) as MachineInfo[]).find((m) => m.host === host);
}

/** A script run there as POSIX sh, fed on stdin past the login shell's quoting, and what it printed after the dotfiles. */
function there(host: string, script: string): string {
  const { dest, port } = /^(?<dest>.+?)(?::(?<port>\d+))?$/.exec(host)!.groups!;
  const mark = '--- printed by the script ---\n';
  const printed = execFileSync('ssh', ['-o', 'BatchMode=yes', ...(port ? ['-p', port] : []), dest, 'sh -s'], {
    input: `printf '%s' '${mark}'\n${script}`,
    encoding: 'utf8',
  });
  return printed.slice(printed.indexOf(mark) + mark.length);
}

/** What Ouijit has running there, read from /proc so a machine without procps answers too. */
function ouijitProcesses(host: string): string {
  return there(
    host,
    `for f in /proc/[0-9]*/cmdline; do tr '\\000' ' ' < "$f" 2>/dev/null; echo; done | grep '[.]ouijit/' || true`,
  )
    .split('\n')
    .filter((line) => line.trim() && !line.includes('/proc/'))
    .join('\n');
}

/** Added as Settings → Machines does, agreeing to install or update what is there. */
async function add(ouid: OuidProcess, host: string): Promise<MachineInfo> {
  const read = machine(ouid, host);
  await ouid.connection.invoke('machines:add', [host]);
  const answered = await until(
    read,
    (m) => !!m?.adding?.consent || !!m?.adding?.error || m?.status === 'connected',
    `${host} never answered`,
  );
  expect(answered?.adding?.error).toBeUndefined();
  if (answered?.status === 'connected' && !answered.update) return answered;
  await ouid.connection.invoke('machines:install', [host]);
  return (await until(
    read,
    (m) => (m?.status === 'connected' && !m.updatingTo && !m.update) || !!m?.adding?.error,
    `${host} never connected`,
  )) as MachineInfo;
}

/** A terminal in the machine's home, in the account's own shell. */
async function shellThere(ouid: OuidProcess, info: MachineInfo, home: string): Promise<void> {
  const project = `${info.home}/proj`;
  there(info.host, `cd && rm -rf proj && mkdir proj && cd proj && git init -q`);
  expect(await ouid.connection.invoke('add-project', [project])).toMatchObject({ success: true });
  const spawned = (await ouid.connection.invoke('pty:spawn', [
    { cwd: project, projectPath: project, cols: 80, rows: 24 },
  ])) as { success: boolean; ptyId: string; error?: string };
  expect(spawned).toMatchObject({ success: true });
  const printed = output(ouid.connection, spawned.ptyId);
  ouid.connection.send('pty:write', [spawned.ptyId, 'echo "on $HOME"\r']);
  await printed.waitFor(`on ${home}`);
  ouid.connection.send('pty:kill', [spawned.ptyId]);
}

async function remove(ouid: OuidProcess, host: string): Promise<void> {
  await ouid.connection.invoke('machines:set-enabled', [host, false]);
  expect(await ouid.connection.invoke('machines:remove', [host])).toMatchObject({ removed: true, uninstalled: true });
  expect(there(host, 'ls -a "$HOME"')).not.toContain('.ouijit');
  expect(ouijitProcesses(host)).toBe('');
}

describe.skipIf(!containers)('machines that are not the one it was built on', () => {
  let a: OuidProcess;

  // As --keep leaves them for another run.
  beforeAll(() => {
    for (const host of ['zsh-box', 'fish-box', `dana@${containers}-dash:2222`, 'hidden-box', 'systemd-box']) {
      there(
        host,
        `for p in /proc/[0-9]*; do grep -q '[.]ouijit/' "$p/cmdline" 2>/dev/null && kill -9 "\${p#/proc/}"; done; rm -rf ~/.ouijit ~/.config/systemd`,
      );
    }
  });

  test('installs, runs a terminal in and removes Ouijit on each, whatever its user, home, shell, system or route', async () => {
    a = await app('a', '1.13.0-beta.1');
    const cases = [
      { host: 'zsh-box', home: '/srv/users/alice', system: /Debian.*12/ },
      { host: 'fish-box', home: '/home/fred', system: /Debian.*12, x86_64|Debian.*12, arm64/ },
      { host: `dana@${containers}-dash:2222`, home: '/home/dana', system: /Ubuntu 22\.04/ },
      { host: 'hidden-box', home: '/home/bob', system: /Debian.*12/ },
    ];
    for (const { host, home, system } of cases) {
      const added = await add(a, host);
      expect(added, host).toMatchObject({ status: 'connected', added: true, version: '1.13.0-beta.1' });
      expect(added.system, host).toMatch(system);
      expect(added.home, host).toBe(`ssh://${host}${home}`);
      await shellThere(a, added, home);
      if (host !== 'zsh-box') await remove(a, host);
    }
    expect(await machine(a, 'fish-box')()).toBeUndefined();
  }, 900_000);

  test("on a machine with systemd, ouid runs as the user's own unit, lingers without sudo, starts at boot when asked, and leaves nothing behind", async () => {
    const added = await add(a, 'systemd-box');
    expect(added).toMatchObject({ status: 'connected', system: expect.stringMatching(/Ubuntu 24\.04/) });
    await until(machine(a, 'systemd-box'), (m) => !!m?.lingerChecked, 'linger was never checked');
    expect((await machine(a, 'systemd-box')())?.linger).toBeUndefined();
    expect(there('systemd-box', 'loginctl show-user sam --property=Linger --value').trim()).toBe('yes');
    expect(there('systemd-box', "systemctl --user list-units --plain --no-legend 'ouijit-ouid-*'")).toMatch(
      /ouijit-ouid-\d+\.service\s+loaded active running/,
    );
    await shellThere(a, added, '/home/sam');

    await a.connection.invoke('machines:set-option', ['systemd-box', 'startAtBoot', true]);
    expect(there('systemd-box', 'systemctl --user is-enabled ouijit-ouid.service').trim()).toBe('enabled');
    await remove(a, 'systemd-box');
    expect(there('systemd-box', 'systemctl --user is-enabled ouijit-ouid.service 2>&1 || true')).toMatch(
      /not-found|No such file|disabled/,
    );
  }, 300_000);

  test('a machine whose glibc is too old for what it would be given is refused before anything is copied', async () => {
    for (const [host, glibc] of [
      ['focal-box', '2.31'],
      ['bionic-box', '2.27'],
    ]) {
      await a.connection.invoke('machines:add', [host]);
      const refused = await until(
        machine(a, host),
        (m) => !!m?.adding?.error || !!m?.adding?.consent,
        `${host} never answered`,
      );
      expect(refused?.adding?.error?.reason).toBe(`It has glibc ${glibc}; Ouijit needs 2.34 or newer`);
      expect(there(host, 'ls -a "$HOME"')).not.toContain('.ouijit');
      await a.connection.invoke('machines:cancel-add', [host]);
    }
  }, 120_000);

  test('a changed host key is refused at once and said so, for a machine being added and one already added', async () => {
    const started = Date.now();
    await a.connection.invoke('machines:add', ['zsh-rekeyed']);
    const refused = await until(machine(a, 'zsh-rekeyed'), (m) => !!m?.adding?.error, 'never refused');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(refused?.adding?.error).toMatchObject({
      login: true,
      reason: expect.stringMatching(/host key has changed/),
    });
    await a.connection.invoke('machines:cancel-add', ['zsh-rekeyed']);
    expect(await machine(a, 'zsh-rekeyed')()).toBeUndefined();

    const knownHosts = path.join(os.userInfo().homedir, '.ssh', 'known_hosts');
    const known = fs.readFileSync(knownHosts, 'utf8');
    const fishKey = known
      .split('\n')
      .find((line) => line.startsWith(`${containers}-fish `))!
      .split(' ')
      .slice(1);
    const swapped = known
      .split('\n')
      .map((line) => (line.startsWith(`${containers}-zsh `) ? [`${containers}-zsh`, ...fishKey].join(' ') : line))
      .join('\n');
    await a.connection.invoke('machines:set-enabled', ['zsh-box', false]);
    fs.writeFileSync(knownHosts, swapped);
    try {
      await a.connection.invoke('machines:set-enabled', ['zsh-box', true]);
      expect(
        await until(machine(a, 'zsh-box'), (m) => m?.status === 'needs_login', 'never said it needs login', 15_000),
      ).toMatchObject({ detail: expect.stringMatching(/host key has changed/) });
    } finally {
      fs.writeFileSync(knownHosts, known);
    }
    await a.connection.invoke('machines:connect', ['zsh-box']);
    await until(machine(a, 'zsh-box'), (m) => m?.status === 'connected', 'never came back');
  }, 120_000);

  test('apps on different builds share one machine: the newer updates it, the older keeps using it and never puts itself back, and once one on a newer protocol updates it, older ones are told to update', async () => {
    const b = await app('b', '1.13.0-beta.2');
    const terminal = (await a.connection.invoke('pty:spawn', [
      {
        cwd: `ssh://zsh-box/srv/users/alice/proj`,
        projectPath: 'ssh://zsh-box/srv/users/alice/proj',
        cols: 80,
        rows: 24,
      },
    ])) as { ptyId: string };

    expect(await add(b, 'zsh-box')).toMatchObject({ status: 'connected', version: '1.13.0-beta.2' });
    expect(there('zsh-box', 'cat ~/.ouijit/ouid/version')).toBe('1.13.0-beta.2');
    const older = await until(
      machine(a, 'zsh-box'),
      (m) => m?.status === 'connected' && m.version === '1.13.0-beta.2',
      'the older app never came back to the updated machine',
    );
    expect(older?.update).toBeUndefined();
    await a.connection.invoke('machines:install', ['zsh-box']);
    expect(there('zsh-box', 'cat ~/.ouijit/ouid/version')).toBe('1.13.0-beta.2');
    const live = async (ouid: OuidProcess) =>
      ((await ouid.connection.invoke('pty:get-active-sessions', [])) as { ptyId: string }[]).map((s) => s.ptyId);
    expect(await live(b)).toContain(terminal.ptyId);
    expect(await live(a)).toContain(terminal.ptyId);
    expect(there('zsh-box', `ps -eo args | grep '[.]ouijit/ouid/ouid.cjs' | grep -vc -- --bridge`).trim()).toBe('1');

    const c = await app('c', '1.14.0', 2);
    expect(await add(c, 'zsh-box')).toMatchObject({ status: 'connected', version: '1.14.0' });
    for (const ouid of [a, b]) {
      const refused = await until(machine(ouid, 'zsh-box'), (m) => m?.status === 'needs_update', 'never refused');
      expect(refused?.detail).toMatch(/newer Ouijit \(1\.14\.0\)/);
    }
    await a.connection.invoke('machines:install', ['zsh-box']);
    expect(there('zsh-box', 'cat ~/.ouijit/ouid/version')).toBe('1.14.0');
    const d = await app('d', '1.13.0-beta.1');
    await d.connection.invoke('machines:add', ['zsh-box']);
    const tooNew = await until(machine(d, 'zsh-box'), (m) => !!m?.adding?.error, 'the older app never refused');
    expect(tooNew?.adding?.error?.reason).toMatch(/newer Ouijit \(1\.14\.0\)/);
    await remove(c, 'zsh-box');
  }, 600_000);
});
