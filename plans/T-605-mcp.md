# MCP in Chat

Each agent owns its MCP servers. Ouijit shows the servers a chat loaded,
adds and removes them through the agent's own config, signs them in, and
asks before a repository's servers run. This works the same in main Chat,
project chats and task chats, for Claude Code, Codex, opencode and Pi.

Mocks: `mocks/mcp-list.png`, `mocks/mcp-add.png`.

## What each agent gives us

Researched 2026-12-02 against Claude Code 2.1.334 / Agent SDK 0.3.332, Codex
0.149.1, opencode 2.2.5 and Pi 1.7.0.

| | Claude Code | Codex | opencode | Pi |
|---|---|---|---|---|
| Status | `query.mcpServerStatus()`. No change event, so poll until nothing is `pending`. | `mcpServerStatus/list`, plus `mcpServer/startupStatus/updated` events. | `GET /api/mcp`. `mcp.status.changed` names the server only, so re-fetch. | No RPC. Use `pi mcp list --json`, which opens its own connections. |
| States | connected, pending, failed, needs-auth, disabled | starting, ready, failed, cancelled. Auth comes separately: `authStatus: notLoggedIn`. | connected, pending, failed, needs_auth, disabled | connected, needs-auth, failed |
| Add (user) | `claude mcp add-json -s user <name> -` writes `~/.claude.json`. | `config/batchWrite` on `mcp_servers.<name>` writes `$CODEX_HOME/config.toml`. | `opencode mcp add --global` writes `opencode.jsonc` and keeps comments. | `pi mcp add` writes `~/.pi/agent/mcp.json`. |
| Add (project) | `-s project` writes `.mcp.json`. | `.codex/config.toml`, which loads only when the project is trusted. | `opencode mcp add` writes `opencode.json`. | `pi mcp add -l` writes `.pi/mcp.json`, which loads only when trusted. |
| Load without restart | `setMcpServers` (unverified for file-based servers), or resume | `config/mcpServer/reload` (verified) | Config hot-reloads (verified) | No. Resume the session in a fresh process. |
| Sign-in | `mcpAuthenticate(name)` returns `authUrl` (missing from the .d.ts). The CLI equivalent is `claude mcp login --no-browser`. | `mcpServer/oauth/login` returns a URL, then a `oauthLogin/completed` event. | `POST /api/integration/{id}/connect/oauth` returns a URL; then poll it. | `/mcp login <name>` over RPC notifies the URL. The CLI is `pi mcp login`. |
| Tokens | Keychain `Claude Code-credentials` | Keyring `Codex MCP Credentials`, or `$CODEX_HOME/.credentials.json` | `opencode.db` (unverified) | `~/.pi/agent/mcp-auth.json` |
| Project approval | **None in SDK mode.** `.mcp.json` servers start unasked. | Project trust | Unverified | Project trust (`trust.json`) |

Pi got built-in MCP in 0.99 and kept changing it through 1.x. MCP needs Pi 1.0
or later. Ouijit's Pi minimum stays at 0.84, and on an older Pi the list says
to update.

## Decisions

1. **The agent's config is the only record.** Ouijit keeps no list of its own.
   Adding a server writes the agent's file through the agent's own command or
   protocol. Removing one does the same.
2. **Scope is "Just me" or "This project".** "This project" writes to the
   chat's own folder. In a task chat that is the worktree, so the file shows
   up in the task's diff and merges like any other change. Main Chat has no
   project, so it offers only "Just me".
3. **A repository's servers wait for approval, for every agent.** This closes
   a real hole: a Claude chat today runs a cloned repo's `.mcp.json` commands
   without asking, though Claude's terminal does ask. Each server comes up as
   **Needs approval**, with an Approve button that writes the agent's own
   approval:
   - Claude: `enabledMcpjsonServers` in `.claude/settings.local.json`. Ouijit
     starts the unapproved ones as `disabledMcpjsonServers`.
   - Codex and Pi: their trust is for the whole project, not one server, so
     the button reads **Trust project** and says so.
   - opencode: to settle in step 0.

   A server the user added through the form counts as approved.
4. **Sign-in runs on the host, never inside the sandbox.** Ouijit runs the
   agent's own login from the main process and opens the URL with
   `shell.openExternal`, then reconnects the chat's server. Two reasons: a
   sandboxed agent may not be able to listen on the loopback callback or open
   a browser, and tokens land in the same keychain or file either way. The
   agent packs already grant sandboxed agents read access to their own token
   stores; step 0 checks that this covers MCP tokens.
