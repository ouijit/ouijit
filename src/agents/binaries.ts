import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { AgentClient } from './driver';
import { isProtected, protectedLast } from '../protectedPaths';

const execFileAsync = promisify(execFile);

function realpath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

/**
 * The agent's own binary, skipping the client's wrapper of the same name. A
 * chat driver takes status from the agent's protocol, so the wrapper's status
 * hooks would only report it twice. A `quiet` lookup, for a probe the user did
 * not ask for, does not look in directories macOS guards.
 */
export function resolveAgentBinary(
  name: string,
  client: AgentClient,
  { quiet = false, envPath = process.env.PATH ?? '' } = {},
): string | null {
  const wrapperDir = client.wrapperBinDir && realpath(client.wrapperBinDir());
  for (const dir of protectedLast(envPath).split(path.delimiter)) {
    if (!dir || (quiet && isProtected(dir)) || realpath(dir) === wrapperDir) continue;
    const candidate = path.join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

export function shellWord(text: string): string {
  return /^[\w./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`;
}

/** What a status command printed and how it exited, with no output for one that could not run. */
export async function runStatus(file: string, args: string[]): Promise<{ ok: boolean; out: string } | null> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { timeout: 10_000 });
    return { ok: true, out: `${stdout}${stderr}` };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: unknown };
    if (typeof failed.code !== 'number') return null;
    return { ok: false, out: `${failed.stdout ?? ''}${failed.stderr ?? ''}` };
  }
}

/** The first version-shaped token a binary prints, or undefined if it will not say. */
export async function binaryVersion(file: string, args = ['--version']): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(file, args, { timeout: 10_000 });
    return stdout.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0];
  } catch {
    return undefined;
  }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}
