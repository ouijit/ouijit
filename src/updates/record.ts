/**
 * `install.json`, where the install script lists what it makes, and the locks
 * it and the app take in the same folder. An entry goes on the record before
 * the thing exists, and nothing off the record is replaced or deleted.
 *
 * `website/public/install.sh` reads the file a line at a time: it has to stay
 * as `JSON.stringify` indents it by two spaces.
 */

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { IDENTITY } from '../appIdentities.mjs';

const RECORD = 'install.json';
const CHECKED = '.checked';
const MARKER = '.marker';

export const recordFile = (root: string) => path.join(root, RECORD);

export interface InstallRecord {
  schema: 1;
  app: string;
  versions: string[];
  staging: string[];
  temporary: string[];
  folders: string[];
  files: string[];
  startupFiles: string[];
}

const { slug } = IDENTITY;
const ABSOLUTE = String.raw`/[^\]["\\$\`%*?{}^\x00-\x1f\x7f]*`;
const STARTUP = String.raw`/(\.bashrc|\.zshrc|${slug}\.fish)`;
const PLACED = String.raw`/applications/${slug}\.desktop|/icons/hicolor/512x512/apps/${slug}\.png|/\.local/bin/${slug}`;

/** What an entry of each list can be, in the order they are written. As `entry_pattern` in the script has it. */
const ENTRIES = {
  versions: String.raw`\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?(\+\d+)?`,
  staging: String.raw`[0-9a-f]{32}  \.staging-[0-9A-Za-z]+`,
  temporary: String.raw`${ABSOLUTE}\.${slug}-[0-9A-Za-z]{6}`,
  folders: ABSOLUTE,
  files: `[0-9a-f]{64}  (${ABSOLUTE})?(${PLACED}|${STARTUP})`,
  startupFiles: `(${ABSOLUTE})?${STARTUP}`,
};
type List = keyof typeof ENTRIES;
const LISTS = Object.keys(ENTRIES) as List[];

function isWhole(record: InstallRecord): boolean {
  return (
    Object.keys(record).join() === ['schema', 'app', ...LISTS].join() &&
    record.schema === 1 &&
    record.app === slug &&
    LISTS.every((list) => {
      const pattern = new RegExp(`^${ENTRIES[list]}$`);
      const entries: unknown = record[list];
      return Array.isArray(entries) && entries.every((entry) => typeof entry === 'string' && pattern.test(entry));
    })
  );
}

/** Whether something other than `kind` is there. A link is never followed, as it can lead out of the install. */
function isOther(file: string, kind: 'folder' | 'file' | 'link'): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  return !(kind === 'folder' ? stat.isDirectory() : kind === 'file' ? stat.isFile() : stat.isSymbolicLink());
}

/** A staging entry is the marker in the folder, then its name. */
function stagingOf(entry: string): { marker: string; name: string } {
  const [marker, name] = entry.split('  ');
  return { marker, name };
}

function isIntact(root: string, record: InstallRecord): boolean {
  const inRoot = (name: string) => path.join(root, name);
  return !(
    [RECORD, `${RECORD}.new`, '.lock', '.starting', '.open'].some((name) => isOther(inRoot(name), 'file')) ||
    ['versions', ...record.staging.map((entry) => stagingOf(entry).name)].some((name) =>
      isOther(inRoot(name), 'folder'),
    ) ||
    record.versions.some((name) => isOther(versionFolder(root, name), 'folder')) ||
    isOther(inRoot('current'), 'link')
  );
}

/**
 * The record, or null unless all of it is as the script or the app writes it
 * and the folders it lists are where they were made: a part of a damaged one,
 * or of one that no longer fits what is there, is no ground to delete anything.
 */
export function readRecord(root: string): InstallRecord | null {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(root, RECORD), 'utf8')) as InstallRecord;
    return isWhole(record) && isIntact(root, record) ? record : null;
  } catch {
    return null;
  }
}

export function recordedNames(root: string, list: 'versions' | 'staging'): string[] {
  return readRecord(root)?.[list] ?? [];
}

function change(root: string, list: 'versions' | 'staging', to: (names: string[]) => string[]): void {
  const record = readRecord(root);
  if (!record) throw new Error(`${path.join(root, RECORD)} is not as it was written`);
  const file = path.join(root, RECORD);
  // Has the fingerprint of the last one that was going to be written, to know one that was cut off by.
  const lock = path.join(root, '.lock');
  if (fs.existsSync(`${file}.new`)) {
    if (fingerprint(fs.readFileSync(`${file}.new`)) !== fs.readFileSync(lock, 'utf8').trim())
      throw new Error(`${file}.new is in the way, and may not be Ouijit's`);
    fs.rmSync(`${file}.new`);
  }
  const contents = `${JSON.stringify({ ...record, [list]: to(record[list]) }, null, 2)}\n`;
  fs.writeFileSync(lock, `${fingerprint(contents)}\n`);
  fs.writeFileSync(`${file}.new`, contents, { flag: 'wx' });
  fs.renameSync(`${file}.new`, file);
}

