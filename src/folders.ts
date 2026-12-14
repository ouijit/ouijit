import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getGlobalSetting, setGlobalSetting } from './db';
import { getProjectList } from './projectList';
import { protectedRootOf } from './protectedPaths';
import type { FolderListing } from './types';

const RECENT_KEY = 'folders:recent';
const RECENT_KEPT = 8;
const RECENT_SHOWN = 5;

/**
 * A folder named the way the folder browser names it, on this machine. `~`
 * is the home here; a remote caller's `ssh://host/~` arrives as `/~`.
 */
export function resolveFolder(input: string): string {
  const home = os.homedir();
  const plain = input.trim();
  const tilde = /^\/?~(\/.*)?$/.exec(plain);
  if (!plain || tilde) return path.join(home, tilde?.[1] ?? '');
  return path.resolve(home, plain);
}

/** The branch checked out in a git folder, or its commit when detached; undefined for a folder that isn't one. */
export function branchOf(dir: string): string | undefined {
  try {
    let gitDir = path.join(dir, '.git');
    if (fs.statSync(gitDir).isFile()) {
      const pointer = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8'))?.[1].trim();
      if (!pointer) return undefined;
      gitDir = path.resolve(dir, pointer);
    }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    return /^ref: refs\/heads\/(.+)$/.exec(head)?.[1] ?? head.slice(0, 7);
  } catch {
    return undefined;
  }
}

function isFolder(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

async function recentFolders(): Promise<string[]> {
  try {
    const stored = JSON.parse((await getGlobalSetting(RECENT_KEY)) || '[]') as unknown;
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export async function rememberFolder(dir: string): Promise<void> {
  const recent = [dir, ...(await recentFolders()).filter((item) => item !== dir)].slice(0, RECENT_KEPT);
  await setGlobalSetting(RECENT_KEY, JSON.stringify(recent));
}

export async function listFolder(input: string): Promise<FolderListing> {
  const dir = resolveFolder(input);
  const browsing = protectedRootOf(dir);
  const reachable = (folder: string) => {
    const root = protectedRootOf(folder);
    return !root || root === browsing;
  };
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.'))
    .map((entry) => ({ name: entry.name, path: path.join(dir, entry.name) }))
    .filter((entry) => isFolder(entry.path))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map((entry) => ({ ...entry, branch: reachable(entry.path) ? branchOf(entry.path) : undefined }));
  const projects = (await getProjectList()).map((project) => project.path);
  const recent = [...new Set([...(await recentFolders()), ...projects])]
    .map((folder) => (reachable(folder) ? { path: folder, branch: branchOf(folder) } : { path: folder }))
    .filter((folder) => !reachable(folder.path) || folder.branch !== undefined)
    .slice(0, RECENT_SHOWN);
  return { path: dir, home: os.homedir(), entries, recent };
}
