import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ensureLocalInstall, uninstallLocal } from '../../../ouid/localInstall';
import { makeCliBlob } from '../../../ouid/cliExecutable.mjs';
import { connectOuid } from '../../../ouid/secret';
import type { Connection } from '../../../ouid/wire';
import { output, tmpDir } from './ouidProcess';
import { usersOf } from '../../../utils/processes';

const repo = path.resolve(__dirname, '../../../..');

/** The payload an app ships, made of links into this checkout, with this Node as its runtime. */
function payload(dir: string): string {
  const link = (source: string, name: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.symlinkSync(source, path.join(dir, name));
  };
  link(path.join(repo, 'dist-ouid', 'ouid.cjs'), 'ouid.cjs');
  link(path.join(repo, 'dist-ouid', 'holder.c'), 'holder.c');
  link(path.join(repo, 'resources', 'bin', 'ouijit'), 'bin/ouijit');
  link(path.join(repo, 'resources', 'bin', 'ouijit.blob'), 'bin/ouijit.blob');
  link(path.join(repo, 'resources', 'bin', 'ouijit-holder'), 'bin/ouijit-holder');
  for (const part of ['package.json', 'lib', 'prebuilds']) {
    link(path.join(repo, 'node_modules', 'better-sqlite3', part), `node_modules/better-sqlite3/${part}`);
  }
  link(path.join(repo, 'node_modules', 'koffi'), 'node_modules/koffi');
  const koffiNative = `@koromix/koffi-${process.platform}-${process.arch}`;
  link(path.join(repo, 'node_modules', koffiNative), `node_modules/${koffiNative}`);
  const runtime = process.platform === 'darwin' ? 'Ouijit Server.app/Contents/MacOS/Ouijit Server' : 'node/bin/node';
  link(process.execPath, runtime);
  return dir;
}

