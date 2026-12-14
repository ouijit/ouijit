import { spawn } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { stopOuidForInstall } from '../ouid/launch';

describe('installing an update', () => {
  test('ouid is stopped, then its launch agent unregistered, and the install waits for the process itself to be gone', async () => {
    // Exits a moment after it is told to, as ouid does once its last chat turn ends.
    const ouid = spawn(process.execPath, [
      '-e',
      "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 400)); setInterval(() => {}, 1000)",
    ]);
    await new Promise((resolve) => ouid.once('spawn', resolve));
    const exited = new Promise((resolve) => ouid.once('exit', resolve));
    const steps: string[] = [];
    let gone = false;
    void exited.then(() => (gone = true));

    await stopOuidForInstall({
      pid: ouid.pid,
      stop: async () => {
        steps.push('stop');
        ouid.kill('SIGTERM');
      },
      unregister: () => steps.push(gone ? 'unregister after exit' : 'unregister'),
    });
    steps.push(gone ? 'install' : 'install while ouid runs');
    expect(steps).toEqual(['stop', 'unregister', 'install']);

    // One that never goes holds the install back only so long.
    const stuck = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"]);
    await new Promise((resolve) => stuck.once('spawn', resolve));
    const started = Date.now();
    await stopOuidForInstall({
      pid: stuck.pid,
      stop: async () => undefined,
      unregister: () => undefined,
      timeoutMs: 500,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    stuck.kill('SIGKILL');
  });
});
