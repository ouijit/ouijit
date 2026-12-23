# claude-helper

The Claude Agent SDK only runs in Node, so Claude Code chats go through this
helper. It is the TypeScript `ClaudeSession` from `src/agents/drivers/claude.ts`,
bundled by `build.mjs` into `bin/claude-helper.cjs` (esbuild, ~1.7 MB). Every
other agent (ACP, and the ones still to port) runs in Go.

ouid starts one helper on the first Claude chat and keeps it until it stops.
It runs `node claude-helper.cjs`. The script is `OUID_CLAUDE_HELPER`, else
`claude-helper.cjs` beside the ouid binary, else the one in the app's
resources. Node is `OUID_NODE`, else `node/bin/node` beside the ouid binary,
else the one on `PATH`.

On another machine, the install puts the helper beside that machine's ouid in
`~/.ouijit/ouid/`, and with it `node/bin/node`: a link to the machine's own
Node where it has 22 or newer, else the Node the app pins
(`src/ouid/nodeRuntime.json`) for that machine's system, fetched from nodejs.org
(unofficial-builds for musl), checked against its checksum and kept under
`<userData>/ouid/runtimes/`. Installing asks first, and lists that Node when it
is shipped.

## What ouid keeps

The helper holds no state worth keeping. ouid owns everything else: the
transcript, sequencing and persistence, queues and delivery, tokens and the
session environment, the sandbox, probing the `claude` binary and its login,
and the replay of recorded agents in tests. The helper's environment has
`OUIJIT_E2E*` stripped. It never decides how a process runs: it asks ouid for
each launch and only spawns what comes back.

## The protocol

JSON, one object per line: ouid writes to the helper's stdin, the helper
writes to its stdout. `session` is ouid's key for one agent process,
`<chatId>#<n>`, so a relaunched chat never hears its previous process.

ouid → helper

| message | |
|---|---|
| `{op:"start", id, session, binary, version, context:{cwd, projectPath, sessionId, resume, mode?, instructions}}` | open a session; replies `{capabilities, modeMidTurn}` |
| `{op:"call", id, session, method, args}` | `prompt`, `send`, `interrupt`, `setModel`, `setEffort`, `setMode`, `rewind`, `compact`, `stopBackground`, `backgroundOutput`, `close`, or `mcp` with `{kind: refresh\|add\|remove\|approve\|sign-in, ...}`; replies the method's result |
| `{op:"kill", session, signal?}` | signal that session's processes (default SIGTERM) |
| `{op:"answer", ask, answer}` | the user's answer to an `ask` |
| `{op:"launched", spawn, launch:{file, args, cwd, env}}` or `{op:"launched", spawn, error}` | how to run a process the helper asked for |

helper → ouid

| message | |
|---|---|
| `{id, result}` / `{id, error}` | reply to `start` or `call` |
| `{session, sink, args}` | a driver sink call: `node`, `append`, `remove`, `read`, `session`, `history`, `reset`, `relaunch`, `log`, with the TS sink's arguments |
| `{session, ask, request}` | a permission or question request; blocks the SDK until ouid sends `answer` |
| `{session, spawn, request}` | the SDK wants a `claude` process (`AgentSpawn`: command, args, cwd, env); ouid replies `launched` |

Nodes, patches and requests are the shapes in `src/chat/model.ts`, unchanged.

When its stdin closes or it gets SIGTERM, the helper SIGTERMs every process it
spawned and exits. ouid stops it at shutdown (`agent.StopHelper`), and kills a
session's processes through `kill` when a chat is killed.
