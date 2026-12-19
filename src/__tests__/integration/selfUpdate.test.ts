import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFile, execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  applyUpdate,
  findInstall,
  installedVersion,
  linuxAsset,
  type ManagedInstall,
  type ReleaseSource,
} from '../../selfUpdate';
import { cancelRelaunch, checkForLinuxUpdate, _resetForTesting } from '../../updater';

// Electron is the boundary: its fetch goes to the local release server in
// GitHub's place, the restart dialog answers Restart, and quitting goes through
// will-quit unless `holdQuit` stands in for an unanswered quit prompt.
const electron = vi.hoisted(() => ({
  appPath: '',
  version: '',
  rewrite: (url: string) => url,
  relaunch: vi.fn(),
  willQuit: new Set<() => void>(),
  holdQuit: false,
  quit: vi.fn(() => {
    if (!electron.holdQuit) for (const listener of electron.willQuit) listener();
  }),
  showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })),
}));

vi.mock('electron', () => ({
  app: {
    getAppPath: () => electron.appPath,
    getVersion: () => electron.version,
    getPath: () => os.tmpdir(),
    isReady: () => false,
    relaunch: electron.relaunch,
    quit: electron.quit,
    once: (_event: string, listener: () => void) => electron.willQuit.add(listener),
    removeListener: (_event: string, listener: () => void) => electron.willQuit.delete(listener),
  },
  autoUpdater: { on: vi.fn(), setFeedURL: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn() },
  dialog: { showMessageBox: electron.showMessageBox },
  net: { fetch: (url: string, init?: RequestInit) => fetch(electron.rewrite(url), init) },
  ipcMain: { handle: vi.fn() },
  BrowserWindow: vi.fn(),
}));

const ARCH = process.arch;
const CLI_IN_APP = path.join('resources', 'app', 'cli', 'ouijit.js');

let tmp: string;
let root: string;
let server: http.Server;
let source: ReleaseSource;
let release: { latest: string; files: Map<string, Buffer> };
let sleeper: ChildProcess | null = null;

function installVersion(version: string): string {
  const dir = path.join(root, 'versions', version);
  fs.mkdirSync(path.dirname(path.join(dir, CLI_IN_APP)), { recursive: true });
  fs.writeFileSync(path.join(dir, CLI_IN_APP), `// cli ${version}\n`);
  fs.writeFileSync(path.join(dir, 'ouijit'), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
}

function pointCurrentAt(version: string): void {
  fs.symlinkSync(path.join('versions', version), path.join(root, 'current'));
}

/** A release the way the release workflow publishes one: a tarball and SHA256SUMS. */
function publish(version: string, { tamper = false } = {}): void {
  const stage = fs.mkdtempSync(path.join(tmp, 'release-'));
  const app = path.join(stage, `ouijit-linux-${ARCH}`);
  fs.mkdirSync(path.dirname(path.join(app, CLI_IN_APP)), { recursive: true });
  fs.writeFileSync(path.join(app, CLI_IN_APP), `// cli ${version}\n`);
  fs.writeFileSync(path.join(app, 'ouijit'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(app, 'resources', 'app', 'icon.png'), '');
  const tarball = path.join(stage, linuxAsset(ARCH));
  execFileSync('tar', ['-czf', tarball, '-C', stage, `ouijit-linux-${ARCH}`]);

  const bytes = fs.readFileSync(tarball);
  const sum = createHash('sha256')
    .update(tamper ? Buffer.from('something else') : bytes)
    .digest('hex');
  release.latest = version;
  release.files.set(`v${version}/${linuxAsset(ARCH)}`, bytes);
  release.files.set(
    `v${version}/SHA256SUMS`,
    Buffer.from(`${'0'.repeat(64)}  ouijit-darwin-arm64.dmg\n${sum}  ${linuxAsset(ARCH)}\n`),
  );
}

function managed(version: string): ManagedInstall {
  const install = findInstall(path.join(root, 'versions', version, 'resources', 'app'));
  if (!install) throw new Error(`${version} is not a managed install`);
  return install;
}

function leftoverStaging(): string[] {
  return fs.readdirSync(root).filter((entry) => entry.startsWith('.update-'));
}

beforeEach(async () => {
  vi.clearAllMocks();
  electron.willQuit.clear();
  electron.holdQuit = false;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-selfupdate-')));
  root = path.join(tmp, 'share', 'ouijit');
  release = { latest: '0.0.0', files: new Map() };
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (url === '/api/releases/latest') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ tag_name: `v${release.latest}`, html_url: `https://example.test/v${release.latest}` }));
      return;
    }
    if (url === '/latest') {
      res.writeHead(302, { Location: `/tag/v${release.latest}` }).end();
      return;
    }
    if (url.startsWith('/tag/')) {
      res.end();
      return;
    }
    const file = release.files.get(url.replace(/^\/download\//, ''));
    if (!file) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.end(file);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  source = { api: `${base}/api`, downloads: `${base}/download` };
  electron.rewrite = (url) =>
    url
      .replace('https://api.github.com/repos/ouijit/ouijit', source.api)
      .replace('https://github.com/ouijit/ouijit/releases/download', source.downloads);
});