/** Run what launchd would, and connect to it. */
async function launch(program: string[], userData: string) {
  const child = spawn(program[0], [...program.slice(1), '--local', `--user-data=${userData}`], {
    env: { ...process.env, OUIJIT_E2E: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => (stderr += String(chunk)));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      const connection: Connection = await connectOuid(userData, { timeoutMs: 2000 });
      return { child, connection, exited };
    } catch {
      if (child.exitCode !== null) throw new Error(`ouid exited: ${stderr}`);
      if (Date.now() > deadline) throw new Error(`ouid did not start: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

describe('local ouid install', () => {
  it('ships an `ouijit` blob that a user other than its builder can install', () => {
    const dir = tmpDir('ouid-blob-');
    const script = path.join(dir, 'cli.js');
    const blob = path.join(dir, 'ouijit.blob');
    fs.writeFileSync(script, 'console.log("cli")');
    makeCliBlob(process.execPath, script, blob);
    expect((fs.statSync(blob).mode & 0o777).toString(8)).toBe('644');
  });

  it('installs, upgrades a running ouid once it drains, refuses to downgrade, recovers and uninstalls', async () => {
    const root = tmpDir('ouid-local-');
    const userData = path.join(root, 'data');
    const shipped = payload(path.join(root, 'payload'));
    const installs = path.join(userData, 'ouid', 'install');

    const first = await ensureLocalInstall({ userData, payloadDir: shipped, version: '1.0.0' });
    expect(first).toMatchObject({
      version: '1.0.0',
      upgraded: true,
      root: fs.realpathSync(path.join(installs, '1.0.0')),
    });
    expect(fs.lstatSync(path.join(first.root, 'bin', 'ouijit-holder')).isSymbolicLink()).toBe(false);
    expect(await ensureLocalInstall({ userData, payloadDir: shipped, version: '1.0.0' })).toMatchObject({
      upgraded: false,
    });

    const old = await launch(first.program, userData);
    expect(old.connection.hello.version).toBe('1.0.0');
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    execFileSync('git', ['init', '-q'], { cwd: project });
    expect(await old.connection.invoke('add-project', [project])).toMatchObject({ success: true });
    const spawned = (await old.connection.invoke('pty:spawn', [
      { cwd: project, projectPath: project, cols: 80, rows: 24 },
    ])) as {
      ptyId: string;
    };

    const second = await ensureLocalInstall({ userData, payloadDir: shipped, version: '1.1.0' });
    expect(second).toMatchObject({ version: '1.1.0', upgraded: true, program: first.program });
    expect(old.connection.hello.pid).toBe(old.child.pid);
    await old.connection.invoke('ouid:stop-for-update', []);
    expect(await old.exited).toBe(0);
    // Its holder still runs from the old version.
    expect((await ensureLocalInstall({ userData, payloadDir: shipped, version: '1.1.0' })).upgraded).toBe(false);
    expect(fs.existsSync(path.join(installs, '1.0.0'))).toBe(true);

    const next = await launch(second.program, userData);
    expect(next.connection.hello.version).toBe('1.1.0');
    const printed = output(next.connection, spawned.ptyId);
    expect(await next.connection.invoke('pty:reconnect', [spawned.ptyId])).toMatchObject({ success: true });
    next.connection.send('pty:write', [spawned.ptyId, 'echo kept-$((6*7))\r']);
    await printed.waitFor('kept-42');

    expect(await ensureLocalInstall({ userData, payloadDir: shipped, version: '1.0.5' })).toMatchObject({
      version: '1.1.0',
      upgraded: false,
      root: second.root,
    });

    fs.mkdirSync(path.join(installs, '.staging-interrupted', 'node_modules'), { recursive: true });
    await expect(
      ensureLocalInstall({ userData, payloadDir: path.join(root, 'missing'), version: '1.2.0' }),
    ).rejects.toThrow();
    next.connection.send('pty:kill', [spawned.ptyId]);
    const deadline = Date.now() + 10_000;
    for (;;) {
      await ensureLocalInstall({ userData, payloadDir: shipped, version: '1.1.0' });
      if (!fs.existsSync(path.join(installs, '1.0.0')) || Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(fs.readdirSync(installs).sort()).toEqual(['1.1.0', 'current']);

    if (process.platform === 'linux') next.connection.close();
    expect(await uninstallLocal(userData, path.join(root, 'app/resources'))).toBe(true);
    expect(await next.exited).toBe(0);
    expect(fs.existsSync(installs)).toBe(false);
  }, 60_000);

  it.skipIf(process.platform !== 'linux')(
    'is uninstalled only by the last app that uses it, terminals and all',
    async () => {
      const root = tmpDir('ouid-local-');
      const userData = path.join(root, 'data');
      const shipped = payload(path.join(root, 'payload'));
      const [mine, other] = ['mine', 'other'].map((name) => path.join(root, name, 'resources'));
      for (const app of [mine, other]) fs.mkdirSync(path.join(app, 'ouid'), { recursive: true });
      const install = () => ensureLocalInstall({ userData, payloadDir: shipped, version: '1.0.0' });
      const { root: installed, program } = await install();
      const { child, connection, exited } = await launch(program, userData);
      const project = path.join(root, 'project');
      execFileSync('git', ['init', '-q', project]);
      await connection.invoke('add-project', [project]);
      await connection.invoke('pty:spawn', [{ cwd: project, projectPath: project, cols: 80, rows: 24 }]);
      const running = await usersOf(installed);
      expect(running.length).toBeGreaterThan(1);
      const stays = async () => {
        expect(await uninstallLocal(userData, mine)).toBe(false);
        expect(await usersOf(installed)).toEqual(running);
        expect(child.exitCode).toBeNull();
      };

      // Another app is connected; then it is not, but has been.
      await connection.invoke('ouid:owner', [mine]);
      await stays();
      await connection.invoke('ouid:owner', [other]);
      connection.close();
      await stays();
      fs.rmSync(other, { recursive: true });
      expect(await uninstallLocal(userData, mine)).toBe(true);
      expect(await exited).toBe(0);
      await expect.poll(() => usersOf(installed)).toEqual([]);
      expect(fs.existsSync(installed)).toBe(false);

      // Stopped, with nobody to ask.
      await install();
      fs.mkdirSync(path.join(other, 'ouid'), { recursive: true });
      fs.writeFileSync(path.join(userData, 'ouid/owner'), `${mine}\n${other}\n`);
      expect(await uninstallLocal(userData, mine)).toBe(false);
      expect(fs.existsSync(installed)).toBe(true);
      fs.rmSync(other, { recursive: true });
      expect(await uninstallLocal(userData, mine)).toBe(true);
      expect(fs.existsSync(installed)).toBe(false);
    },
    60_000,
  );
});
