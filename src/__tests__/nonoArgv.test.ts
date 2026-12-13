import { describe, test, expect } from 'vitest';
import { buildNonoLaunch, type NonoArgvContext } from '../sandbox/nono/argv';
import type { SandboxLaunch } from '../sandbox/types';

const launch: SandboxLaunch = { file: '/bin/zsh', args: ['-il'], env: { FOO: 'bar' } };

const baseCtx: NonoArgvContext = {
  worktreePath: '/Users/dev/Ouijit/worktrees/proj/T-5',
  git: {
    gitDir: '/Users/dev/code/proj/.git',
    writableDirs: ['/Users/dev/code/proj/.git/objects', '/Users/dev/code/proj/.git/worktrees/T-5'],
    writableFiles: ['/Users/dev/code/proj/.git/refs/heads/task-5'],
  },
  apiPort: 41234,
  wrapperDir: '/Users/dev/.config/Ouijit',
  profile: '/Users/dev/.config/nono/profiles/ouijit-proj-abc123.json',
};

function build(ctx: Partial<NonoArgvContext> = {}) {
  return buildNonoLaunch('/opt/bin/nono', launch, { ...baseCtx, ...ctx });
}

describe('buildNonoLaunch', () => {
  test("wraps the shell launch as a supervised `nono run` under the project's profile file", () => {
    const { file, args, env } = build();
    expect(file).toBe('/opt/bin/nono');
    // run mode (supervisor: banner + denial prompts), the union profile, and the
    // startup-timeout disabled so a plain shell is not killed for never entering a TUI.
    expect(args.slice(0, 6)).toEqual([
      'run',
      '--profile',
      '/Users/dev/.config/nono/profiles/ouijit-proj-abc123.json',
      '--startup-timeout',
      '0',
      '--allow-cwd',
    ]);
    expect(args).not.toContain('--silent');
    // The original launch is preserved verbatim after the `--` separator.
    const sep = args.indexOf('--');
    expect(sep).toBeGreaterThan(0);
    expect(args.slice(sep)).toEqual(['--', '/bin/zsh', '-il']);
    // Env passes through untouched (nono inherits it).
    expect(env).toBe(launch.env);
  });

  test('grants the worktree read+write', () => {
    const { args } = build();
    expect(args).toContain('--allow');
    expect(args[args.indexOf('--allow') + 1]).toBe('/Users/dev/Ouijit/worktrees/proj/T-5');
  });

  test('grants the per-project cache dir read+write alongside the worktree', () => {
    const allowsOf = (args: string[]): string[] =>
      args.reduce<string[]>((acc, a, i) => (a === '--allow' ? [...acc, args[i + 1]] : acc), []);
    expect(allowsOf(build({ cacheDir: '/data/sandbox-cache/abc123' }).args)).toEqual([
      '/Users/dev/Ouijit/worktrees/proj/T-5',
      '/data/sandbox-cache/abc123',
    ]);
    expect(allowsOf(build().args)).toEqual(['/Users/dev/Ouijit/worktrees/proj/T-5']);
  });

  test("grants the repository read-only, and write only on the paths the task's grants name", () => {
    const { args } = build();
    const granted = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
    expect(granted('--read')[0]).toBe('/Users/dev/code/proj/.git');
    expect(granted('--write')).toEqual([
      '/Users/dev/code/proj/.git/objects',
      '/Users/dev/code/proj/.git/worktrees/T-5',
    ]);
    expect(granted('--write-file')).toEqual(['/Users/dev/code/proj/.git/refs/heads/task-5']);
    expect(granted('--allow')).not.toContain('/Users/dev/code/proj/.git');
  });

  test('grants extra folders, such as every project for Chat, to read and never to write', () => {
    const { args } = build({ readPaths: ['/Users/dev/code/proj', '/Users/dev/Ouijit/worktrees'] });
    const granted = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
    expect(granted('--read')).toEqual(expect.arrayContaining(['/Users/dev/code/proj', '/Users/dev/Ouijit/worktrees']));
    expect([...granted('--allow'), ...granted('--write')]).not.toContain('/Users/dev/code/proj');
  });

  test('always opens the hook-server port', () => {
    const { args } = build();
    const openPortIdxs = args.reduce<number[]>((acc, a, i) => (a === '--open-port' ? [...acc, i] : acc), []);
    expect(openPortIdxs.length).toBeGreaterThanOrEqual(1);
    expect(args[openPortIdxs[0] + 1]).toBe('41234');
  });

  test('grants the Ouijit wrapper dir so the PATH-first agent shims execute', () => {
    const { args } = build();
    const readTargets = args.reduce<string[]>((acc, a, i) => (a === '--read' ? [...acc, args[i + 1]] : acc), []);
    expect(readTargets).toContain('/Users/dev/.config/Ouijit');
    // Global git config is not granted here — the union profile's git_config group covers it.
    expect(readTargets).not.toContain('/Users/dev/.config/git');
  });

  test('grants the file it launches, alone, so an agent binary outside the profile still runs', () => {
    const fileReads = (args: string[]) => args.flatMap((a, i) => (a === '--read-file' ? [args[i + 1]] : []));
    const shim = buildNonoLaunch('/opt/bin/nono', { ...launch, file: '/Users/dev/.shims/bin/claude' }, baseCtx);
    expect(fileReads(shim.args)).toEqual(['/Users/dev/.shims/bin/claude']);
    expect(shim.args).not.toContain('/Users/dev/.shims/bin');
    // A bare name is left for nono to find on PATH.
    expect(fileReads(buildNonoLaunch('/opt/bin/nono', { ...launch, file: 'claude' }, baseCtx).args)).toEqual([]);
  });

  test('grants the bundled CLI dir read so the `ouijit` shim can exec it', () => {
    const { args } = build({ cliDir: '/Applications/Ouijit.app/Contents/Resources/dist-cli' });
    const readTargets = args.reduce<string[]>((acc, a, i) => (a === '--read' ? [...acc, args[i + 1]] : acc), []);
    expect(readTargets).toContain('/Applications/Ouijit.app/Contents/Resources/dist-cli');
  });

  test('omits the CLI grant when the CLI dir is unresolved', () => {
    const { args } = build({ cliDir: undefined });
    const reads = args.reduce<string[]>((acc, a, i) => (a === '--read' ? [...acc, args[i + 1]] : acc), []);
    // Only the git dir and wrapper dir reads, no empty/extra grant.
    expect(reads).toEqual(['/Users/dev/code/proj/.git', '/Users/dev/.config/Ouijit']);
  });

  test('grants the vendored nono binary via --read-file so `nono why` runs in-sandbox', () => {
    const binPath = '/Applications/Ouijit.app/Contents/Resources/bin/nono';
    const { args } = build({ nonoBinPath: binPath });
    // A single file must use --read-file: nono rejects file paths on --read.
    const fileReads = args.reduce<string[]>((acc, a, i) => (a === '--read-file' ? [...acc, args[i + 1]] : acc), []);
    expect(fileReads).toContain(binPath);
    // Nothing else bundled next to the binary is exposed.
    const reads = args.reduce<string[]>((acc, a, i) => (a === '--read' ? [...acc, args[i + 1]] : acc), []);
    expect(reads).not.toContain('/Applications/Ouijit.app/Contents/Resources/bin');
    expect(reads).not.toContain(binPath);
  });

  test('keeps paths with spaces as single argv elements', () => {
    const { args } = build({ worktreePath: '/Users/dev/My Projects/T-5' });
    expect(args).toContain('/Users/dev/My Projects/T-5');
  });
});
