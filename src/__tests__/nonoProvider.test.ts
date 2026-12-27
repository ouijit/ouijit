import { describe, test, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { taskOpeningKey } from '../chat/preferences';
import { _resetCacheForTesting, saveHook, saveScript, setGlobalSetting } from '../db';
import { nonoProvider } from '../sandbox/nono/provider';
import type { SandboxLaunch, SandboxSpawnContext } from '../sandbox/types';
import type { SandboxGitGrants } from '../sandbox/gitDir';

// Control binary/config resolution so the provider logic is exercised in
// isolation (no real nono, git, or DB).
const isNonoInstalled = vi.fn<() => Promise<boolean>>();
const checkPlatformSupport = vi.fn<() => { supported: boolean; reason?: string }>();
const sandboxGitGrants = vi.fn<(ctx: SandboxSpawnContext) => Promise<SandboxGitGrants | null>>();
const ensureUnionProfile = vi.fn<() => Promise<void>>();
const ensureHooksGuardProfile = vi.fn<(checkout: string) => Promise<string>>();
const missingPacks = vi.fn<(profile: string) => Promise<string[]>>();
const getNonoPath = vi.fn<() => string>();

vi.mock('../sandbox/nono/binary', () => ({
  getNonoPath: () => getNonoPath(),
  // Mirrors the real derivation: the resolved path when bundled (absolute),
  // null when nono resolves to bare `nono` on PATH.
  getVendoredNonoPath: () => (getNonoPath().startsWith('/') ? getNonoPath() : null),
  isNonoInstalled: () => isNonoInstalled(),
  checkPlatformSupport: () => checkPlatformSupport(),
}));
vi.mock('../sandbox/gitDir', () => ({
  sandboxGitGrants: (ctx: SandboxSpawnContext) => sandboxGitGrants(ctx),
}));
// Keyed by the sandbox settings they belong to, as stored profiles are.
vi.mock('../sandbox/nono/config', () => ({
  getNonoProfile: (owner: string) =>
    Promise.resolve({ path: owner === '/proj' ? '/profiles/ouijit-proj.json' : `/profiles${owner}.json`, own: true }),
}));
vi.mock('../sandbox/nono/profile', () => ({
  ensureUnionProfile: () => ensureUnionProfile(),
  missingPacks: (profile: string) => missingPacks(profile),
  ensureHooksGuardProfile: (checkout: string) => ensureHooksGuardProfile(checkout),
  ensureAgentProfile: (_nono: string, id: string) => Promise.resolve(`ouijit-${id}`),
  ensureOuidGuardProfile: () => Promise.resolve('ouijit-ouid-guard-test'),
}));
vi.mock('../paths', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../paths')>()),
  getWrapperBinDir: () => '/Users/dev/.config/Ouijit/bin',
  getOuijitDir: () => '/Users/dev/.config/Ouijit',
}));

const ctx: SandboxSpawnContext = {
  projectPath: '/proj',
  taskId: 3,
  cwd: '/Users/dev/wt/T-3',
  worktreePath: '/Users/dev/wt/T-3',
  apiPort: 7777,
  settings: '/proj',
};
const launch: SandboxLaunch = { file: '/bin/zsh', args: ['-il'], env: {} };

beforeEach(() => {
  vi.clearAllMocks();
  checkPlatformSupport.mockReturnValue({ supported: true });
  isNonoInstalled.mockResolvedValue(true);
  sandboxGitGrants.mockResolvedValue({
    gitDir: '/Users/dev/code/proj/.git',
    writableDirs: ['/Users/dev/code/proj/.git/objects'],
    writableFiles: [],
  });
  ensureUnionProfile.mockResolvedValue(undefined);
  missingPacks.mockResolvedValue([]);
  getNonoPath.mockReturnValue('/opt/bin/nono');
});

