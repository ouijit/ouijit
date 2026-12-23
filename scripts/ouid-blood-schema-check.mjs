#!/usr/bin/env node
// Checks that ouid-blood's database layer makes the same database as today's
// ouid (src/db/database.ts): the same sqlite_master and migration bookkeeping
// from empty and from each older schema, and nothing to do on a database the
// other one made.
//
//   node scripts/ouid-blood-schema-check.mjs
//
// Builds ouid-blood's `ouid.db_migrate.main` with `blood` from PATH, or uses
// OUID_DB_MIGRATE if it names a built one.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'ouid-blood-schema-'));

async function loadBundle(contents) {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: repoRoot, loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['better-sqlite3'],
    write: false,
    logLevel: 'silent',
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(module, module.exports, require);
  return module.exports;
}

const migrationFiles = readdirSync(join(repoRoot, 'src', 'db', 'migrations'))
  .filter((f) => /^\d{3}-.*\.ts$/.test(f))
  .sort();

const ts = await loadBundle(`
  export { initDatabase, closeDatabase } from './src/db/database';
  ${migrationFiles.map((f, i) => `import { up as m${i} } from './src/db/migrations/${f.replace(/\.ts$/, '')}';`).join('\n')}
  export const migrations = [${migrationFiles.map((_, i) => `m${i}`).join(', ')}];
`);

function migrateWithTs(path) {
  ts.initDatabase(path);
  ts.closeDatabase();
}

/** A database as a release that stopped at `version` left it, with a few projects. */
function olderDatabase(path, version) {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`);
  for (let v = 1; v <= version; v++) {
    db.transaction(() => {
      ts.migrations[v - 1](db);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(v);
    })();
  }
  const columns = db.prepare("SELECT name FROM pragma_table_info('projects')").all().map((c) => c.name);
  for (const [path, name, order] of [
    ['/p/zeta', 'zeta', 0],
    ['/p/Alpha', 'Alpha', 1],
    ['/p/beta', 'beta', 0],
  ]) {
    if (columns.includes('sort_order')) {
      db.prepare('INSERT INTO projects (path, name, sort_order) VALUES (?, ?, ?)').run(path, name, order);
    } else {
      db.prepare('INSERT INTO projects (path, name) VALUES (?, ?)').run(path, name);
    }
  }
  db.close();
}

function bloodMigrator() {
  if (process.env.OUID_DB_MIGRATE) return process.env.OUID_DB_MIGRATE;
  const out = join(work, 'ouid-db-migrate');
  execFileSync('blood', ['build', 'ouid.db_migrate.main', '-o', out], {
    cwd: join(repoRoot, 'ouid-blood'),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return out;
}

const migrator = bloodMigrator();

function migrateWithBlood(path) {
  execFileSync(migrator, [path], { stdio: 'inherit' });
}

function snapshot(path) {
  const db = new Database(path, { readonly: true });
  const result = {
    schema: db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all(),
    migrations: db.prepare('SELECT version, applied_at FROM schema_migrations ORDER BY version').all(),
    userVersion: db.pragma('user_version', { simple: true }),
    journalMode: db.pragma('journal_mode', { simple: true }),
    projects: db.prepare('SELECT * FROM projects ORDER BY path').all(),
  };
  db.close();
  const backups = join(dirname(path), 'backups');
  result.backups = existsSync(backups) ? readdirSync(backups).sort() : [];
  return result;
}

/** What two independent runs can't share: when each migration was applied. */
function comparable(snap) {
  return { ...snap, migrations: snap.migrations.map((m) => m.version) };
}

function freshDir(name) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  return join(dir, 'ouijit.db');
}

function copyDb(from, name) {
  const to = freshDir(name);
  copyFileSync(from, to);
  return to;
}

let failures = 0;
function check(label, got, want) {
  const ok = isDeepStrictEqual(got, want);
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) {
    console.log('  want:', JSON.stringify(want, null, 1).slice(0, 4000));
    console.log('  got: ', JSON.stringify(got, null, 1).slice(0, 4000));
  }
}

const fromTs = freshDir('ts');
migrateWithTs(fromTs);
const fromBlood = freshDir('blood');
migrateWithBlood(fromBlood);
check('an empty database migrates to the same schema and bookkeeping', comparable(snapshot(fromBlood)), comparable(snapshot(fromTs)));

const tsMade = copyDb(fromTs, 'ts-then-blood');
migrateWithBlood(tsMade);
check("blood changes nothing in a database today's ouid made", snapshot(tsMade), snapshot(fromTs));

const bloodMade = copyDb(fromBlood, 'blood-then-ts');
migrateWithTs(bloodMade);
check("today's ouid changes nothing in a database blood made", snapshot(bloodMade), snapshot(fromBlood));

for (let version = 1; version < migrationFiles.length; version++) {
  const older = freshDir(`v${version}`);
  olderDatabase(older, version);
  const byTs = copyDb(older, `v${version}-ts`);
  migrateWithTs(byTs);
  const byBlood = copyDb(older, `v${version}-blood`);
  migrateWithBlood(byBlood);
  check(
    `a database at version ${version} migrates the same, backup included`,
    comparable(snapshot(byBlood)),
    comparable(snapshot(byTs)),
  );
}

rmSync(work, { recursive: true, force: true });
console.log(failures ? `${failures} failed` : 'all equal');
process.exit(failures ? 1 : 0);
