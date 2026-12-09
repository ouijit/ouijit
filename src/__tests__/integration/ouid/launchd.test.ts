import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { bootoutJob, bootstrapJob, jobLoaded, OUID_LABEL } from '../../../ouid/launch';
import { tmpDir } from './ouidProcess';

// A label of the test's own, never the app's.
const label = `${OUID_LABEL}.test.${randomBytes(4).toString('hex')}`;
const root = tmpDir('ouijit-launchd-');

afterAll(() => bootoutJob(label));

describe.skipIf(process.platform !== 'darwin')('the launchd job ouid runs as in dev', () => {
  test('starts under launchd, is started again after a failed exit, and is gone once booted out', async () => {
    const counter = path.join(root, 'starts');
    const script = path.join(root, 'job.sh');
    // Fails on its first run, as ouid does when it asks to be started again; stays up after.
    fs.writeFileSync(
      script,
      `#!/bin/sh\necho x >> ${counter}\n[ $(wc -l < ${counter}) -gt 1 ] || exit 75\nexec sleep 60\n`,
      {
        mode: 0o755,
      },
    );
    await bootstrapJob(label, { program: script, args: [], logPath: path.join(root, 'out.log') }, root);
    expect(await jobLoaded(label)).toBe(true);

    const deadline = Date.now() + 15_000;
    while (!(fs.existsSync(counter) && fs.readFileSync(counter, 'utf8').split('\n').length > 2)) {
      if (Date.now() > deadline) throw new Error('launchd never started it again');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const pid = /pid = (\d+)/.exec(
      execFileSync('/bin/launchctl', ['print', `gui/${process.getuid!()}/${label}`]).toString(),
    );
    expect(Number(pid?.[1])).toBeGreaterThan(0);

    await bootoutJob(label);
    expect(await jobLoaded(label)).toBe(false);
  }, 30_000);
});