describe('nonoProvider', () => {
  test('prepare leaves cwd unchanged, installs the union profile, and signals the shell to disable denied history', async () => {
    const result = await nonoProvider.prepare(ctx);
    expect(result.cwd).toBe('/Users/dev/wt/T-3');
    expect(result.env?.OUIJIT_SANDBOX_NO_HISTORY).toBe('1');
    // nono has to look for its packs in the folder Ouijit put them in, which the user's shell may have named.
    expect(process.env.XDG_CONFIG_HOME).toBeTruthy();
    expect(result.env?.XDG_CONFIG_HOME).toBe(process.env.XDG_CONFIG_HOME);
    // Package-manager caches are redirected into the per-project sandbox cache
    // dir; only caches are relocated, never CARGO_HOME (credentials/binaries).
    expect(result.env?.npm_config_cache).toMatch(/sandbox-cache\/.+\/npm$/);
    expect(result.env?.CARGO_HOME).toBeUndefined();
    expect(ensureUnionProfile).toHaveBeenCalledTimes(1);
  });

  test.skipIf(process.platform !== 'darwin')(
    'on macOS nono never asks to install a pack, which it cannot wait for without spinning: Ouijit says which is missing',
    async () => {
      expect((await nonoProvider.prepare(ctx)).env?.NONO_NO_MIGRATE).toBe('1');
      missingPacks.mockResolvedValue(['acme/tools']);
      await expect(nonoProvider.prepare(ctx)).rejects.toThrow("'/opt/bin/nono' pull acme/tools");
      expect(missingPacks).toHaveBeenLastCalledWith('/profiles/ouijit-proj.json');
    },
  );

  test('grants nothing of Ouijit beyond its own dir, wherever nono is', async () => {
    getNonoPath.mockReturnValue('nono');
    const wrapped = await nonoProvider.wrapLaunch(launch, ctx);
    const reads = wrapped.args.reduce<string[]>(
      (acc, a, i) => (a === '--read' ? [...acc, wrapped.args[i + 1]] : acc),
      [],
    );
    expect(reads).toEqual(['/Users/dev/code/proj/.git', '/Users/dev/.config/Ouijit']);
  });

  test('only agy itself, or a saved hook or script that runs it, gets what Antigravity needs', async () => {
    _resetCacheForTesting();
    const granted = async (over: Partial<SandboxLaunch>) =>
      (await nonoProvider.wrapLaunch({ ...launch, ...over }, ctx)).args.includes('ouijit-antigravity');
    const starting = (command: string) => granted({ env: { OUIJIT_STARTUP_COMMAND: command } });
    const saved = async (command: string) => {
      await saveHook(ctx.projectPath, { id: 'start', type: 'start', name: 'Start', command });
      return starting(command);
    };

    expect(await granted({ file: '/Users/dev/.local/bin/agy', args: ['acp'] })).toBe(true);
    for (const command of [
      'agy -c',
      'cd web; DEBUG=1 exec ~/.local/bin/agy -i "go"',
      '(agy)',
      'npm ci &&\nagy',
      '"$HOME/.local/bin/agy" -c',
      'if [ -d .agy ]; then agy -c; else agy -i "$OUIJIT_TASK_DESCRIPTION"; fi',
    ]) {
      // A sandboxed agent can open a terminal running any command it likes.
      expect(await starting(command), command).toBe(false);
      expect(await saved(command), command).toBe(true);
    }
    await saveScript(ctx.projectPath, { id: '', name: 'Triage', command: 'agy -p triage', sortOrder: 0 });
    expect(await starting('agy -p triage')).toBe(true);
    const chatHooks = { review: { script: 'agy -p review' } };
    await setGlobalSetting(taskOpeningKey(ctx.projectPath), JSON.stringify({ chatHooks }));
    expect(await starting('agy -p review')).toBe(true);

    expect(await granted({})).toBe(false);
    expect(await granted({ file: '/bin/claude', args: ['--append-system-prompt', 'run agy'] })).toBe(false);
    for (const command of ['claude "fix it; agy is broken"', "claude 'agy'", 'which agy', 'agy-helper', 'cat agy/x']) {
      expect(await saved(command), command).toBe(false);
    }
  });

  test('prepare rejects with a clear error when nono is not installed', async () => {
    isNonoInstalled.mockResolvedValue(false);
    await expect(nonoProvider.prepare(ctx)).rejects.toThrow(/not installed/i);
  });

  test('is offered, and spawns, wherever it is installed and supported', async () => {
    expect(await nonoProvider.getStatus('/proj')).toMatchObject({ available: true, detail: 'Ready' });
    await expect(nonoProvider.prepare(ctx)).resolves.toBeTruthy();
  });

  test('prepare rejects when the platform is unsupported', async () => {
    checkPlatformSupport.mockReturnValue({ supported: false, reason: 'Linux kernel 5.13+ required' });
    await expect(nonoProvider.prepare(ctx)).rejects.toThrow(/5\.13/);
  });

  test('wrapLaunch prefixes the nono run argv using the live api port and main git dir', async () => {
    const wrapped = await nonoProvider.wrapLaunch(launch, ctx);
    expect(wrapped.file).toBe('/opt/bin/nono');
    expect(wrapped.args[0]).toBe('run');
    expect(wrapped.args.slice(0, 3)).toEqual(['run', '--profile', '/profiles/ouijit-proj.json']);
    // Grants derived from the spawn context.
    expect(wrapped.args).toContain('/Users/dev/wt/T-3'); // worktree
    expect(wrapped.args).toContain('/Users/dev/code/proj/.git'); // main git dir (not the worktree's)
    expect(sandboxGitGrants).toHaveBeenCalledWith(ctx);
    const openPortIdx = wrapped.args.indexOf('--open-port');
    expect(wrapped.args[openPortIdx + 1]).toBe('7777');
    // The original launch is the argv tail.
    expect(wrapped.args.slice(-3)).toEqual(['--', '/bin/zsh', '-il']);
  });

  test("a launch under another's sandbox settings runs under its profile, with the task's own grants", async () => {
    const wrapped = await nonoProvider.wrapLaunch(launch, { ...ctx, settings: '/chat' });
    expect(wrapped.args.slice(0, 3)).toEqual(['run', '--profile', '/profiles/chat.json']);
    expect(wrapped.args[wrapped.args.indexOf('--allow') + 1]).toBe('/Users/dev/wt/T-3');
    expect(wrapped.args).not.toContain('/chat');
  });

  test('wrapLaunch grants no .git for a folder that is not a repository, and still grants the folder', async () => {
    sandboxGitGrants.mockResolvedValue(null);
    const wrapped = await nonoProvider.wrapLaunch(launch, ctx);
    expect(wrapped.args.some((arg) => arg.includes('.git'))).toBe(false);
    expect(wrapped.args[wrapped.args.indexOf('--allow') + 1]).toBe('/Users/dev/wt/T-3');
  });

  test.skipIf(process.platform !== 'darwin')(
    "every terminal takes on the guard over ouid's files, and one in the project's own checkout that over its hooks",
    async () => {
      const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-guarded-'));
      fs.mkdirSync(path.join(checkout, '.git', 'hooks'), { recursive: true });
      const gitDir = path.join(checkout, '.git');
      sandboxGitGrants.mockResolvedValue({ gitDir, writableDirs: [path.join(gitDir, 'objects')], writableFiles: [] });
      ensureHooksGuardProfile.mockResolvedValue('ouijit-hooks-guard-test');

      const project = await nonoProvider.wrapLaunch(launch, {
        ...ctx,
        taskId: undefined,
        cwd: checkout,
        worktreePath: undefined,
      });
      expect(ensureHooksGuardProfile).toHaveBeenCalledWith(checkout);
      expect(project.args.slice(0, 5)).toEqual([
        'run',
        '--profile',
        '/profiles/ouijit-proj.json',
        '--startup-timeout',
        '0',
      ]);
      const guards = (args: string[]) => args.filter((_, i) => args[i - 1] === '--extends');
      expect(guards(project.args)).toEqual(['ouijit-ouid-guard-test', 'ouijit-hooks-guard-test']);

      ensureHooksGuardProfile.mockClear();
      const task = await nonoProvider.wrapLaunch(launch, ctx);
      expect(ensureHooksGuardProfile).not.toHaveBeenCalled();
      expect(guards(task.args)).toEqual(['ouijit-ouid-guard-test']);
    },
  );

  test('getStatus reports unavailable with a reason on an unsupported platform', async () => {
    checkPlatformSupport.mockReturnValue({ supported: false, reason: 'unsupported OS' });
    const status = await nonoProvider.getStatus('/proj');
    expect(status).toMatchObject({ providerId: 'nono', available: false, detail: 'unsupported OS' });
  });
});
