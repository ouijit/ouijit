/**
 * What each test file used the last few times it passed, and whether anything
 * of it has changed since. Only a pass is recorded; a failure drops the records
 * it contradicts, so a flaky file runs again until it passes on what is there.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const CACHE = path.join(ROOT, 'node_modules', '.cache', 'tests');
const HASHES = path.join(CACHE, 'hashes.json');
const FORMAT = 1;
const KEPT_PER_FILE = 6;
const KEPT_ENVIRONMENTS = 3;

const digest = (data) => createHash('sha1').update(data).digest('base64url').slice(0, 14);

const TOOLS = [
  'git',
  'zsh',
  'bash',
  'fish',
  'sh',
  'node',
  'nono',
  'which',
  'subl',
  'code',
  'xcrun',
  'dash',
  'curl',
  'tar',
  'xz',
  'flock',
  'script',
];
// Passed through to the tests, and able to change what they do.
const VARIABLES = [
  'CI',
  'SHELL',
  'TZ',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'NODE_OPTIONS',
  'RECORD_CASSETTES',
  'MACHINE_CONTAINERS',
  'TMPDIR',
];
const EVERY_TEST = [
  'package-lock.json',
  'package.json',
  'tsconfig.json',
  'vitest.config.ts',
  'node_modules/.package-lock.json',
  'scripts/build-cli.mjs',
  'scripts/build-holder.mjs',
  'scripts/build-ouid-payload.mjs',
  'scripts/build-ouid.mjs',
  'scripts/writeWhole.mjs',
  'src/ouid/cliExecutable.mjs',
  'src/ouid/nodeRuntime.json',
  'scripts/tests/builds.mjs',
  'scripts/tests/engine.mjs',
  'scripts/tests/keepable.mjs',
  'scripts/tests/noteChildUse.cjs',
  'scripts/tests/noteUse.cjs',
  'scripts/tests/records.mjs',
  'scripts/tests/trace.mjs',
  'scripts/tests/units.mjs',
  'scripts/tests/warmWorkers.mjs',
];

// As it was before vitest.config.ts changes PATH, which happens in the server but not in what asks it.
const startedWith = { ...process.env };

/** Whatever could change any test's outcome and no trace can see. */
export function environmentKey() {
  const parts = [FORMAT, process.version, process.platform, process.arch, os.release()];
  for (const name of VARIABLES) parts.push(`${name}=${startedWith[name] ?? ''}`);
  for (const file of EVERY_TEST) {
    const contents = fs.readFileSync(path.join(ROOT, file), { flag: 'r' });
    parts.push(file, digest(contents));
  }
  const patches = path.join(ROOT, 'patches');
  if (fs.existsSync(patches))
    for (const name of fs.readdirSync(patches).sort())
      parts.push(name, digest(fs.readFileSync(path.join(patches, name))));
  const folders = (startedWith.PATH ?? '').split(path.delimiter).filter((dir) => !dir.startsWith(ROOT));
  for (const tool of TOOLS) {
    for (const dir of folders) {
      const stat = fs.statSync(path.join(dir, tool), { throwIfNoEntry: false });
      if (!stat) continue;
      parts.push(path.join(dir, tool), stat.size, stat.mtimeMs);
      break;
    }
  }
  return digest(parts.join('\0'));
}

/** The repo's files by content, reading only those whose stat has changed since they were last read. */
export class Tree {
  constructor() {
    try {
      this.known = JSON.parse(fs.readFileSync(HASHES, 'utf8'));
    } catch {
      this.known = {};
    }
    this.now = new Map();
    this.listings = new Map();
    this.dirty = false;
  }

  /** Forgets what it saw, not what it has read. */
  refresh() {
    this.now.clear();
    this.listings.clear();
  }

  /** `kind` is `list` where the names in a directory were read, rather than only whether it is there. */
  signature(file, kind = 'file') {
    const key = kind === 'list' ? `${file}/` : file;
    let signature = this.now.get(key);
    if (signature === undefined) this.now.set(key, (signature = this.read(file, kind)));
    return signature;
  }

