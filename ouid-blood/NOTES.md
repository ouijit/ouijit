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
