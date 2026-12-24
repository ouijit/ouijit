import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { output, shutDown, signalAll, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import { endAllPtys, spawnPty } from '../../../ptyManager';
import { writeFakeExecutable } from '../../fakeExecutable';

const root = tmpDir('ouijit-sandboxed-resume-');
const repo = path.join(root, 'repo');
const launcher = path.join(root, 'launcher.sh');
const reporter = path.join(root, 'report.sh');
const ranAt = path.join(root, 'resumed');

fs.mkdirSync(repo);
execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: repo });
// The Custom sandbox: whatever runs under it carries a mark of having been launched by it.
writeFakeExecutable(launcher, '#!/bin/sh\n[ "$1" = -- ] && shift\nexport INSIDE_LAUNCHER=1\nexec "$@"\n');
// A program that reports how to resume it, signed with its terminal's token, as OSC 7577 lays out.
fs.writeFileSync(
  reporter,
  `#!/bin/sh
b64() { printf %s "$1" | base64 | tr -d '\\n'; }
argv="$(b64 /bin/sh),$(b64 -c),$(b64 'echo "inside=$INSIDE_LAUNCHER" > ${ranAt}')"
body="pid=$1:time=$(date +%s):argv=$argv"
mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | shasum -a 256 | cut -d' ' -f1)
printf '\\033]7577;%s:mac=%s\\007' "$body" "$mac"
echo reported
`,
  { mode: 0o755 },
);

let ouid: OuidProcess | undefined;

afterAll(async () => {
  endAllPtys();
  if (ouid) await shutDown(ouid);
});

async function until(check: () => boolean, what: string, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(what);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe("a sandboxed terminal's resume command", () => {
  test('runs inside the sandbox the terminal ran in when ouid starts the terminal again', async () => {
    ouid = await startOuid(path.join(root, 'data'));
    const { connection } = ouid;
    expect(await connection.invoke('add-project', [repo])).toMatchObject({ success: true });
    expect(await connection.invoke('sandbox:set-custom-config', [repo, { command: launcher }])).toMatchObject({
      success: true,
    });

    const spawned = (await connection.invoke('pty:spawn', [
      { cwd: repo, projectPath: repo, sandbox: 'custom', cols: 80, rows: 24 },
    ])) as { success: boolean; ptyId: string; error?: string };
    expect(spawned).toMatchObject({ success: true });
    const printed = output(connection, spawned.ptyId);
    connection.send('pty:write', [spawned.ptyId, `sh ${reporter} $$\r`]);
    await printed.waitFor('reported');
    const stateFile = path.join(ouid.userData, 'ouid', 'resume', `${spawned.ptyId}.json`);
    await until(() => fs.existsSync(stateFile), 'the report was never accepted');

    // The machine goes down under it: its holder dies without the terminal exiting.
    let restarted = false;
    connection.onPush((channel, args) => {
      if (channel === 'pty:restarted' && args[0] === spawned.ptyId) restarted = true;
    });
    signalAll(`--${spawned.ptyId.split('-').pop()}.sock`, 'KILL');
    await until(() => restarted, 'ouid never started the terminal again');
    await until(() => fs.existsSync(ranAt), 'the resume command never ran');
    expect(fs.readFileSync(ranAt, 'utf8').trim()).toBe('inside=1');

    const again = (await connection.invoke('pty:reconnect', [spawned.ptyId])) as { bufferedOutput: string };
    expect(again.bufferedOutput).toContain('reported');
    expect(again.bufferedOutput).toContain('Ouijit restarted this terminal');
  }, 60_000);

  test('does not run at all where its sandbox cannot be launched', async () => {
    fs.rmSync(ranAt, { force: true });
    // No sandbox backends are registered in this process, so a sandboxed spawn has nowhere to go.
    const result = await spawnPty(
      { cwd: repo, projectPath: repo, cols: 80, rows: 24 },
      { provider: 'custom', settings: repo },
      { command: `echo "inside=$INSIDE_LAUNCHER" > ${ranAt}` },
    );
    expect(result.success).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(fs.existsSync(ranAt)).toBe(false);
  });
});
