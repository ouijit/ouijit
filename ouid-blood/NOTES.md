# ouid in blood: notes

Toolchain: blood built from source at anomalyco/blood commit
`9c9534d10484910097e3a87bce6b9f9b032e88c0`, bootstrapped with the v0.0.19
seed whose SHA-256 is pinned in that commit's `.github/release/seed.json`.
Installed under `~/.local/t697/blood`; `source ~/.local/t697/env.sh` sets it up
offline, with Blood's own packages read from the local clone at that commit.

Apple silicon only. Not covered: Intel Macs, Linux machines, and remote
holders (a remote machine runs today's TypeScript ouid or nothing).

## Gaps

Language or library gaps that block tests, each with its workaround or the wall.

| Gap | Blocks | Workaround or wall |
| --- | ------ | ------------------ |
| A pointer-typed `extern service` argument (`std.ffi.Ptr`, `MutPtr`) traps on NULL before the call | Passing SQLite its NULLs (no VFS, no callback, no tail) | Every SQLite handle and pointer crosses as `u64`; C strings and blobs are copied out with libc's `strlen` and `memcpy`, bound as externs, so no `std.Unsafe` is needed |
| Only the package's `entry` is a program root that may `provide` services | A second binary (`ouid.db_migrate.main`, for the schema check) in the same package | Its own package under `tools/db-migrate`, and a path dependency needs a workspace: `workspace.blood` lists `.` and `tools/db-migrate`; `blood check`, `test` and `build` at the root still work |
| No variadic FFI calls | `sqlite3_db_config` to turn off double-quoted string literals, as better-sqlite3's build (`SQLITE_DQS=0`) does | Left on: only SQL that misuses double quotes behaves differently, and none of ours does. A two-line C shim in `c_sources` would close it |
| The checker sees only code something reaches: an uncalled `pub fn` can hold a type error until its first caller appears | Nothing, once known; it bit `State.push` | Run `blood check` on the whole package before committing, not only `build` |
| std's piped child (`std.sys.IoChild`) is linear and keeps its descriptors private, so its pipes cannot join ouid's poll queue | Children on the event loop (chats' agents, hooks) | `proc.blood` spawns through the public `std.sys.ProcSys` (`posix_spawnp`, `pipe`, `waitpid`) and watches raw descriptors; `ouid.run` uses `IoChild` for short blocking commands |
| `std.sys.Signals` makes the watched signals `SIG_IGN` on Darwin, and a child inherits that | Children ignoring SIGTERM/SIGINT/SIGHUP | `spawn` resets them with `posix_spawnattr_setsigdefault` |
| Closures are second-class: no table of handler functions | A dispatch registry | Slices are filed by owner name; `dispatch.blood` has one line per slice per hook |
| An `extern service` cannot take `str` | Plain libc calls like `chmod` | `std.ffi.CStr.from_str` inside `provide { std.mem.Arena }` |
| No image decoder in std (no PNG/JPEG decode, crop or scale) | Squaring a project's image (WI1-3) | None needed: today's ouid hands squaring to the window too (`project-icon:square`); ouid reads PNG/JPEG headers and EXIF itself and checks the square's edge alpha by inflating its IDAT with `std.compress.deflate` |
| A closure cannot be kept, so a request to the window cannot carry its continuation | Window round trips (`cli:*-op`), approved asks | `window_bridge.blood`'s `Then` enum names each continuation; another slice uses `Then.Slice { owner, key }`, which fires its `timer(owner, key)` and hands over the answer with `ouid.window.take_answer` |
| A `match` on a temporary with a nested enum pattern (`.Ok(.Some(n))`) binds a view, so `.Err(e) => return e` is refused (`view_escapes`) | Nothing | Flatten the result type or bind it first |
| No Unicode normalization (NFKD) in std | An automation named with accented letters (`Café` → `cafe`) gets the same id as today's | Its letters outside ASCII become `-`, so `Café` is `caf`; no test names one. A port of the NFKD decomposition tables would close it |
| No network-interface listing (`getifaddrs`) in std | An automation URL on the tailnet (`--listen tailnet`) | Only `127.0.0.1` listens; a tailnet address reads `no-tailnet`. Two externs (`getifaddrs`, `freeifaddrs`) and walking the C list would close it |

## Measurements

`node scripts/measure-ouid.mjs <ouid>`, on an M-series Mac. Today's TypeScript
ouid (`dist-ouid/ouid.cjs` on Node 22.23.2) at the start of this work:

| | TypeScript ouid | Blood ouid, core only (aded2b94) |
| --- | --- | --- |
| Size | 2.9 MB bundle + 108 MB Node; installed server 139 MB (Ouijit Server.app 112 MB, ouid.cjs 3.1 MB, node_modules 24 MB) | 0.80 MB, one binary (holder and CLI unchanged) |
| Startup to hello | 211 ms | 58 ms |
| Idle RSS | 104.5 MB | 4.2 MB |
| Loaded RSS (200 tasks, 8 terminals × 2 MB, 500 board reads) | 133.4 MB peak | not yet (no tasks or terminals) |
| Acceptance suite | 100 passed, 1 failed, 6 skipped of 107 | 2 passed of 107 |
