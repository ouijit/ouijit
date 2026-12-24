import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { shutDown, startOuid, tmpDir, type OuidProcess } from './ouidProcess';
import type { HealthStatus } from '../../../healthCheck';
import { writeFakeExecutable } from '../../fakeExecutable';

/** What launchd gives a job: the system's PATH and nothing the user's shell adds. */
const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const SHELL = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';

const home = tmpDir('ouijit-user-path-');
const localBin = path.join(home, '.local', 'bin');
fs.mkdirSync(localBin, { recursive: true });
// A gh of a version no system has, so finding it proves it is this one.
writeFakeExecutable(path.join(localBin, 'gh'), '#!/bin/sh\necho "gh version 9.9.9 (2099-01-01)"\n');
writeFakeExecutable(path.join(localBin, 'claude'), '#!/bin/sh\nexit 0\n');
// Slow, as a real rc often is, so anything that looks before the read ends would miss it.
const rc = 'sleep 1\nexport PATH="$HOME/.local/bin:$PATH"\n';
for (const file of ['.zshrc', '.bash_profile', '.bashrc']) fs.writeFileSync(path.join(home, file), rc);

const launchd = { PATH: LAUNCHD_PATH, HOME: home, SHELL, ZDOTDIR: home };

let ouid: OuidProcess | undefined;
afterAll(async () => {
  if (ouid) await shutDown(ouid);
});

describe("a tool only the user's shell puts on PATH", () => {
  test('is found by an ouid started with launchd’s bare PATH, and by a lookup made before the shell is read', async () => {
    ouid = await startOuid(path.join(home, 'data'), launchd);
    const health = (await ouid.connection.invoke('health:check', [])) as HealthStatus;
    expect(health).toMatchObject({ git: true, claude: true, gh: true, ghVersion: '9.9.9' });

    const before = { ...process.env };
    try {
      Object.assign(process.env, launchd);
      vi.resetModules();
      const { loadUserEnv } = await import('../../../userEnv');
      const { currentHealth } = await import('../../../healthCheck');
      void loadUserEnv();
      expect(await currentHealth()).toMatchObject({ claude: true, gh: true, ghVersion: '9.9.9' });
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
      Object.assign(process.env, before);
    }
  }, 60_000);
});
