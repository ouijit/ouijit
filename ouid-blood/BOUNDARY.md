# The Node boundary

Everything about a chat runs in the Blood ouid except the Claude Agent SDK, which only exists as a
Node library. Claude chats run their driver (`src/agents/drivers/claude`, unchanged) inside one
helper process, `helper/claude.ts`, which ouid starts and owns. ACP chats need no helper.

## The process

- Built by `scripts/build-ouid-blood.sh` with esbuild into `dist-ouid-blood/claude-helper.mjs`, one
  ES module with the SDK and the driver bundled in: nothing is read from `node_modules` at run time.
- ouid looks for it in `OUID_CLAUDE_HELPER`, else as `claude-helper.mjs` beside its own binary, and
  runs it with `OUID_NODE`, else the first `node` on `PATH`. No Node, or no helper, and a Claude chat
  fails to start with "Claude Code is not installed", as when the CLI is missing.
- One helper serves every Claude chat. It is started with the first Claude chat and gets ouid's
  environment as it is, which is how `OUIJIT_E2E_CHAT` reaches it. Its paths (`~/.config/Ouijit`,
  the wrapper folder) come from that `HOME`; it exits at once without one rather than fall back to
  the account's own home.
- ouid ends its stdin when ouid stops; the helper closes every session and exits. If the helper
  exits on its own, every Claude chat that was running or starting ends with
  "Claude Code stopped", and calls waiting on it fail with "The agent is not running". The next
  Claude chat to start starts a new helper.

## On another machine

A machine's ouid is this same binary, so Claude chats there need the helper and Node there too.
The install (`machines_dial.blood`, `machines_node.blood`) sends `claude-helper.mjs` beside the
binary. Node is at `~/.ouijit/ouid/node/bin/node`, chosen as `remoteNodeOf` in
`src/ouid/machines.ts` chooses: a link to the machine's own `node` when its login shell has one of
22 or newer, else the pinned runtime, as `nodeFor` in `src/ouid/runtimes.ts` fetches it: nodejs.org's build for the machine's `uname -sm` and libc (unofficial-builds for musl),
checked against the release's SHASUMS256 and kept under this ouid's
`runtimes/node-v<version>-<flavor>`. The version is `src/ouid/nodeRuntime.json`'s, which the build
copies beside the binary. The download runs as a job on the loop before the install, so only that
machine's install waits on it; a failed or refused download fails the install with why. The
helper there finds that Node beside the binary (`chats_claude.blood`'s `helper_argv`: `OUID_NODE`,
then `node/bin/node` beside it, then `PATH`). The `runtime` stamp is the machine's Node path or
`shipped`, so a machine that gains or loses a Node is installed again.

Codex, pi, OpenCode and ACP chats need neither file, and `chat:probe` does not need the helper: it
runs `claude --version` and `claude auth status` itself, once the login shell's `PATH` is read.
Their drivers are `chats_codex.blood`, `chats_pi.blood` and `chats_opencode.blood`.

## The wire

One JSON object per line, UTF-8, on the helper's stdin (ouid → helper) and stdout (helper → ouid).
Every message names the chat it is about (`chat`, the chat id). Stderr is kept, the last 4 KB, and
logged when the helper exits.

### ouid → helper

| `t` | fields | meaning |
|---|---|---|
| `start` | `context`, `env` | Start the chat's driver. `context` is `DriverContext` without `spawn` and `sink`: `{cwd, projectPath, sessionId, resume: {agentSessionId, fork} \| null, mode?, instructions, preferences: {piApprovals, acpCommand}}`. `env` is the whole environment the agent process gets: ouid's own plus the `OUIJIT_*` session variables and the session's host token. |
| `call` | `id`, `method`, `args` | Call `method` on the chat's `DriverSession`: `prompt(input)`, `send(input, "steer" \| "queue")`, `interrupt()`, `setModel(model)`, `setMode(mode)`, `close()`; `input` is `{id, text, attachments}`. |
| `answer` | `ask`, `answer` | The person's `ChatAnswer` to the helper's `ask` with that number. |
| `wrapped` | `id`, `file`, `args`, `env` or `error` | ouid's answer to `wrap`: the process to run in place of the one asked, with the variables to add, or why the chat's sandbox refused it. |

### helper → ouid

| `t` | fields | meaning |
|---|---|---|
| `started` | `version`, `capabilities`, `modeMidTurn` | The driver is up: the CLI's version and the session's `ChatCapabilities`. |
| `failed` | `message`, `login?` | The driver did not start. `login` is the command that signs in, when the CLI says it is logged out. |
| `sink` | `method`, `args` | A `DriverSink` call, as the driver made it: `node`, `append`, `remove`, `read`, `session`, `history`, `reset`, `log`, `relaunch`. |
| `ask` | `ask`, `request` | `DriverSink.ask`: a request waiting on a person, numbered so `answer` can resolve it. |
| `result` | `id`, `error?` | How a `call` ended. |
| `wrap` | `id`, `file`, `args` | The driver is about to spawn `claude`: ouid puts it in the chat's sandbox (`ouid.hooks.sandbox_launch`) and answers `wrapped`; on the host it hands it back unchanged. An `error` fails the spawn, so the chat fails to start with that message. |

ouid treats sink calls exactly as it treats the ACP driver's: it numbers and stores the events,
pushes them as `chat:event`, and does everything a chat's status changes set off.

## What stays on the helper's side

- Spawning the `claude` process. The SDK writes stream-json to its stdin and reads its stdout, so
  the helper spawns it with `env` above (plus what the SDK adds), as ouid's `wrapped` answer says.
  The test-run guard `refuseRealAgentInTests` is the driver's own (`src/agents/process.ts`).
- Recorded replay: with `OUIJIT_E2E_CHAT` set, the helper replays the recordings through
  `src/chat/cassette.ts`'s `replayingSpawn` in place of every spawn, in spawn order across all its
  chats, and puts a stub `claude` that prints the recorded version first on its `PATH`, with
  `CLAUDE_CONFIG_DIR` in a temporary folder, as `src/chat/e2eAgent.ts` does.
- What the SDK reads of Claude's own files: settings, `~/.claude/projects` transcripts for history.

## Not across yet

The driver calls ouid does not make yet: `setEffort`, `rewind`, `compact`, `clear`,
`backgroundOutput`, `mcp.*` and `probe` on its own. Each would be one more
`call` method; the helper already forwards any method the session has.