  read(file, kind) {
    const full = path.join(ROOT, file);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat) return 'absent';
    if (stat.isDirectory()) return kind === 'list' ? digest(this.names(file).join('\0')) : 'directory';
    if (!stat.isFile()) return 'other';
    const mark = `${stat.size}.${stat.mtimeMs}.${stat.ctimeMs}.${stat.ino}`;
    const known = this.known[file];
    if (known?.[0] === mark) return known[1];
    const hash = digest(fs.readFileSync(full));
    // Written within the clock's reach of now, a later write could leave the same stat.
    if (Date.now() - stat.mtimeMs > 50) {
      this.known[file] = [mark, hash];
      this.dirty = true;
    }
    return hash;
  }

  names(dir) {
    let names = this.listings.get(dir);
    if (!names) {
      try {
        names = fs.readdirSync(path.join(ROOT, dir)).sort();
      } catch {
        names = [];
      }
      this.listings.set(dir, names);
    }
    return names;
  }

  /** Files that an import of `file` without its extension would find instead of it. */
  shadows(file) {
    const { dir, name } = path.parse(file);
    const beside = (folder, stem) =>
      this.names(folder)
        .filter((other) => path.parse(other).name === stem || other === stem)
        .map((other) => path.join(folder, other))
        .filter((other) => other !== file);
    const found = beside(dir, name);
    if (name === 'index' && dir) found.push(...beside(path.dirname(dir), path.basename(dir)).filter((f) => f !== dir));
    return found.sort().join(' ');
  }

  save() {
    if (!this.dirty) return;
    write(HASHES, this.known);
    this.dirty = false;
  }
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}`;
  fs.writeFileSync(partial, JSON.stringify(value));
  fs.renameSync(partial, file);
}

/**
 * `modules` holds each version of each module once: its path, content hash,
 * shadows, and units where they are known. A record refers to them by index:
 * `{ modules: [[index, enteredBodies | null]], reads: [[path, kind, signature]] }`.
 */
function dropOldStores() {
  const written = (name) => fs.statSync(path.join(CACHE, name)).mtimeMs;
  const stores = fs.readdirSync(CACHE).filter((name) => /^records-.*\.json$/.test(name));
  stores.sort((a, b) => written(b) - written(a));
  for (const name of stores.slice(KEPT_ENVIRONMENTS)) fs.rmSync(path.join(CACHE, name), { force: true });
}

export class Records {
  constructor(environment) {
    this.store = path.join(CACHE, `records-${environment}.json`);
    try {
      const stored = JSON.parse(fs.readFileSync(this.store, 'utf8'));
      this.modules = stored.modules;
      this.files = stored.files;
    } catch {
      // None yet.
    }
    this.modules ??= [];
    this.files ??= {};
    this.index = new Map(this.modules.map(([file, hash, shadows], i) => [`${file} ${hash} ${shadows}`, i]));
    this.current = new Map();
  }

  /** Call when the tree may have changed. */
  refresh() {
    this.current.clear();
  }

  moduleIndex(file, hash, shadows, units) {
    const key = `${file} ${hash} ${shadows}`;
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.modules.push([file, hash, shadows, units]) - 1;
      this.index.set(key, i);
    }
    return i;
  }

  /** `same`, `changed`, or the module's units now where those can tell which tests it concerns. */
  compare(i, tree, unitsNow) {
    let answer = this.current.get(i);
    if (answer !== undefined) return answer;
    const [file, hash, shadows, units] = this.modules[i];
    const now = tree.signature(file);
    if (tree.shadows(file) !== shadows || now === 'absent') answer = 'changed';
    else if (now === hash) answer = 'same';
    else answer = (units && unitsNow?.(file)) || 'changed';
    this.current.set(i, answer);
    return answer;
  }

  /** Whether everything `record` used is as it was. */
  holds(record, tree, unitsNow, affects) {
    return (
      record.reads.every(([name, kind, signature]) => tree.signature(name, kind) === signature) &&
      record.modules.every(([i, entered]) => {
        const now = this.compare(i, tree, unitsNow);
        if (now === 'same') return true;
        return now !== 'changed' && entered !== null && !affects(this.modules[i][3], entered, now);
      })
    );
  }

  valid(file, ...now) {
    return !!this.files[file]?.some((record) => this.holds(record, ...now));
  }

  /** Why `file` has to run, for a person to read. */
  reason(file, tree, unitsNow, affects) {
    const record = this.files[file]?.[0];
    if (!record) return 'no pass recorded';
    const read = record.reads.find(([name, kind, signature]) => tree.signature(name, kind) !== signature);
    if (read) return read[0] || 'the repo';
    const used = record.modules.find(([i, entered]) => {
      const now = this.compare(i, tree, unitsNow);
      return now === 'changed' || (now !== 'same' && (entered === null || affects(this.modules[i][3], entered, now)));
    });
    return used ? this.modules[used[0]][0] : 'unknown';
  }

  passed(file, record) {
    const same = JSON.stringify(record);
    const others = (this.files[file] ?? []).filter((other) => JSON.stringify(other) !== same);
    this.files[file] = [record, ...others].slice(0, KEPT_PER_FILE);
  }

  failed(file, ...now) {
    this.files[file] = (this.files[file] ?? []).filter((record) => !this.holds(record, ...now));
  }

  save() {
    // Versions no record refers to any more are dropped, and the rest renumbered.
    const renumbered = new Map();
    const modules = [];
    const files = {};
    for (const [file, records] of Object.entries(this.files)) {
      if (!fs.existsSync(path.join(ROOT, file))) continue;
      files[file] = records.map((record) => ({
        reads: record.reads,
        modules: record.modules.map(([i, entered]) => {
          let now = renumbered.get(i);
          if (now === undefined) renumbered.set(i, (now = modules.push(this.modules[i]) - 1));
          return [now, entered];
        }),
      }));
    }
    write(this.store, { modules, files });
    dropOldStores();
    this.modules = modules;
    this.files = files;
    this.index = new Map(modules.map(([file, hash, shadows], i) => [`${file} ${hash} ${shadows}`, i]));
    this.current.clear();
  }
}

export function testFiles(tree) {
  const found = [];
  const visit = (dir) => {
    for (const name of tree.names(dir)) {
      if (/\.test\.tsx?$/.test(name)) found.push(`${dir}/${name}`);
      else if (!name.includes('.')) visit(`${dir}/${name}`);
    }
  };
  visit('src/__tests__');
  return found;
}