5. **Sandboxes are not widened.** Stdio servers run inside the chat's sandbox
   as the agent's children. When one fails, the row says why and points to
   the Custom profile.
6. **Secrets stay in the main process.** Header and env values from a
   server's config never reach the renderer. Error text from a server is
   shown as plain text, never HTML.

## Model

In `src/agents/model.ts`:

```ts
export type McpState = 'connected' | 'pending' | 'needs-auth' | 'failed' | 'disabled' | 'needs-approval';
export interface McpServer {
  name: string;
  scope: 'user' | 'project';
  transport: 'stdio' | 'http';
  state: McpState;
  error?: string;
  tools?: number;
}
// ChatSessionInfo gains: mcp?: McpServer[] | { problem: string }
```

The `problem` form covers "Update Pi to 1.0 to use MCP servers" and ACP.

`DriverSession` gains an optional `mcp` with `refresh()`, `add(spec, scope)`,
`remove(name, scope)`, `signIn(name)` and `approve(name)`. Each driver
publishes through `sink.session({ mcp })`. Host, IPC and preload pass these
through as they do `setModel`.

The first time a server is `failed` or `needs-auth` in a session, the chat
gets a warning `NoticeNode`: "postgres didn't start", with the reason. It
folds like the other notices.

## Steps

0. **Spike, half a day: the open questions, settled before any build.**
   - Claude: does `setMcpServers` load a server `claude mcp add` just wrote,
     or do we resume in a fresh process? What exactly does `mcpAuthenticate`
     return, and does `claude mcp login --no-browser` print the URL?
   - opencode: does a project `opencode.json` server start without trust?
     Does a server added mid-session reach the running session's tools? Do
     tokens go to `opencode.db`?
   - Pi: are nested `codemode` tool events named `mcp__<server>__<tool>`?
   - Sandbox: under the Ouijit profile, can each agent read its MCP config
     and token store, and does an http server connect?

   Every probe uses that agent's own config variable (`CLAUDE_CONFIG_DIR`,
   `CODEX_HOME`, `PI_CODING_AGENT_DIR`, XDG for opencode). Never `HOME`, which
   brings up Keychain dialogs. No sign-in goes past the URL.
1. **Model and plumbing.** The `McpServer` type, the `mcp` session field, the
   optional driver interface, and the host/IPC/preload pass-through.
2. **Status, per driver.**
   - Claude: poll `mcpServerStatus()` after init, every second until nothing
     is pending, and again when the list opens.
   - Codex: `startupStatus` events plus `mcpServerStatus/list`.
   - opencode: `GET /api/mcp` on start and on `mcp.status.changed`.
   - Pi: `pi mcp list --json` when the chat starts and when the list opens,
     for Pi 1.0 and later.
3. **Approval.** Read each agent's project servers and approval state, start
   unapproved ones disabled (Claude) or untrusted (Codex, Pi), and write
   approval when the user presses Approve.
4. **Add and remove**, using the commands in the table, then load the change
   into the running chat:
   - Codex: `reload`.
   - opencode: wait for the hot reload.
   - Claude: `setMcpServers`, or a resume, per step 0.
   - Pi: a resume into a fresh process, between turns.
5. **Sign-in, on the host, per agent.** Open the URL, wait for completion,
   reconnect the server, refresh the list.
6. **UI.** The composer chip, the list with its groups, the empty state, the
   Add form, Sign in, Approve, and Remove from a row's menu. Then the
   transcript notice. Built per the mocks.
7. **Tool calls.** Classify Pi's `mcp__` calls, and opencode's by the server
   names in its status, as `mcp`, with the server named in the fold.
8. **Tests.**
   - One integration test per agent, run from cassettes: a chat with a
     fixture stdio server (a small Node script in the test folder) lists it
     connected, adds a second one, approves a project one, and shows a broken
     one as failed with its error.
   - One renderer test for the list and the form.
9. **Docs.** An MCP section in `chat.astro`, plus `llms.txt`.

## Out of scope

- An Ouijit server list, or syncing servers between agents.
- An Ouijit MCP server.
- Servers for ACP agents (`mcpServers: []`). Their list says so.
- Editing a server's settings. Remove it and add it again.
