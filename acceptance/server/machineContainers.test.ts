import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { ouidBin, repoRoot, startOuid, tmpDir, type Ouid } from '../harness/ouid';
import { machine as machineOf, until as untilOk, type MachineInfo } from './machine';
import { output, spawnTerminal } from './terminal';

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
/** A build of the server under test on a newer protocol, which older ones must refuse to share a machine with. */
const nextProtocol = process.env.OUID_BIN_NEXT_PROTOCOL;

const until = <T>(read: () => Promise<T>, ok: (value: T) => boolean, what: string, ms = 120_000) =>
  untilOk(read, ok, what, ms);

/** The server under test stamped as another release, as a different build of the app runs it. */
async function app(name: string, version: string, bin = ouidBin): Promise<Ouid> {
  const dir = path.join(tmpDir('ouid-build-'), name);
  const server = path.join(dir, 'server');
  fs.cpSync(path.dirname(bin), server, { recursive: true });
  fs.writeFileSync(path.join(server, 'version'), version);
  fs.symlinkSync(path.join(repoRoot, 'resources'), path.join(dir, 'resources'));
  return startOuid(undefined, { bin: path.join(server, path.basename(bin)) });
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
async function add(ouid: Ouid, host: string): Promise<MachineInfo> {
  const read = machineOf(() => ouid, host);
  await ouid.call('machines:add', host);
  const answered = await until(
    read,
    (m) => !!m?.adding?.consent || !!m?.adding?.error || m?.status === 'connected',
    `${host} never answered`,
  );
  expect(answered?.adding?.error).toBeUndefined();
  if (answered?.status === 'connected' && !answered.update) return answered;
  await ouid.call('machines:install', host);
  return (await until(
    read,
    (m) => (m?.status === 'connected' && !m.updatingTo && !m.update) || !!m?.adding?.error,
    `${host} never connected`,
  )) as MachineInfo;
}

async function shellThere(ouid: Ouid, info: MachineInfo, home: string): Promise<void> {
  const project = `${info.home}/proj`;
  there(info.host, `cd && rm -rf proj && mkdir proj && cd proj && git init -q`);
  expect(await ouid.call('add-project', project)).toMatchObject({ success: true });
  const spawned = await spawnTerminal(ouid, project);
  expect(spawned).toMatchObject({ success: true });
  const printed = output(ouid, spawned.ptyId);
  ouid.send('pty:write', spawned.ptyId, 'echo "on $HOME"\r');
  await printed.waitFor(`on ${home}`, 60_000);
  ouid.send('pty:kill', spawned.ptyId);
}

async function remove(ouid: Ouid, host: string): Promise<void> {
  await ouid.call('machines:set-enabled', host, false);
  expect(await ouid.call('machines:remove', host)).toMatchObject({ removed: true, uninstalled: true });
  expect(there(host, 'ls -a "$HOME"')).not.toContain('.ouijit');
  expect(ouijitProcesses(host)).toBe('');
}

const installedVersion = (host: string) => there(host, 'cat ~/.ouijit/ouid/version');

describe.skipIf(!containers)('machines that are not the one it was built on', () => {
  let a: Ouid;
  let b: Ouid;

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
    expect(await machineOf(() => a, 'fish-box')()).toBeUndefined();
  }, 900_000);

  test("on a machine with systemd, the server runs as the user's own unit, lingers without sudo, starts at boot when asked, and leaves nothing behind", async () => {
    const systemd = machineOf(() => a, 'systemd-box');
    const added = await add(a, 'systemd-box');
    expect(added).toMatchObject({ status: 'connected', system: expect.stringMatching(/Ubuntu 24\.04/) });
    await until(systemd, (m) => !!m?.lingerChecked, 'linger was never checked');
    expect((await systemd())?.linger).toBeUndefined();
    expect(there('systemd-box', 'loginctl show-user sam --property=Linger --value').trim()).toBe('yes');
    expect(there('systemd-box', "systemctl --user list-units --plain --no-legend 'ouijit-ouid-*'")).toMatch(
      /ouijit-ouid-\d+\.service\s+loaded active running/,
    );
    await shellThere(a, added, '/home/sam');

    await a.call('machines:set-option', 'systemd-box', 'startAtBoot', true);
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
      await a.call('machines:add', host);
      const refused = await until(
        machineOf(() => a, host),
        (m) => !!m?.adding?.error || !!m?.adding?.consent,
        `${host} never answered`,
      );
      expect(refused?.adding?.error?.reason).toBe(`It has glibc ${glibc}; Ouijit needs 2.34 or newer`);
      expect(there(host, 'ls -a "$HOME"')).not.toContain('.ouijit');
      await a.call('machines:cancel-add', host);
    }
  }, 120_000);

  test('a changed host key is refused at once and said so, for a machine being added and one already added', async () => {
    const started = Date.now();
    await a.call('machines:add', 'zsh-rekeyed');
    const refused = await until(
      machineOf(() => a, 'zsh-rekeyed'),
      (m) => !!m?.adding?.error,
      'never refused',
    );
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(refused?.adding?.error).toMatchObject({
      login: true,
      reason: expect.stringMatching(/host key has changed/),
    });
    await a.call('machines:cancel-add', 'zsh-rekeyed');
    expect(await machineOf(() => a, 'zsh-rekeyed')()).toBeUndefined();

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
    const zsh = machineOf(() => a, 'zsh-box');
    await a.call('machines:set-enabled', 'zsh-box', false);
    fs.writeFileSync(knownHosts, swapped);
    try {
      await a.call('machines:set-enabled', 'zsh-box', true);
      expect(await until(zsh, (m) => m?.status === 'needs_login', 'never said it needs login', 15_000)).toMatchObject({
        detail: expect.stringMatching(/host key has changed/),
      });
    } finally {
      fs.writeFileSync(knownHosts, known);
    }
    await a.call('machines:connect', 'zsh-box');
    await until(zsh, (m) => m?.status === 'connected', 'never came back');
  }, 120_000);

  test('apps on different builds share one machine: the newer updates it, and the older keeps using it and never puts itself back', async () => {
    b = await app('b', '1.13.0-beta.2');
    const terminal = await spawnTerminal(a, 'ssh://zsh-box/srv/users/alice/proj');

    expect(await add(b, 'zsh-box')).toMatchObject({ status: 'connected', version: '1.13.0-beta.2' });
    expect(installedVersion('zsh-box')).toBe('1.13.0-beta.2');
    const older = await until(
      machineOf(() => a, 'zsh-box'),
      (m) => m?.status === 'connected' && m.version === '1.13.0-beta.2',
      'the older app never came back to the updated machine',
    );
    expect(older?.update).toBeUndefined();
    await a.call('machines:install', 'zsh-box');
    expect(installedVersion('zsh-box')).toBe('1.13.0-beta.2');
    const live = async (ouid: Ouid) =>
      (await ouid.call<Array<{ ptyId: string }>>('pty:get-active-sessions')).map((s) => s.ptyId);
    expect(await live(b)).toContain(terminal.ptyId);
    expect(await live(a)).toContain(terminal.ptyId);
    expect(there('zsh-box', `ps -eo args | grep '[.]ouijit/ouid/ouid' | grep -vc -- --bridge`).trim()).toBe('1');
  }, 600_000);

  test.skipIf(!nextProtocol)(
    'once an app on a newer protocol updates a shared machine, older ones are told to update, and one older still refuses it',
    async () => {
      const c = await app('c', '1.14.0', nextProtocol);
      expect(await add(c, 'zsh-box')).toMatchObject({ status: 'connected', version: '1.14.0' });
      for (const ouid of [a, b]) {
        const refused = await until(
          machineOf(() => ouid, 'zsh-box'),
          (m) => m?.status === 'needs_update',
          'never refused',
        );
        expect(refused?.detail).toMatch(/newer Ouijit \(1\.14\.0\)/);
      }
      await a.call('machines:install', 'zsh-box');
      expect(installedVersion('zsh-box')).toBe('1.14.0');
      const d = await app('d', '1.13.0-beta.1');
      await d.call('machines:add', 'zsh-box');
      const tooNew = await until(
        machineOf(() => d, 'zsh-box'),
        (m) => !!m?.adding?.error,
        'the older app never refused',
      );
      expect(tooNew?.adding?.error?.reason).toMatch(/newer Ouijit \(1\.14\.0\)/);
      await remove(c, 'zsh-box');
    },
    600_000,
  );
});
