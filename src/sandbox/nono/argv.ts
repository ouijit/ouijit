import * as path from 'node:path';
import type { SandboxLaunch } from '../types';
import type { SandboxGitGrants } from '../gitDir';

/** Everything the argv builder needs, resolved at spawn time. */
export interface NonoArgvContext {
  /** Folders granted read-only, beyond the task's own. */
  readPaths?: string[];
  /** The task worktree — granted read+write. */
  worktreePath: string;
  /** The project's repository; none for a plain folder. */
  git: SandboxGitGrants | null;
  /** Host hook-server port to keep reachable from inside the sandbox. */
  apiPort: number;
  /** Ouijit wrapper/CLI dir (`~/.config/Ouijit`) the agent hooks live in. */
  wrapperDir: string;
  /**
   * Dir holding the bundled `ouijit` CLI (`<app>/dist-cli`) the `ouijit`
   * wrapper `exec node`s. Outside the worktree, so it needs its own grant or
   * the CLI is unreadable and every `ouijit …` call dies. Empty when unresolved.
   */
  cliDir?: string;
  /**
   * Per-project package-manager cache dir (outside the worktree), granted
   * read+write so `npm install` and friends can write their caches without
   * opening the real home-dir caches. Empty when unresolved.
   */
  cacheDir?: string;
  /**
   * Absolute path of the vendored nono binary (under the app's resources),
   * granted read so the sandboxed agent can exec it — the `nono` shim on PATH
   * points here via OUIJIT_NONO_PATH, letting agents self-diagnose denials
   * with `nono why`. Unset when nono is user-installed (already on PATH).
   */
  nonoBinPath?: string;
  /** The project's profile, by file path. */
  profile: string;
  /** Profiles of Ouijit's own, by name, layered under the project's for this launch. */
  extends?: string[];
}

/**
 * Build the `nono run` argv that sandboxes a host launch under Ouijit's union
 * profile. Pure (no fs / no process) so it is exhaustively unit-testable; the
 * provider passes the resolved binary path and spawn context.
 *
 * `run` (not `wrap`) so the supervisor is present: it prints the grant banner,
 * shows interactive denial prompts, and lets agents authenticate through the
 * keychain grant the profile carries. `--startup-timeout 0` disables the
 * alt-screen watchdog, which would otherwise kill a plain shell that never
 * enters a full-screen TUI.
 *
 * The profile carries the static, agent-facing grants (per-agent config dirs,
 * keychain, global git config, runtime groups). Layered on here are the
 * per-task grants that can't live in a static profile:
 *   - the task worktree, read+write
 *   - the main `.git` read-only, with only what the task's own commits touch
 *     writable
 *   - the Ouijit wrapper dir (its agent shims are first on PATH) and the
 *     hook-server port
 */
export function buildNonoLaunch(nonoPath: string, launch: SandboxLaunch, ctx: NonoArgvContext): SandboxLaunch {
  const { git } = ctx;
  const args: string[] = ['run', '--profile', ctx.profile, '--startup-timeout', '0', '--allow-cwd'];
  for (const name of ctx.extends ?? []) args.push('--extends', name);

  // Harmless when the profile allows network, and what keeps agent status
  // reporting when it blocks it.
  args.push('--open-port', String(ctx.apiPort));

  args.push('--allow', ctx.worktreePath);
  // Per-project package-manager cache dir, so installs write their caches here
  // instead of failing on the read-only home caches.
  if (ctx.cacheDir) args.push('--allow', ctx.cacheDir);
  if (git) {
    args.push('--read', git.gitDir);
    for (const dir of git.writableDirs) args.push('--write', dir);
    for (const file of git.writableFiles) args.push('--write-file', file);
  }

  for (const dir of ctx.readPaths ?? []) args.push('--read', dir);

  // Ouijit wrapper scripts (first on PATH) and the bundled CLI they exec.
  args.push('--read', ctx.wrapperDir);
  if (ctx.cliDir) args.push('--read', ctx.cliDir);
  // The vendored nono binary alone (not its dir), so `nono why` runs inside
  // the sandbox without exposing anything else bundled next to it. Granted
  // with --read-file: nono rejects file paths on the directory flags.
  if (ctx.nonoBinPath) args.push('--read-file', ctx.nonoBinPath);
  // nono resolves the file to run before it applies the sandbox, then refuses
  // one the profile cannot read, such as an agent binary in a folder of its own.
  if (path.isAbsolute(launch.file)) args.push('--read-file', launch.file);

  args.push('--', launch.file, ...launch.args);

  return { file: nonoPath, args, env: launch.env };
}
