import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';

const SHELL = fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';

async function builtAs(nightly: boolean) {
  vi.resetModules();
  vi.stubGlobal('__OUIJIT_NIGHTLY__', nightly);
  vi.stubGlobal('__OUIJIT_BUILD_SHA__', '');
  const [sessionEnv, shellIntegration, paths, sshAgent, userEnv] = await Promise.all([
    import('../../sessionEnv'),
    import('../../shellIntegration'),
    import('../../paths'),
    import('../../sshAgent'),
    import('../../userEnv'),
  ]);
  return { sessionEnv, shellIntegration, paths, sshAgent, userEnv };
}

const before = { ...process.env };
afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
  Object.assign(process.env, before);
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("Ouijit Nightly launched from an Ouijit terminal leaves Ouijit's session behind, even where the user's shell puts its wrappers back", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-other-app-'));
  const rc = 'export PATH="$HOME/.local/bin:$HOME/.config/Ouijit/bin:$PATH"\n';
  for (const file of ['.zshrc', '.bash_profile', '.bashrc']) fs.writeFileSync(path.join(home, file), rc);
  const userAgent = path.join(home, 'ssh-agent.sock');

  for (const released of [false, true]) {
    for (const key of Object.keys(process.env))
      if (key.startsWith('OUIJIT_') || key === 'ZDOTDIR' || key === 'SSH_AUTH_SOCK') delete process.env[key];
    Object.assign(process.env, { HOME: home, SHELL, PATH: '/usr/bin:/bin' });

    const stable = await builtAs(false);
    stable.paths.setUserDataPath(path.join(home, '.config', 'ouijit'));
    const integrationDir = stable.shellIntegration.getShellIntegrationDir();
    stable.shellIntegration.installShellIntegration(integrationDir);
    const session = stable.sessionEnv.ouijitSessionEnv('pty-1', 'token', { PATH: process.env.PATH! });
    const terminal = stable.shellIntegration
      .resolveShellIntegration(SHELL)
      .launch({ shell: SHELL, integrationDir, command: '' });
    // What the terminal's shell leaves after startup: the user's ZDOTDIR back, here none.
    Object.assign(process.env, session, terminal.env, {
      SSH_AUTH_SOCK: released ? userAgent : stable.sshAgent.agentSocketPath(),
    });
    delete process.env.ZDOTDIR;
    if (released) delete process.env.OUIJIT_APP;
    const stableWrappers = stable.paths.getWrapperBinDir();
    expect(process.env.PATH?.split(':')[0]).toBe(stableWrappers);

    const nightly = await builtAs(true);
    await nightly.userEnv.loadUserEnv();

    const dirs = process.env.PATH!.split(':');
    expect(dirs).toContain(path.join(home, '.local', 'bin'));
    expect(dirs).not.toContain(stableWrappers);
    expect(Object.keys(process.env).filter((key) => key.startsWith('OUIJIT_'))).toEqual([]);
    expect(process.env.SSH_AUTH_SOCK).toBe(released ? userAgent : undefined);
    expect(nightly.userEnv.sandboxedEnv()).not.toHaveProperty('OUIJIT_API_TOKEN');
  }
}, 60_000);
