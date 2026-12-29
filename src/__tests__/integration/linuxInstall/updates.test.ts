import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Outcome, Release } from '../../../updates/installer';
import { installKind, ownerResources } from '../../../updates/installKind';
import { linuxInstaller } from '../../../updates/linux';
import { LockFile, makeStaging, remember } from '../../../updates/record';
import { InstallWindow } from '../../../updates/window';
import { shutDown, startOuid } from '../ouid/ouidProcess';
import { Computer, contents, INSTALL } from './computer';
import { packagedApp, serveReleases, type ReleaseServer } from './releases';

describe.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('updates to an install the script made', () => {
  let releases: string;
  let server: ReleaseServer;
  let computer: Computer;

  /** A release as the updater finds it through GitHub's API. */
  function publish(version: string, options?: { broken?: boolean }): Release & { archive: string } {
    const { archive, manifest } = server.publish(version, options);
    const asset = (file: string) => {
      const name = path.basename(file);
      return { name, url: `${server.url}/releases/download/v${version}/${name}` };
    };
    return { version, url: `${server.url}/v${version}`, assets: [asset(archive), asset(manifest)], archive };
  }

  const windows: InstallWindow[] = [];

  /** A window opened from the menu: of the version `current` names, unless that one hands over to another. */
  function openWindow(): InstallWindow {
    for (;;) {
      const folder = path.basename(fs.realpathSync(path.join(computer.app, 'current')));
      const window = new InstallWindow(computer.app, folder);
      const instead = window.instead();
      if (!instead) {
        windows.push(window);
        return window;
      }
      window.close();
      const next = new InstallWindow(computer.app, path.basename(path.dirname(instead)));
      if (next.instead()) throw new Error(`${instead} hands over again`);
      windows.push(next);
      return next;
    }
  }

  /** As `updater.ts` does at Restart, which ends the process when it relaunches. */
  async function restart({ installer, window, relaunch }: ReturnType<typeof open>): Promise<string | null> {
    const reason = installer.prepareRestart();
    if (reason) return reason;
    await installer.restart();
    if (relaunch.mock.calls.length) window.close();
    return null;
  }

  /** The updater of a window, a new one unless given. */
  function open({ window = openWindow(), request = fetch }: { window?: InstallWindow; request?: typeof fetch } = {}) {
    const events = { downloading: vi.fn(), downloaded: vi.fn(), installFailed: vi.fn() };
    const relaunch = vi.fn();
    const installer = linuxInstaller(
      { root: computer.app, window, fetch: (url, init) => request(url, init), relaunch },
      events,
    );
    return { installer, events, relaunch, window };
  }

  const archivesAsked = () => server.requests.filter((url) => url.endsWith('.tar.xz')).length;
  const onDisk = () => fs.readdirSync(path.join(computer.app, 'versions')).sort();

  beforeAll(async () => {
    releases = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-releases-'));
    server = await serveReleases(releases);
  });
  afterAll(async () => {
    await server.close();
    fs.rmSync(releases, { recursive: true, force: true });
  });
  beforeEach(async () => {
    server.publish('1.0.0');
    computer = new Computer(server.url);
    expect((await computer.run()).code).toBe(0);
    server.requests.length = 0;
  });
  afterEach(() => {
    for (const window of windows.splice(0)) window.close();
    computer.remove();
  });

  test('downloads in the background and opens the new version at the restart, or the next start after quitting', async () => {
    const app = open();
    const { installer, events, relaunch } = app;
    const release = publish('1.1.0');
    expect(installer.takes(release)).toBe(true);
    expect(installer.takes({ ...release, assets: release.assets.slice(0, 1) })).toBe(false);

    const [first, second] = await Promise.all([installer.download({ release }), installer.download({ release })]);
    expect([first, second]).toEqual(Array(2).fill({ kind: 'downloaded', version: '1.1.0' }));
    expect(events.downloaded).toHaveBeenCalledTimes(1);
    expect(archivesAsked()).toBe(1);
    const built = contents(path.join(releases, 'packaged/1.1.0/ouijit-linux-x64'));
    expect(contents(path.join(computer.app, 'versions/1.1.0'))).toMatchObject(built);
    // Another window opened now has to be the version this one is.
    expect(await computer.installed()).toBe('1.0.0');

    expect(await restart(app)).toBeNull();
    expect(relaunch).toHaveBeenCalledWith(path.join(computer.app, 'current/ouijit'));
    expect(await computer.installed()).toBe('1.1.0');

    const later = open();
    expect(later.window.folder).toBe('1.1.0');
    await later.installer.download({ release: publish('1.2.0') });
    later.installer.close();
    later.window.close();
    expect(later.relaunch).not.toHaveBeenCalled();
    expect(openWindow().folder).toBe('1.2.0');
    expect(await computer.installed()).toBe('1.2.0');
    expect(fs.readdirSync(computer.app).sort()).toEqual(['.lock', '.open', '.starting', ...INSTALL.slice(2)]);
  });

  test('leaves the installed version when an update is damaged, does not start, does not fit, or never arrives', async () => {
    const window = openWindow();
    // The lock has the fingerprint of the record as it was last written, by the script or the app.
    const asItIs = () => ({ ...contents(computer.app), '.lock': null, 'install.json': computer.recorded() });
    const before = asItIs();
    async function fails(release: Release, reason: RegExp | undefined, again: boolean, request?: typeof fetch) {
      const { installer, events } = open({ window, request });
      const outcome = (await installer.download({ release })) as Outcome & { kind: 'error' };
      expect(outcome).toMatchObject({ kind: 'error', again });
      if (reason) expect(outcome.reason).toMatch(reason);
      expect(events.downloaded).not.toHaveBeenCalled();
      installer.close();
      expect(await computer.installed()).toBe('1.0.0');
      expect(asItIs()).toEqual(before);
    }

    const damaged = publish('1.1.0');
    const bytes = fs.readFileSync(damaged.archive);
    bytes[bytes.length >> 1] ^= 1;
    fs.writeFileSync(damaged.archive, bytes);
    await fails(damaged, /damaged/, false);
    fs.appendFileSync(damaged.archive, 'more');
    await fails(damaged, /damaged/, false);
    await fails(publish('1.2.0', { broken: true }), /1\.2\.0 does not start/, false);
    const mislabelled = { ...publish('1.3.0'), version: '1.4.0' };
    await fails(mislabelled, /manifest/, false);
    await fails(publish('1.5.0'), undefined, true, () => Promise.reject(new Error('offline')));

    const manifest = 'version=1.6.0\narchive=ouijit-linux-x64.tar.xz\nsize=900000000000\nsha256=' + 'a'.repeat(64);
    const asked = archivesAsked();
    await fails(publish('1.6.0'), /needs \d+ MB free/, true, () => Promise.resolve(new Response(manifest)));
    expect(archivesAsked()).toBe(asked);
  });

  test('gives up on a manifest that never comes, and lets the next install at the lock', async () => {
    const release = publish('1.1.0');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const asked = vi.fn();
      const request: typeof fetch = (_url, init) => {
        asked();
        return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
      };
      const { installer } = open({ request });
      const outcome = installer.download({ release });
      await vi.waitUntil(() => asked.mock.calls.length);
      vi.advanceTimersByTime(60_000);
      expect(await outcome).toMatchObject({ kind: 'error', again: true });
    } finally {
      vi.useRealTimers();
    }
    expect((await computer.run()).output).toContain('Updated Ouijit from 1.0.0 to 1.1.0');
  });

  test('an update found at launch and the old versions deleted then do not get in each other’s way', async () => {
    server.publish('1.1.0');
    await computer.run();
    const release = publish('1.2.0');
    const { installer, window } = open();
    const cleaned = installer.removeOldVersions();
    expect(await installer.download({ release })).toEqual({ kind: 'downloaded', version: '1.2.0' });
    await cleaned;
    expect(onDisk()).toEqual(['1.1.0', '1.2.0']);

    installer.close();
    window.close();
    const next = open();
    const downloaded = next.installer.download({ release: publish('1.3.0') });
    await next.installer.removeOldVersions();
    expect(await downloaded).toMatchObject({ kind: 'downloaded' });
    expect(onDisk()).toEqual(['1.2.0', '1.3.0']);
  });

  test('an update that is ready opens once every window of the old version has quit, however they do and offline', async () => {
    const [first, second] = [open(), open()];
    await first.installer.download({ release: publish('1.1.0') });
    // Neither knows about the other, nor the second about the update.
    for (const { installer } of [first, second]) installer.close();
    expect(openWindow().folder).toBe('1.0.0');
    for (const window of windows.splice(0)) window.close();

    const next = open({ request: () => Promise.reject(new Error('offline')) });
    expect(next.window.folder).toBe('1.1.0');
    expect(await computer.installed()).toBe('1.1.0');
    expect(archivesAsked()).toBe(1);
  });

  test('with the script installing at the same time, one of them does it and neither goes back a version', async () => {
    const release = publish('1.1.0');
    const { installer, window } = open();
    const [outcome, script] = await Promise.all([installer.download({ release }), computer.run()]);
    expect(outcome.kind === 'downloaded' || script.code === 0, script.output).toBe(true);
    if (outcome.kind === 'error')
      expect(outcome).toMatchObject({ again: true, reason: expect.stringMatching(/another/) });
    else if (script.code !== 0) expect(script.output).toContain('another install or update');

    await installer.download({ release });
    publish('1.2.0');
    expect((await computer.run()).code).toBe(0);
    installer.close();
    window.close();
    expect(openWindow().folder).toBe('1.2.0');
    expect(await computer.installed()).toBe('1.2.0');
  });

  test('every window open at once is the same version, whatever the script or a restart has switched to', async () => {
    const [first, second] = [open(), open()];
    await first.installer.download({ release: publish('1.1.0') });
    // The script finds it downloaded, and switches with both windows open.
    expect((await computer.run()).code).toBe(0);
    expect(await computer.installed()).toBe('1.1.0');
    expect(archivesAsked()).toBe(1);
    const third = openWindow();
    expect(third.folder).toBe('1.0.0');

    expect(await restart(first)).toMatch(/more than once/);
    expect(first.relaunch).not.toHaveBeenCalled();
    expect(first.events.installFailed).not.toHaveBeenCalled();
    // It is still open itself, and new ones still can be.
    third.close();
    expect(await restart(second)).toMatch(/more than once/);
    expect(openWindow().folder).toBe('1.0.0');
    windows.pop()!.close();

    first.window.close();
    expect(second.installer.prepareRestart()).toBeNull();
    // From here until it has gone no other can open.
    const starting = path.join(computer.app, '.starting');
    expect(spawnSync('flock', ['-n', starting, 'true']).status).toBe(1);
    await second.installer.restart();
    expect(second.relaunch).toHaveBeenCalledTimes(1);
    expect(spawnSync('flock', ['-n', starting, 'true']).status).toBe(1);
    second.window.close();
    expect(openWindow().folder).toBe('1.1.0');
  });

  test('a window whose lock is kept from it tries again, and does not start if it never gets it', async () => {
    const starting = path.join(computer.app, '.starting');
    const window = new InstallWindow(computer.app, '1.0.0');
    windows.push(window);
    spawn('flock', ['-o', starting, 'sleep', '1.5'], { stdio: 'ignore' });
    await vi.waitUntil(() => spawnSync('flock', ['-n', starting, 'true']).status === 1);
    expect(window.instead(1)).toBeNull();
    window.close();

    const holder = new LockFile(starting);
    expect(holder.take('alone')).toBe(true);
    expect(() => window.instead(0.2)).toThrow(/lock/);
    // It is not counted as open.
    expect(spawnSync('flock', ['-n', path.join(computer.app, '.open'), 'true']).status).toBe(0);
    holder.release();

    // Deleted while it waited, so that the next to come would lock another.
    spawn('flock', ['-o', starting, 'sh', '-c', 'sleep 1; rm "$0"', starting], { stdio: 'ignore' });
    await vi.waitUntil(() => spawnSync('flock', ['-n', starting, 'true']).status === 1);
    expect(holder.take('alone', 5)).toBe(false);

    // Uninstalled while it waited.
    fs.rmSync(path.join(computer.app, 'install.json'));
    expect(() => window.instead(1)).toThrow(/no longer installed/);
    fs.rmSync(computer.app, { recursive: true });
    expect(() => window.instead(1)).toThrow(/lock/);
  });

  test('neither opens nor switches to a version whose executable is gone', async () => {
    const { installer, window } = open();
    await installer.download({ release: publish('1.1.0') });
    installer.close();
    window.close();
    fs.rmSync(path.join(computer.app, 'versions/1.1.0/ouijit'));
    expect(openWindow().folder).toBe('1.0.0');
    expect(await computer.installed()).toBe('1.0.0');
    fs.writeFileSync(path.join(computer.app, '.open'), '1.1.0');
    expect(openWindow().folder).toBe('1.0.0');
  });

  test('deletes nothing by a record that is damaged, or through a link that has replaced a folder', async () => {
    const { installer } = open();
    const file = path.join(computer.app, 'install.json');
    const versions = path.join(computer.app, 'versions');
    const notes = path.join(computer.home, 'notes');
    fs.writeFileSync(notes, 'notes');
    const record = computer.recorded();
    const whole = fs.readFileSync(file, 'utf8');
    const fails = async (version: string) =>
      expect(await installer.download({ release: publish(version) })).toMatchObject({ kind: 'error' });

    for (const lists of [
      { staging: [`${'a'.repeat(32)}  versions`] },
      { temporary: [notes] },
      { versions: undefined },
    ]) {
      fs.writeFileSync(file, JSON.stringify({ ...record, ...lists }));
      const before = contents(computer.home);
      await installer.removeOldVersions();
      await fails('1.1.0');
      expect(contents(computer.home), JSON.stringify(lists)).toEqual(before);
    }

    fs.writeFileSync(file, whole);
    fs.symlinkSync(notes, `${file}.new`);
    await fails('1.1.0');
    expect(fs.readFileSync(notes, 'utf8')).toBe('notes');
    fs.rmSync(`${file}.new`);

    for (const theirs of ['{', whole.replace('1.0.0', '0.9.0')]) {
      fs.writeFileSync(`${file}.new`, theirs);
      await fails('1.1.0');
      expect(fs.readFileSync(`${file}.new`, 'utf8')).toBe(theirs);
      expect(fs.readFileSync(file, 'utf8')).toBe(whole);
    }
    // Its own, from an update that was cut off.
    const lock = path.join(computer.app, '.lock');
    fs.writeFileSync(
      lock,
      createHash('sha256')
        .update(fs.readFileSync(`${file}.new`))
        .digest('hex'),
    );
    remember(computer.app, 'versions', '1.0.0');
    expect(fs.existsSync(`${file}.new`)).toBe(false);

    // Unfinished, by the record, and so to be deleted.
    remember(computer.app, 'versions', '0.9.0');
    const elsewhere = path.join(computer.home, 'elsewhere');
    fs.renameSync(versions, elsewhere);
    fs.mkdirSync(path.join(elsewhere, '0.9.0'));
    fs.symlinkSync(elsewhere, versions);
    await installer.removeOldVersions();
    await fails('1.1.0');
    expect(fs.readdirSync(elsewhere).sort()).toEqual(['0.9.0', '1.0.0']);
  });

  test('deletes the versions before the running one that nothing runs from, and not one that waits for a restart', async () => {
    const versions = path.join(computer.app, 'versions');
    for (const version of ['1.1.0', '1.2.0']) {
      server.publish(version);
      await computer.run();
    }
    computer.open(path.join(versions, '1.0.0/ouijit'));
    const { installer } = open();
    await installer.download({ release: publish('1.3.0') });
    remember(computer.app, 'versions', '1.4.0');
    const staging = makeStaging(computer.app);
    fs.mkdirSync(path.join(staging, 'app'));
    // One the user has used the name of since.
    const reused = makeStaging(computer.app);
    fs.rmSync(path.join(reused, '.marker'));
    fs.writeFileSync(path.join(reused, 'photos'), 'theirs');
    // Not on the record, so not the app's.
    const theirs = ['versions/0.1.0', '.staging-theirs'];
    for (const dir of ['versions/1.4.0', ...theirs]) fs.mkdirSync(path.join(computer.app, dir));
    // The version in use, damaged.
    fs.rmSync(path.join(versions, '1.2.0/.checked'));

    await installer.removeOldVersions();
    expect(onDisk()).toEqual(['0.1.0', '1.0.0', '1.2.0', '1.3.0']);
    expect(fs.existsSync(staging)).toBe(false);
    expect(fs.readFileSync(path.join(reused, 'photos'), 'utf8')).toBe('theirs');
    expect(computer.recorded().staging).toEqual([]);
    for (const dir of theirs) expect(fs.existsSync(path.join(computer.app, dir))).toBe(true);

    computer.quitAll();
    await expect
      .poll(async () => {
        await installer.removeOldVersions();
        return onDisk();
      })
      .toEqual(['0.1.0', '1.2.0', '1.3.0']);
    expect(computer.recorded().versions).toEqual(['1.2.0', '1.3.0']);
  });

  test('its background server outlives the version it was started by, and any one copy of the app, but not the last', async () => {
    const executable = path.join(computer.app, 'versions/1.0.0/ouijit');
    const resources = ownerResources(executable, path.join(path.dirname(executable), 'resources'));
    const other = path.join(packagedApp(path.join(computer.home, 'apps'), '1.0.0'), 'resources');
    const ouid = await startOuid(path.join(computer.root, 'data'), { OUIJIT_RETIRE_IDLE_MS: '100' }, [
      `--app-resources=${resources}`,
    ]);
    try {
      // What the install script goes by, to leave another copy its server.
      const owners = path.join(computer.root, 'data/ouid/owner');
      await expect.poll(() => fs.existsSync(owners) && fs.readFileSync(owners, 'utf8')).toBe(`${resources}\n`);
      await ouid.connection.invoke('ouid:owner', [other]);
      expect(fs.readFileSync(owners, 'utf8')).toBe(`${resources}\n${other}\n`);
      await ouid.connection.invoke('ouid:owner', [resources]);
      ouid.connection.close();

      const { installer, window } = open();
      await installer.download({ release: publish('1.1.0') });
      window.close();
      await open().installer.removeOldVersions();
      expect(onDisk()).toEqual(['1.1.0']);
      const stays = async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(ouid.child.exitCode).toBeNull();
      };
      await stays();
      fs.rmSync(computer.app, { recursive: true });
      await stays();
      fs.rmSync(other, { recursive: true });
      expect(await ouid.exited).toBe(0);
    } finally {
      if (ouid.child.exitCode === null) await shutDown(ouid);
    }
  });

  test('knows an install of the script’s from one made by hand', async () => {
    const executable = path.join(computer.app, 'versions/1.0.0/ouijit');
    expect(await installKind(executable)).toBe('managed');
    const byHand = path.join(packagedApp(path.join(computer.home, 'apps'), '1.0.0'), 'ouijit');
    expect(await installKind(byHand)).toBe('by-hand');
    const beside = path.join(computer.app, 'versions/9.0.0');
    fs.renameSync(path.dirname(byHand), beside);
    fs.writeFileSync(path.join(beside, '.checked'), '');
    expect(await installKind(path.join(beside, 'ouijit'))).toBe('by-hand');
    expect(ownerResources(path.join(beside, 'ouijit'), path.join(beside, 'resources'))).toBe(
      path.join(beside, 'resources'),
    );
    expect(openWindow().folder).toBe('1.0.0');
    fs.writeFileSync(path.join(computer.app, 'install.json'), '{"schema": 2}');
    expect(await installKind(executable)).toBe('by-hand');
  });
});
