import * as path from 'node:path';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { getOuidDir, getOuijitDir } from '../../paths';
import { getLogger } from '../../logger';
import type { SandboxProvider } from '../provider';
import type { SandboxLaunch, SandboxProviderStatus, SandboxSpawnContext } from '../types';
import { getNonoPath, isNonoInstalled, checkPlatformSupport } from './binary';
import { sandboxGitGrants } from '../gitDir';
import { getNonoProfile } from './config';
import {
  ensureAgentProfile,
  ensureHooksGuardProfile,
  ensureOuidGuardProfile,
  ensureTerminalsGuardProfile,
  ensureUnionProfile,
  missingPacks,
} from './profile';
import { agentsNeedingOwnProfile } from './launchedAgents';
import { sandboxCacheEnv } from './cacheEnv';
import { buildNonoLaunch } from './argv';
import { sandboxCacheDir } from '../cacheDir';
import { isProtected } from '../../protectedPaths';

const nonoLog = getLogger().scope('nono');

/**
 * nono as a `SandboxProvider`. All grants are derived from the task's worktree
 * at spawn time (kernel deny-by-default on Seatbelt / Landlock).
 */
export const nonoProvider: SandboxProvider = {
  id: 'nono',
  displayName: 'nono',

  async getStatus(_projectPath: string): Promise<SandboxProviderStatus> {
    const platform = checkPlatformSupport();
    if (!platform.supported) return { providerId: 'nono', available: false, detail: platform.reason };
    if (!(await isNonoInstalled())) return { providerId: 'nono', available: false, detail: 'Not installed' };
    return { providerId: 'nono', available: true, detail: 'Ready' };
  },

  cleanup(): void {
    // nono spawns are plain host PTYs owned by ptyManager; nothing of its own
    // to tear down on quit.
  },

  async prepare(ctx: SandboxSpawnContext): Promise<{ cwd: string; env?: Record<string, string> }> {
    const platform = checkPlatformSupport();
    if (!platform.supported) {
      throw new Error(`nono is unavailable: ${platform.reason}`);
    }
    if (!(await isNonoInstalled())) {
      throw new Error('nono is not installed. Install it, then reopen the terminal.');
    }
    // Make sure the union profile (and the agent packs it inherits) is on disk
    // before the spawn references it by name.
    await ensureUnionProfile(getNonoPath());
    // Per-project cache dir the sandbox can write, so `npm install` and friends
    // don't fail on the read-only home caches. Create it here (prepare runs
    // before wrapLaunch grants it).
    const cacheDir = sandboxCacheDir(ctx.projectPath);
    await fs.mkdir(cacheDir, { recursive: true });
    // nono runs in place on the host worktree — cwd is unchanged. Signal the
    // shell integration to disable history: nono denies the user's shell
    // history file (its deny_shell_history policy), which otherwise makes zsh
    // print a lock error at every prompt. The integration neutralizes HISTFILE
    // after the user's rc runs (a plain env var loses to an rc that re-sets it).
    // The cache vars are injected the same way, so a user's rc still overrides.
    const env: Record<string, string> = { OUIJIT_SANDBOX_NO_HISTORY: '1', ...sandboxCacheEnv(cacheDir) };
    // A sandboxed session gets none of what the user's shell exports, and nono would look for its packs elsewhere.
    if (process.env.XDG_CONFIG_HOME) env.XDG_CONFIG_HOME = process.env.XDG_CONFIG_HOME;
    // macOS cannot poll /dev/tty, so nono spins a core for as long as its offer to install a pack goes unanswered.
    if (process.platform === 'darwin') {
      const [pack] = await missingPacks((await getNonoProfile(ctx.settings)).path);
      if (pack) {
        throw new Error(`Its profile extends ${pack}, which is not installed. Run: '${getNonoPath()}' pull ${pack}`);
      }
      env.NONO_NO_MIGRATE = '1';
    }
    return { cwd: ctx.cwd, env };
  },

  async wrapLaunch(launch: SandboxLaunch, ctx: SandboxSpawnContext): Promise<SandboxLaunch> {
    const worktreePath = ctx.worktreePath ?? ctx.cwd;
    const [git, profile] = await Promise.all([sandboxGitGrants(ctx), getNonoProfile(ctx.settings)]);
    const cacheDir = sandboxCacheDir(ctx.projectPath);
    const checkout = git && !ctx.worktreePath ? path.dirname(git.gitDir) : null;
    const seatbelt = process.platform === 'darwin';
    const guards: string[] = seatbelt
      ? await Promise.all([ensureOuidGuardProfile(), ensureTerminalsGuardProfile()])
      : [];
    if (seatbelt && checkout && existsSync(path.join(checkout, '.git', 'hooks')))
      guards.push(await ensureHooksGuardProfile(checkout));
    const agents = await Promise.all(
      agentsNeedingOwnProfile(launch).map((id) => ensureAgentProfile(getNonoPath(), id)),
    );
    const holdsOuid = (dir: string) => `${getOuidDir()}${path.sep}`.startsWith(path.join(dir, path.sep));

    nonoLog.info('wrapping launch under nono', {
      worktreePath,
      git,
      apiPort: ctx.apiPort,
      profile: profile.path,
    });

    return buildNonoLaunch(getNonoPath(), launch, {
      worktreePath,
      git,
      apiPort: ctx.apiPort,
      wrapperDir: getOuijitDir(),
      cacheDir,
      credentialFile: ctx.credentialFile,
      guarded: seatbelt,
      profile: profile.path,
      extends: [...agents, ...guards],
      // nono skips a grant for a missing path but stops on one it may not look at. A guarded one is left to it
      // unlooked-at: the caller grants one only in a folder ouid has been let into.
      readPaths: ctx.readPaths?.filter((dir) => isProtected(dir) || (existsSync(dir) && (seatbelt || !holdsOuid(dir)))),
    });
  },
};
