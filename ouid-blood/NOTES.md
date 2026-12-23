# ouid in blood: notes

Toolchain: blood built from source at anomalyco/blood commit
`9c9534d10484910097e3a87bce6b9f9b032e88c0`, bootstrapped with the v0.0.19
seed whose SHA-256 is pinned in that commit's `.github/release/seed.json`.
Installed under `~/.local/t697/blood`; `source ~/.local/t697/env.sh` sets it up
offline, with Blood's own packages read from the local clone at that commit.

Apple silicon only. Not covered: Intel Macs, Linux machines, and remote
holders on them: a machine reached over ssh must be an Apple silicon Mac, and
any other is shown as `unsupported` (`Linux x86_64 is not one Ouijit runs
on`). MC1-6 in `acceptance/server/machineContainers.test.ts` drive Linux
boxes in Docker and skip here; MM1-11 run their "remote" as this Mac under a
fake ssh and another HOME, so they still judge the Blood server on both ends.

## Machines

What another machine is given (`machines_dial.blood`): `~/.ouijit/ouid/ouid`,
this very binary; `bin/ouijit-holder`, `bin/ouijit` and `bin/nono` from the
`bin` beside it (an install) or the checkout's `resources/bin`; and the
stamps `version`, `runtime` and
`generation`. They go over as one `tar | ssh`, staged as symlinks for
`tar -h`. Claude chats there need the Node helper (BOUNDARY.md, "On another
machine"), so `claude-helper.mjs` goes too. A machine with a `node` of 22 or
newer runs it with that one; one without gets the pinned Node for its system,
fetched and checked once into `runtimes/` here. `runtime` is that Node's path,
or `shipped`. The Node version is `src/ouid/nodeRuntime.json`'s, copied beside
the binary by the build.

The server reads its version from the `version` file beside it, `dev` when
there is none, as `ouid.cjs` does; a packaged build has to write one. With no
`--user-data` it keeps its data in `~/.ouijit/data`, as `ouid.cjs` does there.
`ouid --bridge` starts it detached (its own session, output in
`<userData>/ouid.out.log`, none of the bridge's descriptors) and joins stdin
and stdout to its socket. Uninstalling ends `$HOME/.ouijit/ouid/[o]uid`,
which also matches an older install's `ouid.cjs`.

Core hooks (one call each): `server.blood` asks `ouid.machines.route_call`,
`route_send` and `route_http` before a slice gets a call, send or API request,
and `State.respond` hands a response with no client (`fd < 0`, a forwarded
`ouid:api` request) to `ouid.machines.answer_api`. With no machine tracked,
each returns at once.

A terminal's `SSH_AUTH_SOCK` is `<ouid dir>/agent.sock` once any connection
has brought an agent (`terminals_env.blood` asks
`ouid.machines.session_agent_socket`), and so is a clone's there. An ouid
knows it is on another machine by running from `~/.ouijit/ouid/`.

A sandboxed caller is held to its CLI access here (`ouid.hooks.allows`)
before its call goes to a machine; the machine serves it as `Auth.forwarded`,
at Whole board but still sandboxed, and opens no terminal or chat for it.
Follows reads a task or chat on a machine with a forwarded GET
(`follows_remote.blood`), answered later, and keeps what came back so news can
name it.

## Linear

`linear.blood` and `linear_*.blood`. Requests to Linear are `curl` children
on the loop, the whole request (key included) handed over on stdin as a
`--config`, so the key is in no argv. The key is read as `ouid.cjs` reads it
on a Mac: the Keychain item `Ouijit` / `linear:credential[:<project>]@<first
8 hex of sha256(userData)>`, through Security.framework with interaction
turned off, so it never prompts; then `LINEAR_API_KEY`; then, without
`--local` and while a socket client is connected, the relay. The
Security/CoreFoundation externs sit on `ouid.Posix` (see Gaps). A remote's
`linear:relay` push is sent here with this machine's key and answered with
`linear:relay-answer`; with no key here it answers the same 401 as today's.
Only MM1 (`linear:connection` on the remote) judges any of it; the rest
(scope, issues, search, comment, move, drafts, links, task from issue, the
six `/api/linear/issues…` routes, legacy-key handover) follows `service.ts`
and is unit-tested in `linear_tests.blood` without network or Keychain.

## Gaps

Language or library gaps that block tests, each with its workaround or the wall.

| Gap | Blocks | Workaround or wall |
| --- | ------ | ------------------ |
| A pointer-typed `extern service` argument (`std.ffi.Ptr`, `MutPtr`) traps on NULL before the call | Passing SQLite its NULLs (no VFS, no callback, no tail) | Every SQLite handle and pointer crosses as `u64`; C strings and blobs are copied out with libc's `strlen` and `memcpy`, bound as externs, so no `std.Unsafe` is needed |
| Only the package's `entry` is a program root that may `provide` services | A second binary (`ouid.db_migrate.main`, for the schema check) in the same package | Its own package under `tools/db-migrate`, and a path dependency needs a workspace: `workspace.blood` lists `.` and `tools/db-migrate`; `blood check`, `test` and `build` at the root still work |
| No variadic FFI calls | `sqlite3_db_config` to turn off double-quoted string literals, as better-sqlite3's build (`SQLITE_DQS=0`) does | Left on: only SQL that misuses double quotes behaves differently, and none of ours does. A two-line C shim in `c_sources` would close it |
| `posix_spawnp` returns its error as the result, but `ProcSys.spawn_attrs` is bound `fails { std.os.Errno }`, so a failed spawn reads as success with pid 0 | A holder that is not found looked like one that exited at once | `terminals_holder.blood` checks the result itself, and so does `proc.spawn` |
| No way for a slice to have the loop watch a socket it connected | Holder sockets | The socket is filed as a child's stdout (`st.children`), with a pid that `waitpid` answers at once for holders another ouid started; its hang-up arrives as `child(.Exited)` |
| `std.os.args()` leaves out argv[0], and `dbg` prints nothing in a release build | Finding the holder beside ouid's executable | `std.os.self_path()` |
| The checker sees only code something reaches: an uncalled `pub fn` can hold a type error until its first caller appears | Nothing, once known; it bit `State.push` | Run `blood check` on the whole package before committing, not only `build` |
| std's piped child (`std.sys.IoChild`) is linear and keeps its descriptors private, so its pipes cannot join ouid's poll queue | Children on the event loop (chats' agents, hooks) | `proc.blood` spawns through the public `std.sys.ProcSys` (`posix_spawnp`, `pipe`, `waitpid`) and watches raw descriptors; `ouid.run` uses `IoChild` for short blocking commands |
| `std.sys.Signals` makes the watched signals `SIG_IGN` on Darwin, and a child inherits that | Children ignoring SIGTERM/SIGINT/SIGHUP | `spawn` resets them with `posix_spawnattr_setsigdefault` |
| Closures are second-class: no table of handler functions | A dispatch registry | Slices are filed by owner name; `dispatch.blood` has one line per slice per hook |
| An `extern service` cannot take `str` | Plain libc calls like `chmod` | `std.ffi.CStr.from_str` inside `provide { std.mem.Arena }` |
| No image decoder in std (no PNG/JPEG decode, crop or scale) | Squaring a project's image (WI1-3) | None needed: today's ouid hands squaring to the window too (`project-icon:square`); ouid reads PNG/JPEG headers and EXIF itself and checks the square's edge alpha by inflating its IDAT with `std.compress.deflate` |
| A closure cannot be kept, so a request to the window cannot carry its continuation | Window round trips (`cli:*-op`), approved asks | `window_bridge.blood`'s `Then` enum names each continuation; another slice uses `Then.Slice { owner, key }`, which fires its `timer(owner, key)` and hands over the answer with `ouid.window.take_answer` |
| A `match` on a temporary with a nested enum pattern (`.Ok(.Some(n))`) binds a view, so `.Err(e) => return e` is refused (`view_escapes`) | Nothing | Flatten the result type or bind it first |
| No Unicode normalization (NFKD) in std | An automation named with accented letters (`Café` → `cafe`) gets the same id as today's | Its letters outside ASCII become `-`, so `Café` is `caf`; no test names one. A port of the NFKD decomposition tables would close it |
| Only a program root (`main`, a `test`) may `provide` an `extern service`, and the `Os` bundle is spelled out in every test's `provide` | A slice binding its own C calls (the Keychain, for the Linear key) without touching every test file | The Security/CoreFoundation externs are added to `ouid.Posix`, which `Os` and every test already provide; their wrappers live in `linear_keychain.blood` |
| No network-interface listing (`getifaddrs`) in std | An automation URL on the tailnet (`--listen tailnet`) | Only `127.0.0.1` listens; a tailnet address reads `no-tailnet`. Two externs (`getifaddrs`, `freeifaddrs`) and walking the C list would close it |
| `std.sys.Fs.write` and `std.sys.write_text` fsync every file they write | Startup: hooks' wrapper files and the shell integration took 200–500 ms before hello | `std.sys.Fs.write_atomic` (no fsync), as Node's `writeFileSync` |
| `std.sys.Fs.stat` reports a symlink as the link, not what it points to | Finding a symlinked `nono` or `ouijit` in resources (the suite links them), so the CLI wrapper went missing | `ouid.hooks.link_target` follows the chain with `read_link` before `stat` |
| `str.push_byte` traps on a byte outside ASCII | Building text byte by byte (titles, ANSI stripping) | Build by character with `std.text.push_char` over `str.chars()` |
| `a ?? b` does not type-check when `b` is itself an `Option` | Falling back between two optional fields | A small `match` |
| `std.sys.Stat` has no owner uid, and std has no `lstat` | Program resume checks its state is the user's own | Mode bits only (`0o077` clear), and a symlink is refused through `read_link` |
| Closures cannot be stored, so a TypeScript promise a chat waits on cannot be kept | Every chat call that waits on its agent's launch or reply (start, prompt, interrupt, set-model, long polls, opening through the window) | Each wait is a case of an enum (`Pending`, `Answer`, `Opening`, `Poller`, `HelperCall`) settled by the event that ends it; a session is taken out of its map while it is worked on and put back after |
| No `realpath` in `std.sys.Fs` | `refuseRealAgentInTests`'s path check | The agent's path and `$TMPDIR` are compared as given; both are unresolved `/var/folders` paths on macOS, so the check holds there |
| The Claude Agent SDK is a Node library with no wire protocol of its own | Claude chats, real and recorded (backgroundStatus, chatAuthority, remoteClient, steering) | A Node helper runs the existing driver; BOUNDARY.md lists what crosses |
| `std.json.Value.from_f64` writes a whole number as serde_json does (`1.0`), where `JSON.stringify` writes `1` | Byte-identical analysis replies (shares, degrees, scores) | `ouid.analysis.num` sends a whole `f64` as an integer; clients parse both the same, so only a byte-for-byte diff could tell |

## Measurements

`node scripts/measure-ouid.mjs <ouid>`, on an M-series Mac. Today's TypeScript
ouid (`dist-ouid/ouid.cjs` on Node 22.23.2) at the start of this work:

| | TypeScript ouid | Blood ouid, core only (aded2b94) | Blood ouid, every slice but chats (272dc021) | Blood ouid, all slices (chats in) | Blood ouid, suite at 59e9e2a6 (b3c3e08c) |
| --- | --- | --- | --- | --- | --- |
| Size | 2.9 MB bundle + 108 MB Node; installed server 139 MB (Ouijit Server.app 112 MB, ouid.cjs 3.1 MB, node_modules 24 MB) | 0.80 MB, one binary (holder and CLI unchanged) | 3.25 MB (links Security.framework for the Linear key) | 3.77 MB, plus a Node helper only while a Claude chat runs | 4.73 MB, plus a Node helper only while a Claude chat runs |
| Startup to hello | 211 ms | 58 ms | 44 ms (listens first; calls held until every slice has started) | 44 ms | 42 ms (48 ms to the first get-projects answer) |
| Idle RSS | 104.5 MB | 4.2 MB | 10.5 MB | 10.6 MB | 10.9 MB |
| Loaded RSS (200 tasks, 8 terminals × 2 MB, 500 board reads) | 133.4 MB peak | not yet (no tasks or terminals) | 12.4 MB peak (ouid alone; holders are separate processes in both) | 12.5 MB peak | 13.1 MB peak |
| Acceptance suite | 100 passed, 1 failed, 6 skipped of 107 | 2 passed of 107 | 65 passed of 112 (5 tests added by slices, each passing against TypeScript first; most of the 31 failures wait on chats) | 92 passed, 15 failed, 6 skipped of 113 | 150 passed, 6 skipped of 156 (the skips are the Linux container tests); today's server passed 149 of 155 before the clone test joined the suite |
