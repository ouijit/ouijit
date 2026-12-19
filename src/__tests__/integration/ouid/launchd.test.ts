import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { bootoutJob, jobLoaded, OUID_LABEL, startJob, startUnit, unitName } from '../../../ouid/launch';
import { tmpDir } from './ouidProcess';

// A label of the test's own, never the app's.
const label = `${OUID_LABEL}.test.${randomBytes(4).toString('hex')}`;
const root = tmpDir('ouijit-launchd-');

const userManager = process.platform === 'linux' && spawnSync('systemctl', ['--user', 'show-environment']).status === 0;
const unitSpec = { program: path.join(root, 'unit.sh'), args: [], logPath: path.join(root, 'unit.log') };
const unit = unitName(path.join(root, 'data'), unitSpec);

afterAll(async () => {
  if (process.platform === 'darwin') await bootoutJob(label);
  if (!userManager) return;
  spawnSync('systemctl', ['--user', 'kill', '--signal=SIGKILL', unit]);
  spawnSync('systemctl', ['--user', 'stop', unit]);
  spawnSync('systemctl', ['--user', 'reset-failed', unit]);
});

function runningPid(): number {
  const pid = /pid = (\d+)/.exec(
    execFileSync('/bin/launchctl', ['print', `gui/${process.getuid!()}/${label}`]).toString(),
  );
  return Number(pid?.[1]);
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(what);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe.skipIf(process.platform !== 'darwin')('the launchd job ouid runs as', () => {
  test('starts under launchd, is started again after a failed exit, is left running when started again from the same plist, is replaced from another, and is gone once booted out', async () => {
    const counter = path.join(root, 'starts');
    const script = path.join(root, 'job.sh');
    const plist = path.join(root, `${label}.plist`);
    // Fails on its first run, as ouid does when it asks to be started again; stays up after.
    fs.writeFileSync(
      script,
      `#!/bin/sh\necho x >> ${counter}\n[ $(wc -l < ${counter}) -gt 1 ] || exit 75\nexec sleep 60\n`,
      { mode: 0o755 },
    );
    const spec = { program: script, args: [], logPath: path.join(root, 'out.log') };
    await startJob(label, spec, plist);
    expect(await jobLoaded(label)).toBe(true);

    const starts = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').length : 0);
    await until(() => starts() >= 2 && runningPid() > 0, 'launchd never started it again');
    const pid = runningPid();

    await startJob(label, spec, plist);
    expect(runningPid()).toBe(pid);
    expect(starts()).toBe(2);

    await startJob(label, { ...spec, args: ['another'] }, plist);
    await until(() => runningPid() > 0 && runningPid() !== pid, 'the job was not replaced');
    expect(fs.readFileSync(plist, 'utf8')).toContain('<string>another</string>');

    await bootoutJob(label);
    expect(await jobLoaded(label)).toBe(false);
  }, 30_000);
});

describe.skipIf(!userManager)('the systemd unit ouid runs as on Linux', () => {
  test('runs outside the caller, is started again after a failed exit only, keeps what it leaves running, and starts again under the same name while that runs', async () => {
    const counter = path.join(root, 'unit-starts');
    const holder = path.join(root, 'holder');
    // Fails on its first run; on its second leaves a holder stand-in and exits cleanly; stays up on its third.
    fs.writeFileSync(
      unitSpec.program,
      `#!/bin/sh
echo x >> ${counter}
n=$(wc -l < ${counter})
[ $n -gt 1 ] || exit 75
if [ $n -eq 2 ]; then sleep 300 & echo $! > ${holder}; exec sleep 1; fi
exec sleep 60
`,
      { mode: 0o755 },
    );
    const starts = () => (fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').length : 0);
    const mainPid = () =>
      Number(execFileSync('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', unit], { encoding: 'utf8' }));
    const alive = (pid: number) => spawnSync('kill', ['-0', String(pid)]).status === 0;

    expect(await startUnit(unit, unitSpec)).toBe(true);
    await until(() => fs.existsSync(holder) && starts() === 2 && mainPid() === 0, 'systemd never started it again');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(starts()).toBe(2);
    const left = Number(fs.readFileSync(holder, 'utf8'));
    expect(alive(left)).toBe(true);

    expect(await startUnit(unit, unitSpec)).toBe(true);
    await until(() => mainPid() > 0, 'it was not started under the same name');
    const pid = mainPid();
    expect(fs.readFileSync(`/proc/${pid}/cgroup`, 'utf8')).toContain(`/${unit}`);
    expect(fs.readFileSync(`/proc/self/cgroup`, 'utf8')).not.toContain(`/${unit}`);
    expect(alive(left)).toBe(true);

    expect(await startUnit(unit, unitSpec)).toBe(true);
    expect(mainPid()).toBe(pid);
    expect(starts()).toBe(3);
    process.kill(left);
  }, 40_000);
});
