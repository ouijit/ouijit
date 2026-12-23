# ouid in blood: architecture

One thread, one `std.sys.Poll` queue (kqueue), every descriptor non-blocking.
`main.blood` claims `serving.pid`, opens the database, starts the API listener
and the socket, and hands a `State` to `server.blood`'s loop. Everything a
handler can do goes through `State` (`state.blood`).

## The build and test loop

```sh
sh scripts/build-ouid-blood.sh                 # dist-ouid-blood/ouid
sh scripts/score-ouid-blood.sh                 # the whole acceptance suite: passed/total
sh scripts/score-ouid-blood.sh acceptance/tasks/board.test.ts   # one file
cd ouid-blood && blood --db /tmp/t697/store-<you> test <file>.blood   # unit tests
```

Each agent uses a store of its own (`OUID_BLOOD_STORE`, or the default
`/tmp/t697/store-<worktree name>`). The score script builds the holder and the
TypeScript CLI into `resources/bin` if they are missing.

## A slice

A slice is one file, `namespace ouid.<name>`, filed under the owner name
`<name>`. `dispatch.blood` lists every slice once per hook; a new slice adds a
line to each function there and a field to `State` in `state.blood`. The
hooks a slice exposes:

| Hook | Called |
| --- | --- |
| `State.new()` | when ouid starts, before anything else |
| `invoke(st)`, `sends(st)` | once, for the call and send channels it owns; `hello.invoke`/`send` are these |
| `routes(st)` | once, its HTTP routes (`ouid.route("GET", "tasks/:number", "<owner>")`) |
| `start(mut st)` | after the database is open and the API listens, before the socket does |
| `call(mut st, c, channel, args) -> Reply` | a `call` on one of its channels |
| `send(mut st, channel, args)` | a `send` on one of its channels |
| `http(mut st, req) -> HttpReply` | a request on one of its routes |
| `timer(mut st, key)` | a timer it set came due |
| `child(mut st, key, event)` | output from, or the exit of, a child it started |
| `holds_restart(st) -> bool` | while draining: true holds a restart back |
| `stop(mut st, how)` | ouid is stopping: `restart`, `update`, `shutdown`, `signal` or `parent` |

Every hook that does anything `needs { ouid.Os }`: the host services, the
process calls, `ouid.Posix` and the database. A unit test provides them with
`provide { std.sys.Host, std.sys.ProcSys, std.os.Libc, ouid.Posix, ouid.db.Sqlite } { ... }`.
The checker only looks at code something reaches, so run `blood check` on the
whole package before committing.

### A call channel

Add the name to `invoke(st)` and answer it in `call`:

- `.Done { value }` replies `{"id","ok":value}`; `.Failed { message }` replies
  `{"id","error":message}`.
- `.Later` replies nothing now: keep `c` (a `Call`) in your state and answer
  it from a timer, a child's event or another call with
  `st.answer(c, .Done { value })`. A reply reaches the client only if its
  connection is still the same one.
- Arguments: `ouid.arg(args, i)`, `ouid.arg_str`, `ouid.arg_bool`; an
  omitted one (`{"$undefined":1}`) reads as `Null`. Bytes arrive as
  `{"$bytes": base64}`: `ouid.bytes_of(v)`, and go out as
  `ouid.bytes_value(bytes)`.
- Building values: `ouid.text`, `ouid.number`, `ouid.int`, `ouid.flag`,
  `ouid.list`, `ouid.texts`, `ouid.object1`, or `std.json.object()` with
  `.push(key, value)` and `.finish()`. Reading: `ouid.field`, `field_str`,
  `field_u64`, `field_bool`.

Request ids (`rid`) are handled for you: a retried call is answered with the
first run's reply, and once ouid is stopping, calls go unanswered.

### An HTTP route

Add `ouid.route(method, pattern, owner)` to `routes(st)`. The pattern is the
path after `/api/` (`tasks/:number/status`); one starting with `/` matches the
whole path instead and gets no token check (the hook endpoint), and its body as
the raw text, a JSON string. The core
answers 401 `{"error":"Unauthorized"}` for a missing or unknown token, 404
`{"error":"No route for GET /api/x"}`, and 400 `{"error":"Invalid JSON body"}`.
`http` gets a `Request`: `method`, `path`, `segments`, `route` (the pattern
matched), `req.param("number")`, `req.query_value("project")`, `headers`,
`body` (a JSON object, `{}` when empty) and `auth` (`session`, `host`). It
answers `ouid.data(value)` (200 `{"data": value}`), `ouid.http_error(status,
message)`, any `.Respond { status, body }`, or `.Later` and then
`st.respond(req.call, status, body)`. Deciding what a sandboxed token may
reach is the route's business, as in `src/api/router.ts`.

Tokens: `st.tokens.issue_host(session)` (replaces that session's host token),
`issue_command(session)`, `revoke(session)`, `revoke_command(session, token)`.

### State

Fields go in your slice's `State` struct; `st.<name>` reaches it. The shared
fields: `st.db`, `st.paths` (`user_data`, `worktrees`, `resources`,
`app_resources`, `ouid_dir`, `socket`), `st.args`, `st.e2e` (`OUIJIT_E2E=1`),
`st.api_port`, `st.version`, `st.id`, `st.host`, `st.pid`. Log with
`st.info(msg, meta)` / `st.warn` into `<ouid dir>/ouid.log`.

### A push

`st.push("channel", [arg, ...])` goes to every socket client.

### A timer

`st.after(ms, "<owner>", key)` calls your `timer(st, key)` once, after `ms`;
`st.cancel_timer("<owner>", key)` drops it. Repeat by setting it again.

### A child process

- Short, to its end, blocking the loop (git and the like):
  `ouid.run(argv, cwd, env, stdin) -> RunResult { code, stdout, stderr }`;
  `env` `.None` inherits ouid's environment, `code` is `-1` for a signal.
- Long-running, on the loop: `st.start_child("<owner>", key, argv, cwd, env)`
  answers an id; `env` is the whole environment as `KEY=VALUE` entries
  (`std.sys.inherited_env()` for ouid's own). Its output arrives as
  `child(st, key, .Output { stream, bytes })` and its end as
  `.Exited { code, signal }`, after the output. `st.write_child(id, bytes)`,
  `st.end_child_input(id)` (closes stdin once what was written has gone),
  `st.signal_child(id, sig)` (the child's whole process group).

### Stopping

`st.stop(code, reason, how)` ends the loop after this pass; queued replies
get a second to go out. `ouid:restart` and `ouid:stop-for-update` wait until
no slice's `holds_restart` is true.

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

## Never the real HOME

No run of the server, the holder or the CLI may touch the real user's HOME or
app data. `scripts/ouid-blood-run.sh` runs anything in a world of its own
under a temp folder, as the acceptance suite does. A development build carries
`dev-temp-home-only` beside it (`scripts/build-ouid-blood.sh` writes it) and
refuses to start with HOME outside a temp folder (`guard.blood`).