const fingerprint = (contents: string | Buffer) => createHash('sha256').update(contents).digest('hex');

/** With the install lock held, as for `forget`. */
export function remember(root: string, list: 'versions' | 'staging', name: string): void {
  change(root, list, (names) => [...names.filter((other) => other !== name), name]);
}

export function forget(root: string, list: 'versions' | 'staging', name: string): void {
  change(root, list, (names) => names.filter((other) => other !== name));
}

/** Makes a folder for one update to work in. With the install lock held. */
export function makeStaging(root: string): string {
  const name = `.staging-${randomBytes(6).toString('hex')}`;
  const marker = randomBytes(16).toString('hex');
  remember(root, 'staging', `${marker}  ${name}`);
  fs.mkdirSync(path.join(root, name));
  fs.writeFileSync(path.join(root, name, MARKER), `${marker}\n`);
  return path.join(root, name);
}

/** Deletes what is on the record, and says which it left for not having its marker. */
export async function removeStaging(root: string): Promise<string[]> {
  const left: string[] = [];
  for (const entry of recordedNames(root, 'staging')) {
    // Read again for each one, as what is there can have been replaced meanwhile.
    if (!recordedNames(root, 'staging').includes(entry)) continue;
    const { marker, name } = stagingOf(entry);
    const folder = path.join(root, name);
    if (hasMarker(folder, marker)) {
      // The marker last, for the next run to know the rest by if this one is cut off.
      for (const inside of fs.readdirSync(folder).filter((file) => file !== MARKER))
        await fs.promises.rm(path.join(folder, inside), { recursive: true, force: true });
      await fs.promises.rm(folder, { recursive: true, force: true });
    } else if (fs.existsSync(folder)) left.push(folder);
    forget(root, 'staging', entry);
  }
  return left;
}

function hasMarker(folder: string, marker: string): boolean {
  const file = path.join(folder, MARKER);
  return !!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(file, 'utf8').trim() === marker;
}

export function versionFolder(root: string, name: string): string {
  return path.join(root, 'versions', name);
}

export function executableOf(root: string, name: string): string {
  return path.join(versionFolder(root, name), slug);
}

/** On the record, and with its executable there. */
export function canRun(root: string, name: string): boolean {
  if (!recordedNames(root, 'versions').includes(name)) return false;
  try {
    fs.accessSync(executableOf(root, name), fs.constants.X_OK);
    return fs.statSync(executableOf(root, name)).isFile();
  } catch {
    return false;
  }
}

/** Known to start here too. */
export function isChecked(root: string, name: string): boolean {
  return canRun(root, name) && fs.existsSync(path.join(versionFolder(root, name), CHECKED));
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

  /**
   * False, with whatever was held let go of, while another process holds one
   * that excludes it, or if it can't be opened or was deleted during the wait.
   */
  take(kind: 'shared' | 'alone', waitSeconds = 0): boolean {
    try {
      const { O_RDWR, O_APPEND, O_CREAT, O_NOFOLLOW } = fs.constants;
      this.fd ??= fs.openSync(this.file, O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW, 0o644);
    } catch {
      return false;
    }
    const { status } = spawnSync(
      'flock',
      [kind === 'shared' ? '-s' : '-x', ...(waitSeconds ? ['-w', String(waitSeconds)] : ['-n']), '3'],
      { stdio: ['ignore', 'ignore', 'ignore', this.fd] },
    );
    const there = fs.lstatSync(this.file, { throwIfNoEntry: false });
    const taken = status === 0 && there?.ino === fs.fstatSync(this.fd).ino;
    if (!taken) this.release();
    return taken;
  }

  get held(): boolean {
    return this.fd !== null;
  }

  read(): string {
    return fs.readFileSync(this.file, 'utf8');
  }

  write(contents: string): void {
    if (this.fd === null) throw new Error(`${this.file} is not locked`);
    fs.ftruncateSync(this.fd);
    fs.writeSync(this.fd, contents);
  }

  release(): void {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
  }
}

/** The one an install or update holds from start to finish. */
export const installLock = (root: string) => new LockFile(path.join(root, '.lock'));
