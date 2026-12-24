import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CACHE = path.join(ROOT, 'node_modules', '.cache', 'check');

/** Not read by any of the tools. Everything else beside package.json is taken to be, so a new config file counts. */
const DOCUMENT = /\.(md|png)$|^LICENSE$|^\.DS_Store$/;

/** What decides how a file is checked, besides the file. A change to any of it starts over. */
function configFiles() {
  const root = fs.readdirSync(ROOT, { withFileTypes: true });
  return [
    ...root.filter((entry) => entry.isFile() && !DOCUMENT.test(entry.name)).map((entry) => entry.name),
    'node_modules/.package-lock.json',
    ...fs.readdirSync(path.join(ROOT, 'scripts', 'check')).map((name) => `scripts/check/${name}`),
  ];
}

export const hashOf = (content) => createHash('sha256').update(content).digest('base64url').slice(0, 22);

/** Changes whenever the file is written, even back to an earlier size and mtime, since ctime cannot be set. */
function stamp(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat ? `${stat.size} ${stat.mtimeMs} ${stat.ctimeMs} ${stat.ino}` : '';
}

export class Config {
  #stamps = '';
  #key = '';

  key() {
    const files = configFiles();
    const stamps = files.map((file) => `${file} ${stamp(path.join(ROOT, file))}`).join('\n');
    if (stamps !== this.#stamps) {
      const hash = createHash('sha256').update(process.version);
      for (const file of files) {
        const full = path.join(ROOT, file);
        hash.update(`\0${file}\0`).update(fs.existsSync(full) ? fs.readFileSync(full) : '');
      }
      this.#stamps = stamps;
      this.#key = hash.digest('base64url').slice(0, 22);
    }
    return this.#key;
  }
}

const JAVASCRIPT = /\.[mc]?jsx?$/;
/** A quoted relative path, without which a file imports nothing under src. */
const RELATIVE = /['"`]\.\.?['"`/]/;

/** `unread` is for JavaScript, which is not linted, so what one that names other files imports is not known. */
function read(file, full, stamp) {
  const content = fs.readFileSync(full);
  return { stamp, hash: hashOf(content), unread: JAVASCRIPT.test(file) && RELATIVE.test(content.toString()) };
}

/** Every file under src, by path from the root, re-read only when its stamp has moved. */
export class Sources {
  files;

  /** `files` is an earlier scan's, whose stamps still hold where nothing was written since. */
  constructor(files = new Map()) {
    this.files = files;
  }

  scan() {
    const seen = new Map();
    for (const entry of fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = `${entry.parentPath}${path.sep}${entry.name}`;
      const file = full.slice(ROOT.length + 1).replaceAll(path.sep, '/');
      // Stamped before it is read, so a write in between shows up on the next scan.
      const now = stamp(full);
      const before = this.files.get(file);
      seen.set(file, now && before?.stamp === now ? before : read(file, full, now));
    }
    this.files = seen;
    return seen;
  }
}

/** Whether nothing was written between two scans. */
export const unwritten = (before, after) =>
  before.size === after.size && [...before].every(([file, { stamp }]) => after.get(file)?.stamp === stamp);
