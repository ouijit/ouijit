import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { bootoutJob, jobLoaded, OUID_LABEL, startJob } from '../../../ouid/launch';
import { tmpDir } from './ouidProcess';

// A label of the test's own, never the app's.
const label = `${OUID_LABEL}.test.${randomBytes(4).toString('hex')}`;
const root = tmpDir('ouijit-launchd-');

afterAll(() => bootoutJob(label));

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
