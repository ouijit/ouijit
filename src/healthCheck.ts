import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';
import { NAMED_AGENT_IDS, NAMED_AGENTS, type NamedAgentId } from './agents/registry';
import { isNonoInstalled } from './sandbox/nono/binary';
import { getWrapperBinDir } from './paths';
import { probeGh } from './github/client';
import { getLogger } from './logger';
import { isProtected, withoutProtected } from './protectedPaths';
import { userEnvLoaded } from './userEnv';

const execFileAsync = promisify(execFile);

const healthLog = getLogger().scope('health');

/** Each named agent, by id, is whether its command is on PATH. */
export interface HealthStatus extends Record<NamedAgentId, boolean> {
  git: boolean;
  nono: boolean;
  gitVersion?: string;
  /** `gh` is on PATH. The GitHub panel needs it; nothing else does. */
  gh: boolean;
  /** False when gh is installed but too old for the flags this app passes. */
  ghVersionOk: boolean;
  ghVersion?: string;
}

let cached: HealthStatus | null = null;
/** The PATH `cached` was found on: what a later read of the shell changes, it is found again on. */
let cachedOn: string | undefined;

async function detectGit(): Promise<{ ok: boolean; version?: string }> {
  try {
    const { stdout } = await execFileAsync('git', ['--version']);
    const match = /git version (\S+)/.exec(stdout);
    return { ok: true, version: match?.[1] };
  } catch {
    return { ok: false };
  }
}

/**
 * A PATH with the Ouijit wrapper directory taken out of it.
 *
 * `which codex` finds `~/.config/Ouijit/bin/codex` whether or not codex is
 * installed: that file is ours, a shell script that goes looking for the real
 * binary and only fails once it is run. Probing through it reports every
 * agent present on a machine that has none of them.
 */
export function withoutWrapperDir(pathValue: string, wrapperDir: string): string {
  return pathValue
    .split(path.delimiter)
    .filter((dir) => dir && path.resolve(dir) !== path.resolve(wrapperDir))
    .join(path.delimiter);
}

/** Whether the real binary — not our wrapper for it — is on PATH, or could be in a directory macOS guards. */
async function detectAgent(binary: string): Promise<boolean> {
  const pathValue = withoutWrapperDir(process.env.PATH ?? '', getWrapperBinDir());
  try {
    await execFileAsync('which', [binary], { env: { ...process.env, PATH: withoutProtected(pathValue) } });
    return true;
  } catch {
    return pathValue.split(path.delimiter).some(isProtected);
  }
}

async function detectAgents(): Promise<Record<NamedAgentId, boolean>> {
  const found = await Promise.all(
    NAMED_AGENT_IDS.map(async (id) => [id, await detectAgent(NAMED_AGENTS[id].command)] as const),
  );
  return Object.fromEntries(found) as Record<NamedAgentId, boolean>;
}

export async function checkHealth(): Promise<HealthStatus> {
  await userEnvLoaded();
  const on = process.env.PATH;
  const [git, agents, nono, gh] = await Promise.all([detectGit(), detectAgents(), isNonoInstalled(), probeGh()]);
  cached = {
    git: git.ok,
    ...agents,
    nono,
    gitVersion: git.version,
    gh: gh.installed,
    ghVersionOk: gh.versionOk,
    ghVersion: gh.version,
  };
  cachedOn = on;
  healthLog.info('health probe', {
    git: cached.git,
    ...agents,
    nono: cached.nono,
    gitVersion: cached.gitVersion,
    gh: cached.gh,
    ghVersion: cached.ghVersion,
  });
  return cached;
}

export function getCachedHealth(): HealthStatus | null {
  return cached;
}

export async function refreshHealth(): Promise<HealthStatus> {
  return checkHealth();
}

export async function currentHealth(): Promise<HealthStatus> {
  await userEnvLoaded();
  return cached && cachedOn === process.env.PATH ? cached : await checkHealth();
}
