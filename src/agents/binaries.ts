import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type { AgentClient } from './driver';

const execFileAsync = promisify(execFile);

let guarded: (dir: string) => boolean = () => false;

/** Directories the host's OS asks the user about before they are read: looked in last, and never by a probe. */
export function guardDirectories(isGuarded: (dir: string) => boolean): void {
  guarded = isGuarded;
}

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
 * hooks would only report it twice.
 */
export function resolveAgentBinary(
  name: string,
  client: AgentClient,
  { envPath = process.env.PATH ?? '' } = {},
): string | null {
  const dirs = envPath.split(path.delimiter);
  const found = findIn([...dirs.filter((dir) => !guarded(dir)), ...dirs.filter(guarded)], name, client);
  if (found && guarded(path.dirname(found))) launchedFromGuarded.set(name, found);
  return found;
}

const launchedFromGuarded = new Map<string, string>();

export const UNSEEN = Symbol('unseen');

/**
 * The binary for a probe the user did not ask for, which looks in no guarded
 * directory: one a launch already found there is taken as it is, and
 * `UNSEEN` is an agent that can only be in one, left for the launch to find.
 */
export function probeAgentBinary(
  name: string,
  client: AgentClient,
  { envPath = process.env.PATH ?? '' } = {},
): string | typeof UNSEEN | null {
  const dirs = envPath.split(path.delimiter).filter(Boolean);
  const found = findIn(
    dirs.filter((dir) => !guarded(dir)),
    name,
    client,
  );
  if (found) return found;
  const launched = launchedFromGuarded.get(name);
  if (launched && dirs.includes(path.dirname(launched))) return launched;
  return dirs.some(guarded) ? UNSEEN : null;
}

function findIn(dirs: string[], name: string, client: AgentClient): string | null {
  const wrapperDir = client.wrapperBinDir && realpath(client.wrapperBinDir());
  for (const dir of dirs) {
    if (!dir || realpath(dir) === wrapperDir) continue;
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
