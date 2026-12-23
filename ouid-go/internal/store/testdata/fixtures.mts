// Writes v<N>.db.gz (a database the TypeScript migrations left at version N, with
// rows in it) and v<N>.json (every row once TypeScript has migrated a copy to
// the latest version). Run from the repo root:
//   node --experimental-strip-types ouid-go/internal/store/testdata/fixtures.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import * as zlib from 'node:zlib';

const require = createRequire(path.resolve('package.json'));
const Database = require('better-sqlite3');
const dir = path.resolve('ouid-go/internal/store/testdata');
const files = fs.readdirSync('src/db/migrations').filter((f) => /^\d{3}-.*\.ts$/.test(f)).sort();
const ups = await Promise.all(files.map(async (f) => (await import(path.resolve('src/db/migrations', f))).up));

const seeds: Record<number, string> = {
  1: `
    INSERT INTO projects (path, name, added_at, icon_data_url) VALUES
      ('/p/zeta', 'zeta', '2024-01-01 00:00:00', 'data:x'), ('/p/alpha', 'Alpha', '2024-01-02 00:00:00', NULL),
      ('/p/mid', 'mid', '2024-01-03 00:00:00', NULL);
    INSERT INTO tasks (project_path, task_number, name, status, prompt, branch, worktree_path, sandboxed, sort_order, created_at)
      VALUES ('/p/alpha', 1, 'first', 'in_progress', 'do it', 'b1', '/w/1', 1, 0, '2024-02-01 00:00:00'),
             ('/p/zeta', 1, 'other', 'done', NULL, NULL, NULL, 0, 3, '2024-02-02 00:00:00');
    INSERT INTO project_counters VALUES ('/p/alpha', 2), ('/p/zeta', 2);
    INSERT INTO project_settings VALUES ('/p/alpha', 1, 4, 20);
    INSERT INTO hooks VALUES ('h1', '/p/alpha', 'start', 'Start', 'npm i', NULL),
      ('h2', '/p/alpha', 'cleanup', 'Clean', 'rm -rf x', 'tidy'), ('h3', '/p/zeta', 'sandbox-setup', 'S', 'x', NULL);`,
  2: `INSERT INTO hooks VALUES ('h4', '/p/zeta', 'review', 'Review', 'gh pr view', NULL);`,
  3: `INSERT INTO tags (name) VALUES ('ui'); INSERT INTO task_tags VALUES (1, 1);`,
  4: `INSERT INTO global_settings VALUES ('theme', 'dark'), ('lastSession:snapshot', '{"version":1,"terminals":[]}');`,
  6: `INSERT INTO scripts VALUES ('s1', '/p/alpha', 'dev', 'npm run dev', 0);`,
  8: `INSERT INTO tasks (project_path, task_number, name, parent_task_number, created_at) VALUES ('/p/alpha', 2, 'child', 1, '2024-03-01 00:00:00');`,
  14: `
    UPDATE tasks SET github_pr_number = 12 WHERE task_number = 1 AND project_path = '/p/alpha';
    INSERT INTO github_review_drafts (id, project_path, pr_number, path, line, body, created_at) VALUES ('d1', '/p/alpha', 12, 'a.ts', 3, 'nit', '2024-04-01 00:00:00');
    INSERT INTO diff_notes VALUES ('n1', '/w/1', 'a.ts', 3, NULL, 'RIGHT', 'x', 'why', '2024-04-01');`,
  15: `INSERT INTO diff_lenses (project_path, subject_key, pin, groups, created_at) VALUES ('/p/alpha', 'wt:/w/1', 'abc', '[]', '2024-04-02 00:00:00');`,
  16: `UPDATE tasks SET linear_issue_id = 'L1', linear_issue_identifier = 'ENG-1', suggested_branch = 'eng-1' WHERE id = 1;`,
  17: `INSERT INTO linear_comment_drafts VALUES ('c1', '/p/alpha', 'L1', 'hello', 'claude', '2024-04-03 00:00:00');`,
  18: `UPDATE hooks SET sandbox = 'nono' WHERE id = 'h1';`,
  20: `
    UPDATE tasks SET protected_refs = '["main"]' WHERE id = 1;
    INSERT INTO chat_sessions VALUES ('chat-1', '/p/alpha', 1, '/w/1', '/w/1', 'claude', 'as1', NULL, '{}', 2, '2024-05-01', '2024-05-02', 'main');
    INSERT INTO chat_nodes VALUES ('chat-1', 'n1', 0, '{"t":"hi"}'), ('chat-1', 'n2', 1, '{"t":"yo"}');
    INSERT INTO chat_subscriptions VALUES ('task:1', 'chat-1');`,
  21: `UPDATE tasks SET trashed_at = '2024-06-01', trashed_changes = 'diff' WHERE task_number = 1 AND project_path = '/p/zeta';`,
  23: `UPDATE tasks SET surface = 'chat' WHERE id = 1;`,
  24: `INSERT INTO diff_folds VALUES ('/w/1', 'f1', 'lens', 'a.ts', 'h');`,
  26: `UPDATE projects SET icon_image = 'img.png' WHERE path = '/p/mid';`,
  27: `
    INSERT INTO automation_state VALUES ('a1', 'hash', 1, 100, 101, 'boom', 200);
    INSERT INTO automation_runs VALUES ('r1', 'a1', 'chat-1', 0, 100, 110, 'reported', 'sum', '/r.md', 'nb', 'na', 120),
      ('r2', 'a1', NULL, 1, 200, NULL, 'failed', NULL, NULL, NULL, NULL, NULL);
    INSERT INTO automation_deliveries (automation_id, at, source, key, words, payload, status, run_id)
      VALUES ('a1', 100, 'cron', 'k', 'w', NULL, 'delivered', 'r1');`,
  29: `UPDATE automation_runs SET output = 'out', exit_code = 0 WHERE id = 'r1';`,
};

