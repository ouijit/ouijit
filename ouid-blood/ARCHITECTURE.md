# ouid in blood: architecture

## Database

The server opens the same `<userData>/ouijit.db` today's ouid does, through
the system `libsqlite3` (`db.blood`, an `extern service` with handles as
`u64`). `Db.open_migrated(path)` opens it with today's connection settings
(WAL, foreign keys on, 5 s busy timeout, `synchronous = NORMAL`, 16 MB
cache), copies it to `backups/ouijit-v<N>.db` if this build adds migrations,
and runs the 30 migrations in `migrations.blood` with the same
`schema_migrations` bookkeeping. `node scripts/ouid-blood-schema-check.mjs`
proves the result matches `src/db/database.ts` from empty, from every older
version, and across the two servers in both directions.

One connection, opened once at startup and passed by reference: every call is
synchronous on the caller's thread, so a slice that touches the database does
it on the event loop, as today's server does.

A slice uses the database in one of two ways:

- Through a repo, one file per table group, each its own namespace that takes
  the `Db` first: `ouid.db.projects` (`db_projects.blood`),
  `ouid.db.settings` (global settings), `ouid.db.hooks` (a project's hooks,
  which is what today's "project settings" holds), `ouid.db.tasks`. Each
  mirrors the TypeScript repo of the same name in `src/db/repos/` and the
  `src/db/index.ts` helper over it (`ensure` a project before writing under
  it, idempotent `create`), and returns typed rows; `TaskRow.to_json()` is
  the `TaskMetadata` clients see.
- Directly, for a table with no repo yet: `db.query(sql, params)` returns
  `Vec<Row>` (`row.text("col")`, `row.int("col")`, `row.to_json()` for an
  object keyed by column name), `db.get` the first row, `db.run` a write's
  `{ changes, last_id }`, `db.exec` parameterless SQL. Parameters are
  `ouid.db.Sql` (`.Text`, `.Int`, `.Real`, `.Null`, `.Blob`;
  `Sql.from_json` takes a wire value). `db.transaction() { ... }?` commits
  the block or rolls it back on failure, nesting as a savepoint.

Every function that reaches the database `needs { ouid.db.Sqlite }`; the
program root provides it once (`provide { ouid.db.Sqlite } { ... }`). Errors
are `ouid.db.DbError { code, message }` with SQLite's code and message.

New repos for the remaining tables (`chat_*`, `automation_*`, `scripts`,
review and Linear drafts, diff notes, lenses and folds) follow the same
shape: port the TypeScript repo's SQL verbatim, so the two servers keep
writing rows the other can read.
