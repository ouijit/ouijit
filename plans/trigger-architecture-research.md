# Trigger architecture: research

Researched 2026-12-19 from primary docs. Every claim links to the page it was read on. *(inference)* marks
our reasoning; *(not read)* marks a claim taken from a search snippet or mirror. Product feature lists and
naming are in `triggered-agents-research.md` and are not repeated here. This file answers one question:
how should triggers get into an automation?

- **A.** Two kinds: Schedule, plus Command. ouid supervises a long-running command, and each line it
  prints is an event (`fswatch ~/Inbox`, a webhook server script, `ouijit events --follow`).
- **B.** Schedule, native Ouijit events, and a trigger endpoint (`ouijit automation trigger <name>
  --payload`, plus an optional URL on ouid) that any script, cron job or service calls. Keeping a command
  running is an advanced option.

## Comparison

| System | Trigger kinds | How custom sources get in | Who supervises the source | Delivery semantics |
|---|---|---|---|---|
| systemd | `.timer`, `.path`, `.socket`; each is a separate unit that activates a `.service` | You write a `.socket` (systemd owns the listener) or a `.path` unit. There is no stdout-as-event unit | systemd owns the timer, the inotify watch and the listening socket. The service is only the action | A timer whose service is still running leaves it running, with "no concept of spawning new service instances". `Persistent=` runs one catch-up. `TriggerLimitBurst` puts a path or socket unit into a failure state |
| launchd | `StartCalendarInterval`, `StartInterval`, `WatchPaths`, `QueueDirectories`, `Sockets`, `KeepAlive` | `Sockets` (launchd owns the fd and the job checks in) or a queue directory | launchd | Calendar runs missed in sleep are "coalesced into one event upon wake". An interval that fires while the job is running is missed. `WatchPaths` is "highly race-prone", so `QueueDirectories` keeps the job alive while the folder is non-empty |
| Supervisor | Process-state events, `TICK`, `PROCESS_COMMUNICATION` | A child's stdout becomes an event only between explicit `<!--XSUPERVISOR:BEGIN-->`/`END` tags | supervisord. Listeners use a `READY`/`RESULT` protocol on stdin/stdout | A listener takes one event at a time and the rest are buffered. On overflow the oldest event is dropped and an error logged. `FAIL` means resend |
| Hazel | Folder rules | "Passes shell script" as a condition, "Run shell script" as an action | Hazel | Level-triggered: it re-evaluates folder contents each pass, and a rule that matched "will not reapply its actions". A failed action retries on later passes |
| Keyboard Maestro | 39 triggers, including Folder, Cron, Periodic, Script, URL, Public Web, Remote | AppleScript/`osascript` `do script` "with parameter" → `%TriggerValue%`. Public Web is a URL on the Mac's own KM web server | The KM Engine | Folder can wait for files to finish copying, which "adds a necessary delay". Public Web warns of "serious security issues" |
| Apple Shortcuts | 20 personal-automation triggers (time, arrive, email, NFC, app…) | None: there is no external-script or URL trigger | iOS | No confirmation step needed if allowed, and "will not notify you" |
| Raycast | Background refresh `interval` on no-view/menu-bar commands, plus hotkeys | Not documented as a trigger API | Raycast | Minimum 10s, "not exact", runs time out to prevent overlap |
| GitHub Actions | `schedule`, about 35 repo events, `workflow_dispatch`, `repository_dispatch` | `repository_dispatch`: an authenticated REST call with `event_type` and `client_payload` (65,535 chars) | GitHub | Schedules "can be delayed" and "some queued jobs may be dropped", with a 5 minute floor |
| n8n | Schedule, Webhook, app triggers, Local File Trigger | The Webhook node has separate test and production URLs, auth (basic, header, JWT, n8n user), an IP allow-list and a 16 MB cap. Execute Command is an action, not a trigger | The n8n process | Respond "Immediately" or "When Last Node Finishes". Local File Trigger and Execute Command are self-hosted only and **disabled by default from 2.0** for security |
| Zapier | Polling triggers, REST-hook (instant) triggers | A per-Zap webhook URL that the app pushes to | Zapier polls every 1–15 minutes by plan | Polling results are deduplicated automatically |
| Home Assistant | 14 kinds: state, time, event, MQTT, template, webhook… | The webhook trigger, where the ID is the only credential. `command_line` is a **polled sensor**, not a trigger | HA | Modes: single (default; drops and logs "Already running"), restart, queued, parallel, `max`=10. Webhooks are `local_only` by default |
| AWS EventBridge | Bus + rules, Scheduler (a separate service), Pipes | `PutEvents` from any app or CLI with `Source`/`DetailType`/`Detail` (1 MB per request) | Sources push. The bus routes, rules filter, targets act | At-least-once. Retries for 24h/185 attempts, then drop, or DLQ |
| Temporal | Schedules (independent identity) | `temporal schedule trigger`, backfill | Temporal server | Overlap policy: Skip (default), BufferOne, BufferAll, CancelOther, TerminateOther, AllowAll. Catch-up window is 1 year |
| Claude Code cloud tasks | Schedule (≥1h), GitHub events, API | `POST …/fire` with a per-task bearer token shown once. `text` arrives wrapped as untrusted `<routine-fire-payload>` | Anthropic | 30 fires/hour per task, 100/hour per account. Each fire is a new session |
| Claude Code (local) | Desktop scheduled tasks. In-session: hooks, `Monitor`, channels | `Monitor` turns each stdout line or WebSocket frame into an event **inside a session**. Plugins can declare monitors | The session. Monitors stop with it | Desktop runs: one catch-up, skipped runs listed with a reason |
| Codex app | Schedule (RRULE). Gmail/Slack/GitHub events on web and mobile only | None documented. `codex exec` is "for scripts, CI jobs, and scheduled tasks" | OpenAI, or the local app (must be open) | "may combine them in one run" |
| Cursor | Schedule, GitHub/GitLab/Bitbucket, Slack, Linear, Sentry, PagerDuty, Webhook | `POST api2.cursor.sh/automations/webhook/<id>` with a generated bearer key. `context` is added to the prompt, other fields become the payload | Cursor cloud or self-hosted workers | `Idempotency-Key` (reuse → same run; different body → 422). IP allow-list |
| Devin | Schedule, about 12 integrations, Webhook | A per-trigger secret (header, bearer or `?secret=`, header preferred), a body regex filter. **Preflight script** reads `EVENT_FILE` and emits `{"items":[…]}` | Devin cloud | Items deduped by `id`(+`version`), ≤10 per run. 50 runs/hour default. Optional concurrency and queue depth; full queue → drop |
| Factory | Schedule, Slack, GitHub, Webhook | `X-Webhook-Secret` (only a hash stored), regex filter, 200 KiB cap | A Droid Computer, **including your own machine via Remote Control** | Identical body within 10 min → Deduped. 10 runs/hour default. Delivery log: Dispatched / Filtered / Deduped / Rate-capped / Skipped / Failed. An offline machine → Skipped, not Failed |
| Linear | Schedule, entity events, PRs, Slack, triage, Webhook | Bearer secret or Standard Webhooks signatures | Linear | `Webhook-Id` reused on retry to avoid duplicate runs. 202 = received, not done |
| Amp | Schedule, event subscriptions, webhooks (orbs) | A plugin calls `amp.createWebhook({key, handler})` and gets a URL that acts as a password | The orb's plugin host | At-least-once, `Idempotency-Key`. Burst 10, refills 10/min, 429 at 100 queued. Retries back off to 5 min and drop after 1h |
| opencode | No automations | `opencode serve` HTTP API (create session, prompt, follow event log), `opencode run`, a GitHub Action with `schedule`. Server plugins can subscribe to events and call `ctx.session.create`/`prompt` | The opencode server process (plugins) | Prompts are queued and `/prompt` returns once it is queued |
| Conductor | Routines: webhook, cron, GitHub | A per-routine webhook URL (the URL is the credential, rotatable) → 202, fresh workspace | Conductor | — |
| Warp (Oz) | Schedule, Slack, Linear, Jira, GitHub, Actions, API/SDK, CLI | API/SDK and `oz` CLI. Custom webhooks only for factory automations | Oz cloud | Runs page filterable by source |
| Crush / Gemini CLI / Aider / Goose / Zed | Local server (Crush), headless + Actions (Gemini), `--watch-files` (Aider), `goose schedule` cron (Goose), none (Zed) | Crush: a Unix-socket API with a caller-supplied `run_id` that queues when busy | The tool's own process | — |
| Tunnels | smee, ngrok, Hookdeck, Tailscale Funnel | Public URL → local port | A third-party relay (smee, ngrok, Hookdeck) or the tailnet (Funnel) | Hookdeck **stores and retries** (50 automatic) when the destination is unreachable. GitHub says not to use smee in production |