function migrate(db, from: number, to: number, seed: boolean) {
  for (let v = from + 1; v <= to; v++) {
    db.transaction(() => {
      ups[v - 1](db);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(v);
    })();
    if (seed && seeds[v]) db.exec(seeds[v]);
  }
}

function open(file: string) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return db;
}

function dump(db) {
  const out: Record<string, unknown[]> = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  for (const { name } of tables) {
    const rows = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all();
    out[name] = name === 'schema_migrations' ? rows.map((r) => r.version) : rows;
  }
  return out;
}

const schemaOf = (db) =>
  db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_autoindex%' ORDER BY name")
    .all();

for (const f of fs.readdirSync(dir)) if (/^v\d+\.(db\.gz|json)$/.test(f)) fs.rmSync(path.join(dir, f));
const latest = ups.length;
for (let n = 1; n < latest; n++) {
  const file = path.join(dir, `v${n}.db`);
  const db = open(file);
  migrate(db, 0, n, true);
  db.pragma('journal_mode = DELETE');
  db.exec('VACUUM');
  db.close();

  const copy = path.join(dir, `scratch.db`);
  fs.copyFileSync(file, copy);
  fs.writeFileSync(`${file}.gz`, zlib.gzipSync(fs.readFileSync(file), { level: 9 }));
  fs.rmSync(file);
  const migrated = open(copy);
  migrate(migrated, n, latest, false);
  fs.writeFileSync(path.join(dir, `v${n}.json`), JSON.stringify({ schema: schemaOf(migrated), rows: dump(migrated) }, null, 1) + '\n');
  migrated.close();
  for (const f of fs.readdirSync(dir)) if (f.startsWith('scratch.db')) fs.rmSync(path.join(dir, f));
}

const fresh = open(':memory:');
migrate(fresh, 0, latest, false);
fs.writeFileSync(path.join(dir, 'fresh.json'), JSON.stringify(schemaOf(fresh), null, 1) + '\n');
