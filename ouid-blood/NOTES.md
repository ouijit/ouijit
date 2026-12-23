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

## Measurements

`node scripts/measure-ouid.mjs <ouid>`, on an M-series Mac. Today's TypeScript
ouid (`dist-ouid/ouid.cjs` on Node 22.23.2) at the start of this work:

| | TypeScript ouid |
| --- | --- |
| Size | 2.9 MB bundle + 108 MB Node; installed server 139 MB (Ouijit Server.app 112 MB, ouid.cjs 3.1 MB, node_modules 24 MB) |
| Startup to hello | 211 ms |
| Idle RSS | 104.5 MB |
| Loaded RSS (200 tasks, 8 terminals × 2 MB, 500 board reads) | 133.4 MB peak |
| Acceptance suite | 100 passed, 1 failed, 6 skipped of 107 |
