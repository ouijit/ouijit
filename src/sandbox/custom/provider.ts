import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getCliCommandPath, getOuijitDir } from '../../paths';
import { getLogger } from '../../logger';
import type { SandboxProvider } from '../provider';
import type { SandboxLaunch, SandboxProviderStatus, SandboxSpawnContext } from '../types';
import { sandboxGitGrants } from '../gitDir';
import { sandboxCacheDir } from '../cacheDir';
import { getCustomSandboxConfig } from './config';
import { buildCustomLaunch } from './argv';
import { SANDBOX_COMMAND_DIR_VARIABLE, SANDBOX_PORT_VARIABLE } from '../contract';

const customLog = getLogger().scope('customSandbox');

/**
 * Bring-your-own sandbox: a project-supplied launcher wraps the shell and owns
 * the boundary entirely. Ouijit adds no grants; it exports what it would have
 * granted as advisory `OUIJIT_SANDBOX_*` hints, every one computed on the host
 * from the project path or Ouijit's own directories. Nothing here is read from
 * the worktree — a sandboxed agent can write anything in there, including the
 * linked worktree's `.git` pointer file, and must not be able to steer the
 * launcher's grants for the next spawn.
 */
export const customProvider: SandboxProvider = {
  id: 'custom',
  displayName: 'Custom',

  async getStatus(projectPath: string): Promise<SandboxProviderStatus> {
    const { command } = await getCustomSandboxConfig(projectPath);
    const configured = command != null;
    return {
      providerId: 'custom',
      available: configured,
      detail: configured ? 'Ready' : 'Set a launcher first.',
    };
  },

  cleanup(): void {},

  async prepare(ctx: SandboxSpawnContext): Promise<{ cwd: string; env?: Record<string, string> }> {
    const cacheDir = sandboxCacheDir(ctx.projectPath);
    const [git] = await Promise.all([sandboxGitGrants(ctx), fs.mkdir(cacheDir, { recursive: true })]);

    const env: Record<string, string> = {
      OUIJIT_SANDBOX_WORKTREE: ctx.worktreePath ?? ctx.cwd,
      ...(git && {
        OUIJIT_SANDBOX_GIT_DIR: git.gitDir,
        OUIJIT_SANDBOX_GIT_WRITABLE_DIRS: git.writableDirs.join(':'),
        OUIJIT_SANDBOX_GIT_WRITABLE_FILES: git.writableFiles.join(':'),
      }),
      [SANDBOX_PORT_VARIABLE]: String(ctx.apiPort),
      OUIJIT_SANDBOX_CACHE_DIR: cacheDir,
      OUIJIT_SANDBOX_WRAPPER_DIR: getOuijitDir(),
      [SANDBOX_COMMAND_DIR_VARIABLE]: path.dirname(getCliCommandPath()),
    };
    return { cwd: ctx.cwd, env };
  },

  async wrapLaunch(launch: SandboxLaunch, ctx: SandboxSpawnContext): Promise<SandboxLaunch> {
    const { command } = await getCustomSandboxConfig(ctx.settings);
    const wrapped = buildCustomLaunch(command ?? '', launch, [...new Set([ctx.cwd, ctx.worktreePath ?? ctx.cwd])]);
    customLog.info('wrapping launch under custom sandbox command', { launcher: wrapped.file, cwd: ctx.cwd });
    return wrapped;
  },
};
