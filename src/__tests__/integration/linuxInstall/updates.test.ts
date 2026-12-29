import nodeFs, * as fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Outcome, Release } from '../../../updates/installer';
import { installKind, ownerResources } from '../../../updates/installKind';
import { linuxInstaller, lock } from '../../../updates/linux';
import { usersOf } from '../../../utils/processes';
import { shutDown, startOuid } from '../ouid/ouidProcess';
import { Computer, contents } from './computer';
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

  /** The updater of an app running `version`. */
  function open(version = '1.0.0', request: typeof fetch = fetch) {
    const events = { downloading: vi.fn(), downloaded: vi.fn(), installFailed: vi.fn() };
    const relaunch = vi.fn();
    const installer = linuxInstaller(
      { root: computer.app, runningVersion: version, fetch: (url, init) => request(url, init), relaunch },
      events,
    );
    return { installer, events, relaunch };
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
  afterEach(() => computer.remove());

  test('downloads in the background and opens the new version at the restart, or the next start after quitting', async () => {
    const { installer, events, relaunch } = open();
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

    await installer.restart();
    expect(relaunch).toHaveBeenCalledWith(path.join(computer.app, 'current/ouijit'));
    expect(await computer.installed()).toBe('1.1.0');

    const later = open('1.1.0');
    await later.installer.download({ release: publish('1.2.0') });
    later.installer.close();
    expect(later.relaunch).not.toHaveBeenCalled();
    expect(await computer.installed()).toBe('1.2.0');
    expect(fs.readdirSync(computer.app).sort()).toEqual(['.lock', 'current', 'install.json', 'versions']);
  });

  test('leaves the installed version when an update is damaged, does not start, does not fit, or never arrives', async () => {
    const before = contents(computer.app);
    async function fails(release: Release, reason: RegExp | undefined, again: boolean, request?: typeof fetch) {
      const { installer, events } = open('1.0.0', request);
      const outcome = (await installer.download({ release })) as Outcome & { kind: 'error' };
      expect(outcome).toMatchObject({ kind: 'error', again });
      if (reason) expect(outcome.reason).toMatch(reason);
      expect(events.downloaded).not.toHaveBeenCalled();
      installer.close();
      expect(await computer.installed()).toBe('1.0.0');
      expect(contents(computer.app)).toEqual(before);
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
      const { installer } = open('1.0.0', (_url, init) => {
        asked();
        return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
      });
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
    const { installer } = open('1.1.0');
    const cleaned = installer.removeOldVersions();
    expect(await installer.download({ release })).toEqual({ kind: 'downloaded', version: '1.2.0' });
    await cleaned;
    expect(onDisk()).toEqual(['1.1.0', '1.2.0']);

    const next = open('1.2.0');
    const downloaded = next.installer.download({ release: publish('1.3.0') });
    installer.close();
    await next.installer.removeOldVersions();
    expect(await downloaded).toMatchObject({ kind: 'downloaded' });
    expect(onDisk()).toEqual(['1.2.0', '1.3.0']);
  });

  test('killed between the check and the switch, the app offers the version again without a download', async () => {
    const release = publish('1.1.0');
    await open().installer.download({ release });
    expect(await computer.installed()).toBe('1.0.0');
    expect(archivesAsked()).toBe(1);

    const { installer, events } = open();
    await installer.download({ release });
    expect(events.downloaded).toHaveBeenCalledWith('1.1.0');
    expect(archivesAsked()).toBe(1);
    installer.close();
    expect(await computer.installed()).toBe('1.1.0');
  });

  test('with the script installing at the same time, one of them does it and neither goes back a version', async () => {
    const release = publish('1.1.0');
    const { installer } = open();
    const [outcome, script] = await Promise.all([installer.download({ release }), computer.run()]);
    expect(outcome.kind === 'downloaded' || script.code === 0, script.output).toBe(true);
    if (outcome.kind === 'error')
      expect(outcome).toMatchObject({ again: true, reason: expect.stringMatching(/another/) });
    else if (script.code !== 0) expect(script.output).toContain('another install or update');

    await installer.download({ release });
    publish('1.2.0');
    expect((await computer.run()).code).toBe(0);
    installer.close();
    expect(await computer.installed()).toBe('1.2.0');
  });

  test('quitting while the script switches to a later version does not go back to the one that was ready', async () => {
    const { installer } = open();
    await installer.download({ release: publish('1.1.0') });
    publish('1.2.0');
    expect((await computer.run()).code).toBe(0);
    const current = path.join(computer.app, 'current');
    const switchTo = (version: string) => {
      fs.symlinkSync(`versions/${version}`, `${current}.new`);
      fs.renameSync(`${current}.new`, current);
    };
    switchTo('1.0.0');

    // The script's switch, right after the app has read what `current` names.
    const { readlinkSync } = nodeFs;
    let switched = false;
    nodeFs.readlinkSync = ((file: string) => {
      const target = readlinkSync(file);
      if (file === current && !switched) {
        switched = true;
        switchTo('1.2.0');
      }
      return target;
    }) as typeof readlinkSync;
    syncBuiltinESMExports();
    try {
      installer.close();
    } finally {
      nodeFs.readlinkSync = readlinkSync;
      syncBuiltinESMExports();
    }
    expect(switched).toBe(true);
    expect(await computer.installed()).toBe('1.2.0');

    // Nor does it switch beside an install that is still under way.
    switchTo('1.0.0');
    const unlock = await lock(computer.app);
    installer.close();
    expect(await computer.installed()).toBe('1.0.0');
    await unlock!();
    installer.close();
    expect(await computer.installed()).toBe('1.1.0');
  });

  test('switches only once no other window of the old version is open, which would lose its background server', async () => {
    const release = publish('1.1.0');
    computer.open(path.join(computer.app, 'versions/1.0.0/ouijit'));
    const { installer, events, relaunch } = open();
    await installer.download({ release });
    installer.close();
    expect(await computer.installed()).toBe('1.0.0');

    const asked = open();
    await asked.installer.download({ release });
    await asked.installer.restart();
    expect(asked.relaunch).not.toHaveBeenCalled();
    expect(asked.events.installFailed).toHaveBeenCalledWith(expect.any(Error), expect.stringMatching(/more than once/));
    expect(await computer.installed()).toBe('1.0.0');

    computer.quitAll();
    await expect.poll(() => usersOf(path.join(computer.app, 'versions/1.0.0'))).toEqual([]);
    computer.openHelper(path.join(computer.app, 'versions/1.0.0/ouijit'));
    await asked.installer.restart();
    expect(asked.relaunch).toHaveBeenCalledTimes(1);
    expect(await computer.installed()).toBe('1.1.0');
    expect(events.installFailed).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();
  });

  test('deletes the versions before the running one that nothing runs from, and not one that waits for a restart', async () => {
    const versions = path.join(computer.app, 'versions');
    for (const version of ['1.1.0', '1.2.0']) {
      server.publish(version);
      await computer.run();
    }
    computer.open(path.join(versions, '1.0.0/ouijit'));
    const { installer } = open('1.2.0');
    await installer.download({ release: publish('1.3.0') });
    fs.mkdirSync(path.join(versions, '1.4.0'));
    fs.mkdirSync(path.join(computer.app, '.staging-left'));

    await installer.removeOldVersions();
    expect(onDisk()).toEqual(['1.0.0', '1.2.0', '1.3.0']);
    expect(fs.existsSync(path.join(computer.app, '.staging-left'))).toBe(false);

    computer.quitAll();
    await expect
      .poll(async () => {
        await installer.removeOldVersions();
        return onDisk();
      })
      .toEqual(['1.2.0', '1.3.0']);
  });

  test('its background server outlives the version it was started by, and not the install', async () => {
    const executable = path.join(computer.app, 'versions/1.0.0/ouijit');
    const resources = ownerResources(executable, path.join(path.dirname(executable), 'resources'));
    const ouid = await startOuid(path.join(computer.root, 'data'), { OUIJIT_RETIRE_IDLE_MS: '100' }, [
      `--app-resources=${resources}`,
    ]);
    try {
      // What the install script goes by, to leave another copy its server.
      const owner = path.join(computer.root, 'data/ouid/owner');
      await expect.poll(() => fs.existsSync(owner) && fs.readFileSync(owner, 'utf8')).toBe(`${resources}\n`);
      ouid.connection.close();
      const { installer } = open();
      await installer.download({ release: publish('1.1.0') });
      installer.close();
      await open('1.1.0').installer.removeOldVersions();
      expect(onDisk()).toEqual(['1.1.0']);
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(ouid.child.exitCode).toBeNull();

      fs.rmSync(computer.app, { recursive: true });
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
    fs.writeFileSync(path.join(computer.app, 'install.json'), '{"schema": 2}');
    expect(await installKind(executable)).toBe('by-hand');
  });
});
