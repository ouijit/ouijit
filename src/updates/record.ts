/**
 * `install.json`, where the install script lists what it makes, and the locks
 * it and the app take in the same folder. An entry goes on the record before
 * the thing exists, and nothing off the record is replaced or deleted.
 *
 * `website/public/install.sh` reads the file a line at a time: it has to stay
 * as `JSON.stringify` indents it by two spaces.
 */

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { IDENTITY } from '../appIdentities.mjs';

const RECORD = 'install.json';
const CHECKED = '.checked';

export interface InstallRecord {
  schema: 1;
  app: string;
  versions: string[];
  staging: string[];
}

export function readRecord(root: string): InstallRecord | null {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(root, RECORD), 'utf8')) as InstallRecord;
    return record.schema === 1 && record.app === IDENTITY.slug ? record : null;
  } catch {
    return null;
  }
}

/** The names of folders on the record, and nothing that would lead out of the one they are in. */
export function recordedNames(root: string, list: 'versions' | 'staging'): string[] {
  const names = readRecord(root)?.[list] ?? [];
  return names.filter((name) => name && name !== '.' && name === path.basename(name) && name !== '..');
}

function change(root: string, list: 'versions' | 'staging', to: (names: string[]) => string[]): void {
  const record = readRecord(root);
  if (!record) throw new Error(`${path.join(root, RECORD)} cannot be read`);
  const file = path.join(root, RECORD);
  fs.writeFileSync(`${file}.new`, `${JSON.stringify({ ...record, [list]: to(record[list] ?? []) }, null, 2)}\n`);
  fs.renameSync(`${file}.new`, file);
}

/** With the install lock held, as for `forget`. */
export function remember(root: string, list: 'versions' | 'staging', name: string): void {
  change(root, list, (names) => [...names.filter((other) => other !== name), name]);
}

export function forget(root: string, list: 'versions' | 'staging', name: string): void {
  change(root, list, (names) => names.filter((other) => other !== name));
}

export function versionFolder(root: string, name: string): string {
  return path.join(root, 'versions', name);
}

/** On the record, and known to start here. */
export function isChecked(root: string, name: string): boolean {
  return recordedNames(root, 'versions').includes(name) && fs.existsSync(path.join(versionFolder(root, name), CHECKED));
}

export function markChecked(root: string, name: string): void {
  fs.writeFileSync(path.join(versionFolder(root, name), CHECKED), '');
}

/** The folder in `versions/` that `current` names. */
export function currentFolder(root: string): string | null {
  try {
    return path.basename(fs.readlinkSync(path.join(root, 'current')));
  } catch {
    return null;
  }
}

/**
 * A lock file, which the kernel lets go of when it is closed or the process
 * ends. The file descriptor is not inherited by what the app starts.
 */
export class LockFile {
  private fd: number | null = null;

  constructor(readonly file: string) {}

  /** False, with whatever was held let go of, while another process holds one that excludes it, or if it can't be opened. */
  take(kind: 'shared' | 'alone', waitSeconds = 0): boolean {
    try {
      this.fd ??= fs.openSync(this.file, 'a+');
    } catch {
      return false;
    }
    const { status } = spawnSync(
      'flock',
      [kind === 'shared' ? '-s' : '-x', ...(waitSeconds ? ['-w', String(waitSeconds)] : ['-n']), '3'],
      { stdio: ['ignore', 'ignore', 'ignore', this.fd] },
    );
    if (status !== 0) this.release();
    return status === 0;
  }

  read(): string {
    return fs.readFileSync(this.file, 'utf8');
  }

  write(contents: string): void {
    fs.writeFileSync(this.file, contents);
  }

  release(): void {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
  }
}

/** The one an install or update holds from start to finish. */
export const installLock = (root: string) => new LockFile(path.join(root, '.lock'));
