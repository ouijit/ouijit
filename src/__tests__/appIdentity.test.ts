import { afterEach, describe, expect, test, vi } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';
import { nightlyVersion } from '../../scripts/nightly-version.mjs';
import { compareVersions } from '../utils/semver';

/** The app as a build of one identity would have it, by the constants that build compiles in. */
async function builtAs(nightly: boolean) {
  vi.resetModules();
  vi.stubGlobal('__OUIJIT_NIGHTLY__', nightly);
  vi.stubGlobal('__OUIJIT_BUILD_SHA__', nightly ? 'abc12345' : '');
  const [identity, paths, hooks, shell, reference, projects, nono, prDiff, links, contract, launch, hostSetup] =
    await Promise.all([
      import('../appIdentity'),
      import('../paths'),
      import('../hookServer'),
      import('../shellIntegration'),
      import('../cliReferencePath'),
      import('../projectsFolder'),
      import('../sandbox/nono/profile'),
      import('../github/prDiff'),
      import('../links/ouijitLink'),
      import('../sandbox/contract'),
      import('../ouid/launch'),
      import('../ouid/hostSetup'),
    ]);
  paths.setUserDataPath('');
  const wrappers = [hooks.CLAUDE_WRAPPER, hooks.CODEX_WRAPPER, hooks.PI_WRAPPER, hooks.OPENCODE_WRAPPER];
  return {
    identity,
    links,
    ouijitDir: paths.getOuijitDir(),
    scripts: [...wrappers, hooks.OPENCODE_PLUGIN].join('\n'),
    reference: hooks.CLI_REFERENCE,
    shared: {
      userData: paths.getUserDataPath(),
      wrappers: paths.getWrapperBinDir(),
      worktrees: paths.getWorktreesRoot(),
      projects: projects.getFallbackProjectsDir(),
      shellIntegration: shell.getShellIntegrationDir(),
      cliReference: reference.getCliReferencePath(),
      piExtension: hooks.getPiExtensionPath(),
      opencodePlugin: hooks.getOpencodePluginPath(),
      sandboxProfile: nono.OUIJIT_PROFILE_NAME,
      projectSandboxProfile: nono.projectProfileName('/code/app'),
      pullRequestRef: prDiff.prHeadRef(7),
      releaseTag: identity.RELEASE_TAG_PREFIX,
      cliCommand: paths.getCliCommandPath(),
      sandboxCommand: contract.SANDBOX_COMMAND,
      sandboxContract: contract.SANDBOX_CONTRACT,
      ouidJob: launch.localLabel('/same/user/data'),
      ouidUnit: launch.unitName('/same/user/data', { program: 'node', args: [], logPath: '' }),
      remoteUnit: hostSetup.OUID_UNIT,
      remoteLaunchAgent: hostSetup.AGENT_LABEL,
      remoteFolder: identity.REMOTE_FOLDER,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Ouijit Nightly beside Ouijit', () => {
  test('shares no file, ref, profile or link with it', async () => {
    vi.stubEnv('OUIJIT_USER_DATA', undefined);
    const stable = await builtAs(false);
    const nightly = await builtAs(true);

    for (const [what, where] of Object.entries(stable.shared)) {
      expect(nightly.shared[what as keyof typeof nightly.shared], what).not.toBe(where);
    }

    const asNightly = (dir: string) => dir.replace(/([Oo]uijit)(?=\/|$)/, '$1-nightly');
    for (const what of ['userData', 'wrappers', 'projects', 'shellIntegration'] as const) {
      expect(nightly.shared[what], what).toBe(asNightly(stable.shared[what]));
    }
    expect(nightly.identity.APP_NAME).toBe(`${stable.identity.APP_NAME}-nightly`);

    const inShell = (dir: string) => dir.replace(os.homedir(), '$HOME') + '/';
    expect(stable.scripts).toContain(inShell(stable.ouijitDir));
    expect(nightly.scripts).toContain(inShell(nightly.ouijitDir));
    expect(nightly.scripts).not.toContain(inShell(stable.ouijitDir));
    // opencode loads both plugins, so a variable both read would report each status twice.
    expect(nightly.scripts).toContain('process.env.OUIJIT_NIGHTLY_HOOK_BIN');
    expect(nightly.scripts).not.toContain('process.env.OUIJIT_HOOK_BIN');

    const link = nightly.links.buildLink({ kind: 'task', project: 'app', taskNumber: 14 });
    expect(link).toBe('ouijit-nightly://app/tasks/14');
    expect(nightly.links.parseLink(link)).toEqual({ kind: 'task', project: 'app', taskNumber: 14 });
    expect(nightly.links.LINK_PATTERN.exec(`See ${link}.`)?.[0]).toBe(link);
    expect(stable.links.parseLink(link)).toBeNull();
    expect(nightly.reference).toContain('ouijit-nightly://');

    expect(nightly.identity.displayVersion('1.13.1-nightly.20261222')).toBe('1.13.1-nightly.20261222+abc12345');
    expect(stable.identity.displayVersion('1.13.0')).toBe('1.13.0');
  });

  test("launched from the other app's terminal, leaves that app's agent wrappers off PATH", async () => {
    const bin = (folder: string) => path.join(os.homedir(), '.config', folder, 'bin');
    vi.stubEnv('SHELL', '/bin/false');
    vi.stubEnv('PATH', `${bin('Ouijit')}:/usr/bin:/bin`);
    await builtAs(true);
    (await import('../userEnv')).loadUserEnv();
    expect(process.env.PATH).toBe('/usr/bin:/bin');
  });
});

describe('nightly versions', () => {
  const date = new Date('2026-12-22T08:17:00Z');
  const version = (packageVersion: string, latestRelease: string, published: string[] = []) =>
    nightlyVersion({ packageVersion, latestRelease, date, published });

  test('lead up to the next release', () => {
    expect(version('1.12.0', '1.12.0')).toBe('1.12.1-nightly.20261222');
    expect(version('1.12.0', '1.12.3')).toBe('1.12.4-nightly.20261222');
    expect(version('1.14.0-beta.2', '1.13.0')).toBe('1.14.0-nightly.20261222');
    expect(version('1.12.0', '1.12.0', ['1.12.1-nightly.20261222'])).toBe('1.12.1-nightly.20261222.2');
  });

  test('sort between the releases either side, and by the day they were built', () => {
    const inOrder = [
      '1.12.0',
      '1.12.1-beta.2',
      '1.12.1-beta.10',
      '1.12.1-nightly.20261222',
      '1.12.1-nightly.20261222.2',
      '1.12.1-nightly.20261223',
      '1.12.1',
      '1.12.10',
      '1.13.0-nightly.20261224',
      '1.13.0',
    ];
    expect([...inOrder].reverse().sort(compareVersions)).toEqual(inOrder);
    expect(compareVersions('1.12.1-nightly.20261222+abc', '1.12.1-nightly.20261222+def')).toBe(0);
  });
});