Sources, in table order:
[systemd.timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html) ·
[systemd.path](https://www.freedesktop.org/software/systemd/man/latest/systemd.path.html) ·
[systemd.socket](https://www.freedesktop.org/software/systemd/man/latest/systemd.socket.html) ·
[launchd.plist(5)](https://keith.github.io/xcode-man-pages/launchd.plist.5.html) ·
[Supervisor events](http://supervisord.org/events.html) ·
[Hazel rule logic](https://www.noodlesoft.com/manual/hazel/work-with-folders-rules/create-edit-rules/understand-the-logic-of-rules/), [Hazel shell scripts](https://www.noodlesoft.com/manual/hazel/attributes-actions/using-shell-scripts/) ·
[KM triggers](https://wiki.keyboardmaestro.com/Triggers), [Folder](https://wiki.keyboardmaestro.com/trigger/Folder), [Script](https://wiki.keyboardmaestro.com/trigger/Script), [Public Web](https://wiki.keyboardmaestro.com/trigger/Public_Web) ·
[Shortcuts](https://support.apple.com/guide/shortcuts/create-a-new-personal-automation-apdfbdbd7123/ios) ·
[Raycast background refresh](https://developers.raycast.com/information/lifecycle/background-refresh) ·
[GitHub events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) ·
[n8n Webhook](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/), [Local File Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.localfiletrigger/), [Execute Command](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.executecommand/) ·
[Zapier triggers](https://docs.zapier.com/platform/build/trigger) ·
[HA triggers](https://www.home-assistant.io/docs/automation/trigger/), [webhook](https://www.home-assistant.io/triggers/webhook/), [modes](https://www.home-assistant.io/docs/automation/modes/), [command_line](https://www.home-assistant.io/integrations/command_line/) ·
[EventBridge](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html), [PutEvents](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-putevents.html), [retries](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-retry-policy.html) ·
[Temporal schedules](https://docs.temporal.io/schedule) ·
[Claude cloud tasks](https://code.claude.com/docs/en/routines), [Monitor](https://code.claude.com/docs/en/tools-reference#monitor-tool), [desktop tasks](https://code.claude.com/docs/en/desktop-scheduled-tasks), [channels](https://code.claude.com/docs/en/channels-reference) ·
[Codex automations](https://learn.chatgpt.com/docs/automations?surface=app), [codex exec](https://learn.chatgpt.com/docs/non-interactive-mode) ·
[Cursor automations](https://cursor.com/docs/cloud-agent/automations) (308-redirects to [docs.grok.com](https://docs.grok.com/build/agents-window/cloud-agent/automations), where it was read) ·
[Devin](https://docs.devin.ai/product-guides/automations) · [Factory](https://docs.factory.com/web/automations) ·
[Linear](https://linear.app/docs/automations) · [Amp automations](https://ampcode.com/docs/orbs/automations) ·
[opencode server](https://opencode.ai/docs/server/), [plugins](https://opencode.ai/docs/build/plugins/server), [GitHub](https://opencode.ai/docs/github/) ·
[Conductor API](https://www.conductor.build/docs/api) · [Warp triggers](https://docs.warp.dev/platform/triggers) ·
[Crush prompts API](https://crush.charm.land/server/api/prompts) · [Gemini headless](https://geminicli.com/docs/cli/headless/) ·
[Aider watch](https://aider.chat/docs/usage/watch.html) · [Goose recipes/schedule](https://raw.githubusercontent.com/block/goose/main/documentation/docs/guides/recipes/session-recipes.md) ·
[Zed agent panel](https://zed.dev/docs/ai/agent-panel.html) ·
[GitHub on smee](https://docs.github.com/en/webhooks/using-webhooks/handling-webhook-deliveries), [smee-client](https://github.com/probot/smee-client),
[ngrok webhooks](https://ngrok.com/docs/integrations/webhooks/github-webhooks/), [Hookdeck CLI](https://hookdeck.com/docs/cli),
[Hookdeck retries](https://hookdeck.com/docs/retries), [Tailscale Funnel](https://tailscale.com/kb/1223/funnel).

## What the peers do, counted

Across 15 agent tools (Claude Code, Codex, opencode, Gemini CLI, Amp, Goose, Aider, Crush, Conductor, Warp,
Zed, Cursor, Devin, Factory, Linear), from the sources above:

- **Native schedule: 10.** Three more schedule only through GitHub Actions cron (opencode, Gemini,
  codex-action).
- **Native app or integration events: 9.**
- **A generic webhook or API endpoint: 8**: Claude `/fire`, Amp, Conductor, Warp, Cursor, Devin, Factory,
  Linear. Two more have only a local server API (opencode, Crush).
- **A headless CLI entry point for outside cron or scripts: 9.**
- **A supervised long-running command whose output lines start runs: 0.** The nearest is Claude Code's
  `Monitor`, which does exactly this but inside one session and stops when the session ends.

The webhook peers have converged on one shape: a per-automation URL; a secret shown once and rotatable,
sent in a header; an optional body filter; the payload handed to the agent as context; `202`/`200` meaning
"accepted, not done"; an idempotency key; an hourly cap; and a delivery log (Cursor, Devin, Factory,
Linear, Amp, Claude).

## Findings by concern

### Separation: source, routing, action

Every mature system draws the line in the same place. The source is one thing. What decides which work
runs is a second. The work is a third.

- systemd puts the trigger in its own unit (`.timer`, `.path`, `.socket`) that activates a `.service`.
  The service is only the action, and systemd itself owns the timer, the watch and the listening socket
  ([timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html),
  [socket](https://www.freedesktop.org/software/systemd/man/latest/systemd.socket.html)).
- EventBridge has sources push (`PutEvents`), a bus route, rules filter and targets act
  ([what is](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html)).
- Home Assistant splits every automation into trigger, condition and action
  ([basics](https://www.home-assistant.io/docs/automation/basics/)).
- Devin puts a filter step (regex, preflight script) between event and run
  ([Devin](https://docs.devin.ai/product-guides/automations)).

Under A, one process is the source, the transport and the payload format all at once. A filter has no
place to go except inside the user's script *(inference)*. Under B, sources (schedule, Ouijit events,
callers of the trigger endpoint) feed one intake in ouid, and an automation's trigger list acts as its
routing rule. That is EventBridge's shape at desktop scale *(inference)*.

### Who supervises the source process

- Supervising long-running processes is a real, solved job: launchd `KeepAlive` with throttling
  ([launchd.plist](https://keith.github.io/xcode-man-pages/launchd.plist.5.html)) and supervisord. Neither
  treats the supervised process's ordinary stdout as its event channel.
- Supervisor's one stdout-to-event feature only reads text between explicit
  `<!--XSUPERVISOR:BEGIN-->`/`END` tags ([events](http://supervisord.org/events.html)). Free-form output
  isn't trusted to be events.
- launchd and systemd take events from a socket or path they own, and the job "must check-in to get a
  copy of the file descriptors" ([launchd.plist](https://keith.github.io/xcode-man-pages/launchd.plist.5.html)).
- Home Assistant's `command_line` is a polled sensor (`scan_interval`), not a streaming trigger
  ([command_line](https://www.home-assistant.io/integrations/command_line/)).

So "ouid keeps a command alive" has strong precedent. "Every line it prints is an event" has none among
these systems. Problems that follow from that *(inference)*:

- Output piped from C programs is block-buffered unless the program flushes, so events can arrive late
  or in bursts ([GNU stdbuf](https://www.gnu.org/software/coreutils/manual/html_node/stdbuf-invocation.html)
  exists to work around this).
- Any log line, progress bar or warning a tool prints becomes a run.
- A line has no ID to dedupe on and no structure for a payload.

Splitting the two keeps the supervision and drops the stdout protocol. ouid can keep a command running,
and the command signals by calling `ouijit automation trigger` with an ID and a payload.

### Delivery: dedupe, coalescing, backpressure

What the current spec has, one run at a time with arrivals folded into the next run, matches mature
defaults:

- systemd leaves a running service alone and spawns no second instance
  ([timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html)).
- launchd merges missed calendar events into one on wake
  ([launchd.plist](https://keith.github.io/xcode-man-pages/launchd.plist.5.html)).
- Temporal's BufferOne starts one more run after the current one ([schedules](https://docs.temporal.io/schedule)).
- Codex "may combine them in one run" ([Codex](https://learn.chatgpt.com/docs/automations?surface=app)).
- Home Assistant defaults to single and lets you pick queued or parallel ([modes](https://www.home-assistant.io/docs/automation/modes/)).

What B adds, and A can't express:

- **Dedupe.** An idempotency key on each trigger call, as Cursor, Linear (`Webhook-Id`) and Amp do. Or
  Factory's rule that an identical body within 10 minutes is a duplicate.
- **Caps.** An hourly cap per automation: Claude 30/hour per task, Factory 10/hour by default, Devin 50.
  systemd's `TriggerLimitBurst` puts the unit into a failure state.
- **Backpressure.** When the pending list is full, the call is refused (Amp returns 429 at 100 queued)
  instead of growing without limit. Supervisor drops the oldest event and logs it
  ([events](http://supervisord.org/events.html)).
- **A delivery log**, as Factory keeps: Dispatched / Filtered / Deduped / Rate-capped / Skipped / Failed.
  It answers "did my event arrive?" without opening a run
  ([Factory](https://docs.factory.com/web/automations)).

Under A, the only backpressure is the pipe filling up and blocking the user's command *(inference)*.

### Security of a local endpoint

- **Local only by default.** Home Assistant webhooks accept only local-network requests by default, and
  the ID is the only credential ([HA webhook](https://www.home-assistant.io/triggers/webhook/)). Keyboard
  Maestro's Public Web trigger warns of "serious security issues" because anyone who can reach the Mac can
  fire it ([Public Web](https://wiki.keyboardmaestro.com/trigger/Public_Web)).
- **Command and file access off by default.** n8n turned off Execute Command and Local File Trigger by
  default in 2.0 for security ([n8n](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.executecommand/)).
- **Payload as untrusted data.** Claude wraps fire payloads as untrusted `<routine-fire-payload>` text, so
  a leaked token can't send instructions ([Claude](https://code.claude.com/docs/en/routines)).
- **Ouijit already has the pieces** *(read in code)*. ouid listens on a Unix socket (`src/ouid/server.ts`
  on the T-660 branch). The app's API issues bearer tokens per PTY, scoped host or sandbox
  (`src/apiAuth.ts`). So `ouijit automation trigger` over the existing socket needs no new network
  surface. An HTTP URL is opt-in per automation, with a secret shown once, sent in a header, and the
  payload wrapped as untrusted.

### Reachability: laptop vs remote box

- **Laptop.** A laptop sleeps and has no stable public address. The standard answer is a relay the user
  chooses.
  - GitHub documents smee for local development and says not to use it in production
    ([GitHub](https://docs.github.com/en/webhooks/using-webhooks/handling-webhook-deliveries)).
  - ngrok can verify webhook signatures at its edge before traffic reaches the app
    ([ngrok](https://ngrok.com/docs/integrations/webhooks/github-webhooks/)).
  - Hookdeck stores events and retries while the destination is unreachable
    ([retries](https://hookdeck.com/docs/retries)). That is the property a sleeping laptop needs.
  - Tailscale Funnel is off by default, needs a policy attribute, and listens only on 443, 8443 or 10000.
    Serve keeps a service inside the tailnet ([Funnel](https://tailscale.com/kb/1223/funnel)).
- **Remote box.** The same ouid URL is reachable over the tailnet or a public address. Factory's model is
  the closest precedent: a webhook targets your own machine through Remote Control, and a run that finds
  the machine offline is Skipped, not Failed ([Factory](https://docs.factory.com/web/automations)).

Under A, the user writes and runs a server script and then still needs one of these tunnels. B gives them
the endpoint and leaves only the tunnel *(inference)*.

### Testability and debuggability

Mature systems give each trigger a manual fire that goes through the same path as a real event:

- Temporal: `temporal schedule trigger`.
- GitHub Actions: `workflow_dispatch`.
- n8n: separate test and production webhook URLs.
- Claude: Run now with text.

Sources: [Temporal](https://docs.temporal.io/schedule),
[GitHub](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows),
[n8n](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/),
[Claude](https://code.claude.com/docs/en/routines).

Under B, `ouijit automation trigger <name> --payload '{…}'` is that test, and so is a pasted curl. Under
A, the only way to test is to make the source command print a line *(inference)*.

### How users configure it

- Peers show a webhook trigger as a URL plus a token you generate and copy once, with an example request
  (Claude, Cursor, Factory).
- Desktop tools show a folder as a picker with options: Keyboard Maestro's wait-until-copied, Hazel's
  conditions ([KM Folder](https://wiki.keyboardmaestro.com/trigger/Folder),
  [Hazel](https://www.noodlesoft.com/manual/hazel/work-with-folders-rules/create-edit-rules/understand-the-logic-of-rules/)).
- No product studied asks for a command whose output is the trigger.

### Is Folder a special case?

Folder has the strongest precedent of any built-in source after Schedule:

- systemd `.path`
- launchd `WatchPaths`/`QueueDirectories`
- Hazel
- Keyboard Maestro Folder
- n8n Local File Trigger
- Aider `--watch-files`
- Claude Code's `FileChanged` hook ([hooks](https://code.claude.com/docs/en/hooks-guide))

The precedent also says how to build it:

- Edge-triggered watching is unreliable: launchd calls `WatchPaths` "highly race-prone", with
  modifications "missed" ([launchd.plist](https://keith.github.io/xcode-man-pages/launchd.plist.5.html)).
- The robust designs are level-triggered: launchd's `QueueDirectories` keeps the job alive while the
  folder is non-empty, and Hazel re-evaluates contents and matches each file once.
- Partial files need a settle wait (Keyboard Maestro).

So if Folder ships, it is a source that feeds the same intake as the others, with level-triggered "files
not yet handled" semantics. It shouldn't be its own run pathway *(inference)*. It is not needed for v1:
`fswatch ~/Inbox | while read f; do ouijit automation trigger inbox --payload "$f"; done` under "keep a
command running" covers it.

## Recommendation

**B, with A's supervision kept as the advanced option and A's stdout protocol dropped.**

1. **Sources.**
   - **Schedule.**
   - **Ouijit events**: task, ask, hook and PR, which ouid and the app already raise.
   - **Trigger.** `ouijit automation trigger <name> [--payload -] [--id <key>]` over ouid's socket, plus
     an opt-in URL on ouid with a secret shown once.
   - **Folder** later, as a level-triggered built-in.
2. **One intake in ouid.** Every source becomes an event with a source, an ID, a time and a payload. Each
   automation's trigger list (with an optional filter) routes events to it, and runs are the action. That
   is EventBridge's or systemd's split at desktop scale.
3. **Delivery.** Keep one run at a time with coalescing (BufferOne). Add an idempotency key, an hourly cap,
   a bounded pending list that refuses new events when full, and a delivery log (Factory's statuses).
   Payloads reach the agent wrapped as untrusted data (Claude).
4. **Keep a command running (advanced).** ouid starts the command in the automation's sandbox and restarts
   it with backoff, as launchd `KeepAlive` does. The command signals through `ouijit automation trigger`,
   with a token in its environment as PTYs get today. It never signals through its stdout. Its output
   goes to the trigger's log.
5. **Outside reach.** Local only by default. A remote ouid is reachable over the tailnet. A laptop uses a
   relay the user picks; Hookdeck-style store-and-retry suits a laptop that sleeps. Ouijit ships no relay
   of its own in v1.

### Tradeoffs

- **B is more code for Ouijit to own:** an intake, a URL listener, tokens and a delivery log. A pushes all
  of that onto user scripts. The peers, Factory and Cursor in particular, judged the endpoint worth owning.
- **A is more uniform:** one kind covers everything. But it is the one trigger design that 0 of 15 peers
  and none of the infrastructure systems ship, and it gives up dedupe, payload structure, backpressure and
  a test path.
- **An HTTP listener on ouid is a new attack surface.** Keeping it opt-in and per automation, with header
  secrets and untrusted payloads, limits it, and the socket CLI covers local scripts with no listener.
- **"Ouijit events" ties automations to Ouijit's event vocabulary.** It is the native-event slot every
  peer fills (9 of 15). `ouijit events --follow` piped to `trigger` stays possible for anything not
  covered.

## What changes in the current design

- **Spec §2 trigger table.**
  - Rows become Schedule, Ouijit event, Trigger (CLI + optional URL) and, later, Folder.
  - **Command** turns into "keep a command running", an option under Trigger. Its events come from
    `ouijit automation trigger`, not from printed lines.
  - **Server** goes away: ouid's URL replaces "Ouijit exposes no endpoint of its own".
- **New in §3:** idempotency key, hourly cap, bounded pending list, and the payload wrapped as untrusted.
- **New on the page:** a delivery log beside Runs (Received / Deduped / Rate-capped / Skipped).
- **Trigger UI:** URL and secret (shown once, rotatable), an example curl, and Send test event.
- **CLI:** add `ouijit automation trigger <name> [--payload -] [--id <key>]` and `--url` on create.
  `--command` remains, as the advanced keep-running option.
- **The WIP mocks** (HEAD `af553258`, "two trigger kinds (schedule, command)") need revisiting against
  this.