afterEach(async () => {
  sleeper?.kill();
  sleeper = null;
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('updating a managed Linux install', () => {
  it.runIf(process.platform === 'linux')(
    'installs the latest release beside the old one, swaps current, and prunes all but what is still needed',
    async () => {
      for (const version of ['0.8.0', '0.9.0', '1.0.0', '1.1.0']) installVersion(version);
      pointCurrentAt('1.1.0');
      fs.mkdirSync(path.join(root, 'versions', '.install-abc123'));
      // An app still open on 0.8.0: its executable lives in that version's directory.
      const openApp = path.join(root, 'versions', '0.8.0', 'ouijit');
      fs.copyFileSync(process.execPath, openApp);
      sleeper = spawn(openApp, ['-e', 'setTimeout(() => {}, 30_000)']);
      await new Promise((resolve) => setTimeout(resolve, 100));

      publish('1.2.0');
      const install = managed('1.1.0');
      expect(install).toEqual({ root, running: '1.1.0' });

      await applyUpdate(install, '1.2.0', source, ARCH);

      expect(fs.readlinkSync(path.join(root, 'current'))).toBe(path.join('versions', '1.2.0'));
      expect(
        execFileSync(path.join(root, 'current', 'ouijit'))
          .toString()
          .trim(),
      ).toBe('1.2.0');
      expect(fs.readdirSync(path.join(root, 'versions')).sort()).toEqual([
        '.install-abc123',
        '0.8.0',
        '1.1.0',
        '1.2.0',
      ]);
      expect(leftoverStaging()).toEqual([]);
    },
  );

  it.runIf(process.platform === 'linux' && ARCH === 'x64')(
    'running the install script again keeps and clears what an update would',
    async () => {
      for (const version of ['0.8.0', '0.9.0', '1.0.0', '1.1.0']) installVersion(version);
      pointCurrentAt('1.1.0');
      const openApp = path.join(root, 'versions', '0.8.0', 'ouijit');
      fs.copyFileSync(process.execPath, openApp);
      sleeper = spawn(openApp, ['-e', 'setTimeout(() => {}, 30_000)']);
      const exited = spawnSync(process.execPath, ['-e', '']).pid;
      fs.mkdirSync(path.join(root, `.update-${exited}-abc123`));
      fs.mkdirSync(path.join(root, 'versions', `.install-${exited}-abc123`));
      fs.mkdirSync(path.join(root, 'versions', `.install-${process.pid}-abc123`));

      const runInstallScript = () =>
        promisify(execFile)('sh', [path.join(__dirname, '../../../website/public/install.sh')], {
          env: {
            PATH: process.env.PATH,
            HOME: tmp,
            XDG_DATA_HOME: path.join(tmp, 'share'),
            OUIJIT_RELEASES_URL: source.api.replace(/\/api$/, ''),
          },
        });
      const kept = [`.install-${process.pid}-abc123`, '0.8.0', '1.1.0', '1.2.0'];

      publish('1.2.0');
      await runInstallScript();
      expect(installedVersion(root)).toBe('1.2.0');
      expect(fs.readdirSync(path.join(root, 'versions')).sort()).toEqual(kept);
      expect(leftoverStaging()).toEqual([]);

      const launcher = path.join(tmp, '.local', 'bin', 'ouijit');
      const cli = path.join(tmp, 'cli.js');
      fs.writeFileSync(cli, 'console.log(JSON.stringify(process.argv.slice(2)))');
      const inOuijit = { ...process.env, OUIJIT_CLI_PATH: cli };
      expect(execFileSync(launcher, ['task', 'a b'], { env: inOuijit }).toString()).toBe('["task","a b"]\n');
      const outside = spawnSync(launcher, ['task'], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
      expect(outside.status).toBe(1);
      expect(outside.stderr).toMatch(/run from an Ouijit terminal/);

      await runInstallScript();
      expect(fs.readdirSync(path.join(root, 'versions')).sort()).toEqual(kept);

      publish('1.3.0', { tamper: true });
      await expect(runInstallScript()).rejects.toThrow(/does not match its published checksum/);
      expect(installedVersion(root)).toBe('1.2.0');
      expect(fs.readdirSync(path.join(root, 'versions')).sort()).toEqual(kept);
    },
  );

  it.runIf(process.platform === 'linux')('an install script cut off mid-download does nothing', () => {
    const script = fs.readFileSync(path.join(__dirname, '../../../website/public/install.sh'), 'utf8').trimEnd();
    installVersion('1.0.0');
    for (const length of [script.length - 1, Math.floor(script.length / 2), script.indexOf('sh_quote()')]) {
      const cut = spawnSync('sh', ['-s', '--', '--uninstall'], {
        input: script.slice(0, length),
        env: { PATH: process.env.PATH, HOME: tmp, XDG_DATA_HOME: path.join(tmp, 'share') },
      });
      expect(cut.status).not.toBe(0);
      expect(fs.readdirSync(path.join(root, 'versions'))).toEqual(['1.0.0']);
    }
  });

  it('installs nothing when the download fails its checksum or the release has no Linux build', async () => {
    installVersion('1.0.0');
    pointCurrentAt('1.0.0');
    const install = managed('1.0.0');

    publish('1.1.0', { tamper: true });
    await expect(applyUpdate(install, '1.1.0', source, ARCH)).rejects.toThrow(/failed its checksum/);

    publish('1.2.0');
    await expect(applyUpdate(install, '1.2.0', source, 'riscv64')).rejects.toThrow(/no Linux riscv64 build/);

    expect(installedVersion(root)).toBe('1.0.0');
    expect(fs.readdirSync(path.join(root, 'versions'))).toEqual(['1.0.0']);
    expect(leftoverStaging()).toEqual([]);
  });

  it('leaves alone an app the install script did not install', () => {
    expect(findInstall('/usr/lib/ouijit/resources/app')).toBeNull();
    expect(findInstall(path.join(tmp, 'Downloads', 'ouijit-linux-x64', 'resources', 'app'))).toBeNull();

    const app = path.join(installVersion('1.0.0'), 'resources', 'app');
    expect(findInstall(app)).toBeNull();
    pointCurrentAt('1.0.0');
    expect(findInstall(app)).toEqual({ root, running: '1.0.0' });
  });

  it.runIf(process.platform === 'linux')(
    'the app installs an update to its own install and relaunches into it, or only relaunches once something else has',
    async () => {
      installVersion('1.1.0');
      pointCurrentAt('1.1.0');
      electron.appPath = path.join(root, 'versions', '1.1.0', 'resources', 'app');
      electron.version = '1.1.0';
      publish('1.2.0');
      _resetForTesting();
      const window = { isDestroyed: () => false } as never;

      await checkForLinuxUpdate(window);

      expect(installedVersion(root)).toBe('1.2.0');
      await vi.waitFor(() => expect(electron.quit).toHaveBeenCalled());
      expect(electron.relaunch).toHaveBeenCalledWith({
        execPath: path.join(root, 'current', path.basename(process.execPath)),
        args: process.argv.slice(1),
      });

      electron.relaunch.mockClear();
      _resetForTesting();
      server.close();
      server.closeAllConnections();

      await checkForLinuxUpdate(window);

      await vi.waitFor(() => expect(electron.relaunch).toHaveBeenCalled());
      expect(electron.showMessageBox).toHaveBeenCalledTimes(2);
    },
  );

  it.runIf(process.platform === 'linux')(
    'an app left open retries a failed update, moves on to newer releases, and stays closed after a cancelled restart',
    async () => {
      installVersion('1.1.0');
      pointCurrentAt('1.1.0');
      electron.appPath = path.join(root, 'versions', '1.1.0', 'resources', 'app');
      electron.version = '1.1.0';
      electron.holdQuit = true;
      _resetForTesting();
      const window = { isDestroyed: () => false } as never;

      const exited = spawnSync(process.execPath, ['-e', '']).pid;
      fs.mkdirSync(path.join(root, `.update-${exited}-abc123`));

      publish('1.2.0', { tamper: true });
      await checkForLinuxUpdate(window);
      expect(installedVersion(root)).toBe('1.1.0');
      expect(leftoverStaging()).toEqual([]);

      publish('1.2.0');
      await checkForLinuxUpdate(window);
      expect(installedVersion(root)).toBe('1.2.0');

      publish('1.3.0');
      await checkForLinuxUpdate(window);
      expect(installedVersion(root)).toBe('1.3.0');
      await vi.waitFor(() => expect(electron.quit).toHaveBeenCalledTimes(2));

      cancelRelaunch();
      electron.holdQuit = false;
      electron.quit();
      expect(electron.relaunch).not.toHaveBeenCalled();
    },
  );
});
