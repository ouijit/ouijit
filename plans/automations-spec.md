# Automations

Status: design, not built. Mock: `plans/mocks/automations/` (`npx vite --config plans/mocks/automations/vite.config.mts`,
port 5786; the toolbar at the top switches part, state, pinning and theme). Research:
`plans/triggered-agents-research.md` (products) and `plans/trigger-architecture-research.md` (how
triggers get in; this spec takes its option B). Depends on ouid (T-660): automations run only
there, so they don't exist before it ships, and there's no mode that runs them in the app.

## 1. What an automation is

A command, standing instructions, or both; one or more triggers, a place to run, and notes kept between
runs. Each trigger event wakes a short, fresh run. With instructions, an agent reads its notes, does the
work and rewrites its notes. A command alone runs with no agent at all (section 3).
Delivering what it produces is the instructions' job, with what already exists: a task card, a PR or
Linear draft, a pull request, `ouijit chat send` to Chat, an outside tool. Ouijit adds no delivery of its
own.

| Part | Decision |
| --- | --- |
| Name | **Automation**, plural Automations (the name Cursor, Devin, Factory, Copilot, Linear and CodeRabbit use) |
| What it does | A command, instructions (plain prose, as written to an agent), or both; at least one |
| Triggers | Any number of schedules and Ouijit events, and at most one endpoint (section 2) |
| Belongs to | A project, or nothing: it stands on its own, as a main chat does (below) |
| Where | A machine, a folder to start in, a sandbox, and with instructions an agent: claude, codex, pi or opencode |
| Notes | One Markdown file Ouijit owns and hands to every run (section 5) |
| Runs | One at a time per automation; each with its own record: a command's output, an agent's transcript, or both |

Ouijit owns the loop, the schedule and the notes. Today's way (a `/loop` in a chat) keeps all three inside
one agent's context, so nothing outside it can see whether it's alive, and its notes die with the session.

### Project or standalone

Automations are treated as chats are. A project's automation is listed under its project, starts in the
project's folder and is reached from the project's menus. A standalone automation has no project, only a
machine and a folder to start in; it's listed where main chats are (section 6). "File ~/Inbox" is
standalone; "Review meza PRs" belongs to meza. Moving one into or out of a project is an Edit.

### Storage

One folder per automation on the machine that runs it, as Factory does, beside the projects folder:
`~/Ouijit/automations/<name>/` holding `automation.md` (frontmatter for name, project if any, machine,
start folder, triggers, command, agent, sandbox, state; the body is the instructions) and `notes.md`. Runs
live in ouid's database. An agent's part is a chat session with a new role, `automation`, so its transcript
renders as any chat does; a command's output is kept with the run, its last 64 KB. The folder is the
automation's identity: copying it to another machine copies the automation.

Not in the repo: an automation belongs to the person, and often to a machine (night-shift), not to the
codebase. There are no repo-shared, checked-in automations in v1.

### One machine

Each automation names one machine and runs only there; it doesn't follow a project to wherever it's
reachable. Moving it is an Edit, which moves its folder.

## 2. Triggers, and how ouid takes them in

ouid owns the scheduler, the event subscriptions, the endpoint and any command kept running. The app only
shows them. So automations survive the app quitting and restarting, and on a remote machine they run with
the laptop closed.

Three kinds, and nothing else is special-cased:

| Trigger | Written as | What woke a run | Notes |
| --- | --- | --- | --- |
| Schedule | "Every 5 minutes", "Every day at 8:00", "Every weekday at 9:00" | "Schedule" | Machine's local time. Missed while asleep: one catch-up run on wake, the rest listed as skipped |
| Ouijit event | "A task in ouijit moves to In review", "A chat in meza asks", "A hook fails in any project", "One of your pull requests in meza gets a review" | The event in words ("T-677 moved to In review", "alexk reviewed #418") | Kinds: a task moves, a chat finishes a turn, a chat asks, a hook fails, a pull request changes. Filters: project (or any), and per kind the column, the hook, the change (review requested, reviewed, commented, checks finished, merged) and "yours". `src/chat/wake.ts` already raises the task, ask and hook events; PR events come from the GitHub code's pull request news (`src/github/prNews.ts`), a general source polled once a minute for the projects its listeners name; automations are one listener |
| Endpoint | "When it’s called", with its CLI line, and its URL if it has one | "CLI" or "URL", then the call's id ("URL evt_1QhT8aKx") | One per automation. Anything outside calls it: cron, a script, a service, a relay |

### The endpoint

- **CLI.** `ouijit automation trigger <name> [--payload <json> | --payload -] [--id <key>]`, over ouid's
  existing socket on the automation's machine. No new network surface. Callers in a sandbox use the
  token in their environment, as PTYs do today.
- **URL (opt-in).** `http://127.0.0.1:7591/automations/<name>` on ouid. Reachable from this machine by
  default; the tailnet is the one other choice. A public address is a relay the person picks (Tailscale
  Funnel, ngrok, Hookdeck); Ouijit ships none. The secret is generated, shown once with a copy button,
  sent as a bearer token, stored only as a hash, and rotatable. A request answers 202 once accepted, not
  when the run is done.
- **Payload.** Optional JSON, up to 256 KB. It reaches the run as data, wrapped as untrusted, never as
  instructions; the transcript shows it as received.
- **Id.** The idempotency key: `--id`, else an `Idempotency-Key` header, else the payload's own `id`. A
  repeat within 24 hours is a duplicate.

### Keep a command running (advanced, under Endpoint)

A command ouid starts on the automation's machine, where its runs run (sandboxed when they are), and restarts with backoff (1s to 5 min),
as launchd's KeepAlive does. It is a supervised event source, not a kind of trigger: it signals by
calling the automation's own `ouijit automation trigger`, and nothing reads its stdout as events. What it
prints goes to the trigger's log. Watching a folder is the usual case:

```
fswatch ~/Inbox | while read f; do ouijit automation trigger file-inbox --payload "$f" --id "$f"; done
```

There are no payload filters. Filtering is the caller's (send only what matters) and the
instructions' (say what to ignore, as "Failed payments" ignores every Stripe event but a failed payment).

### One intake

Every source becomes a delivery with a source (Schedule, Ouijit event, CLI, URL), an id, a time and a
payload, and goes through the same steps:

1. **Dedupe** by id.
2. **Hourly cap**, 30 runs' worth an hour by default, set per automation. Past it, deliveries are refused.
3. **A bounded pending list** while a run is going: up to 100 deliveries, folded into the next run;
   further calls are refused (the CLI exits non-zero, the URL answers 429).
4. **The delivery log** records each one with its outcome: Accepted, Duplicate, Over the hourly cap,
   Refused (pending list full), or Skipped (its machine was offline). It answers "did my event arrive?"
   without opening a run.

A delivery for a machine that's offline is logged as Skipped, not as a failed run. Retrying is the relay's
job, not Ouijit's (Hookdeck-style store and retry); the retry that gets through is logged as Accepted, or
as a Duplicate by its id.

The page lists each trigger in plain words, with the endpoint's CLI line and URL under it (copy buttons;
the secret masked, with Rotate) and on the right when a schedule runs next ("Next at 10:55") or how long a
kept command has run ("Running since Dec 17").

## 3. Runs

- **One at a time.** Deliveries accepted during a run wait in the pending list (section 2) and wake the
  next run together; its "woke" names the first and counts the rest ("#418 asked for your review +1"). A
  schedule tick during a run is folded in the same way, never queued twice.
- **Command first.** With a command, each run starts by running it with `sh -c`, in the place below, in
  the same sandbox, with any payload in `OUIJIT_PAYLOAD` and what woke it in `OUIJIT_WOKE`.
  - Command only: Done on exit 0, its line the last line of output; Failed on a non-zero exit or the time
    limit.
  - Both: a non-zero exit is Failed and no agent wakes. Exit 0 with nothing on stdout is Done, "Nothing to
    do", and no agent wakes. Exit 0 with output wakes the agent, its preamble holding the output as
    untrusted data, and the run ends as the agent's does. The time limit covers the command and the agent
    together.
- **Fresh each time.** With instructions, a new agent session per run, with a preamble Ouijit writes: what woke it (each event's details, and any payload as untrusted data), where its notes are,
  that Ouijit doesn't deliver its results (it does with them what its instructions say), and that the
  notes are its memory. Then the instructions.
- **Where it starts.** A project's automation starts in the project's folder (no worktree). A standalone
  one starts in its own folder (`~/Ouijit/automations/<name>/`) unless you pick another, such as the
  machine's home.
- **Time limit** 15 minutes by default (editable). Past it the run is stopped and counts as failed. Only
  awake time counts: not time spent waiting on you (below), and not time the machine sleeps.
- **Not while asleep.** No run starts while the machine sleeps or in a dark wake (the few seconds macOS
  wakes a closed laptop for maintenance); what came due waits until it has been awake 90 seconds, then
  runs once, as a missed schedule does. Run now goes ahead. A run whose agent fails after the machine slept
  through part of it ends Interrupted, as does one cut off by ouid stopping (a restart, an update, a
  crash of ouid's own). Interrupted never counts toward Degraded or Failed: only the automation's own
  failures do.
- **Waiting on you.** A run whose agent asks for an approval or a question waits for you as any chat
  waiting on an approval does: the automation lists in Inbox as needing an answer, its row is bold, its
  page says the run is waiting on you, and you answer in the run's transcript. The run then carries on.
  Runs get no permission mode of their own; the agent asks or doesn't by the user's own settings.
- **How it ends.** Done or Failed, or Interrupted (above); while it waits on an approval it is Waiting on you (above).

| Ends as | Shown as | Goes to |
| --- | --- | --- |
| Done | The first line of the agent's final message; with no agent, the last line of the command's output, or "Nothing to do" when a check found nothing | History only |
| Failed | "gh isn’t logged in" with the failed mark | History; Inbox on entering Degraded or Failed |
| Interrupted | "Interrupted by sleep: …" or "Ouijit stopped during the run", tertiary | History only |

  Failed is only a crash, a timeout, an error or a command's non-zero exit, including one that kept it
  from starting. There is no
  report command: what a run found reaches you the way its instructions say.
- **Duration.** Each run's row shows how long it took. There's no cost or token count, as Chat has no
  limits or budget.
- **Transcripts** open read-only from the run's row: what woke it, the work folded to lines, its reply
  (the mock's `?part=page&run=r1045`). Done runs keep their transcript for 7 days; the rest for 90. The row stays.

## 4. States

| State | Means | Row, at its end | Row, its name |
| --- | --- | --- | --- |
| Active | Waiting for a trigger | The time (below) | Dim, as any row |
| Running | A run is going | The thinking glyph, no time | Dim |
| Paused | You paused it | Nothing | Faint, as an idle task |
| Degraded | The last run failed, or a kept command keeps restarting; it still runs | The time, then Inbox's failed mark | Dim |
| Failed | Paused by Ouijit after 3 failed runs in a row, or a kept command crashing 5 times in 10 minutes | Inbox's failed mark | Faint |

A run waiting on your answer makes the name bold in any state, as an unread row, until it's answered.

- **The mark** is one static icon, the Automations view's `lightning`, in the column a chat's bubble
  takes; the same for every trigger and every state (faint with the name when stopped). State is told
  only in the sidebar's existing language above, never by the mark: a countdown means nothing to a
  trigger that waits on an event or a call.
- **The time** is text, and only where it means something: the next run for an automation with a
  schedule ("in 4m"), else the last run ("9:14", as a list shows last activity). The tooltip spells it out
  ("Next run in 4m", "Last run 9:14"), with the machine for a standalone one.
- **Failing is never silent.** The first failed run puts it in Degraded, which lists it in Inbox, so a
  daily automation that breaks is seen the day it breaks, not after three. Auto-pause stays at 3 failed
  runs in a row whatever the schedule.
- Resume clears Failed and Degraded. Run now works in any state but Running; on a paused one it runs once
  and stays paused.
- The page's first line says the state in a sentence with its reason: "Paused after 3 failed runs in a
  row: gh isn’t logged in on this Mac."

## 5. Notes

- `notes.md` is the automation's memory: what it has seen, what it's waiting on. Every run gets its path,
  reads it first and rewrites it last. It's Ouijit's file, not the agent's, so switching agents keeps it.
- Ouijit keeps the notes as each run left them, so a bad run can be undone from its transcript (Restore
  notes from before this run).
- You can edit notes on the page (Edit). Notes can be poisoned by what a run reads (a PR body, a file in
  ~/Inbox): they're shown in full and every change is per run, so it's visible where it came from.

## 6. Where it shows

- **A project's, in the sidebar:** under its project, after the project's chats and before To do and
  tasks, in every view that groups by project. Bold while a run waits on you, as an unread row.
- **Standalone, in the sidebar:** where main chats are. Not in the Projects view (main chats aren't
  either); first and flat in the Automations view, as main chats lead the Chats view; under its machine in
  the Machines view, after that machine's projects, as terminals with no project are. Its menu starts with
  **Pin to top**, which puts it in the band under the pinned chats, where the Projects view shows it.
  Pinned, it leaves the Automations view's list, as a pinned chat leaves Chats (nothing shows twice).
  Pins are one ordered list of chats and standalone automations (`homeChat:pinned` widened).
- **Automations view:** last in the view dropdown, icon `lightning`. Standalone ones first, then each
  project's under its header, which already names a remote machine at its end. The view's + is "New
  automation".
- **Inbox:** only when a run waits on you or it fails, and always as things stand, never waiting to be
  opened. A run waiting on your answer lists it until the wait ends: answered, the run over, or the
  automation paused or deleted (which ends that run as Interrupted). Entering Degraded or Failed lists it
  once; it leaves when viewed or as soon as it's Active again (a run that succeeds, or Resume), and comes
  back on the next change of state, not on every failed run. `needsYou` in `list` and `get` is this. Listed with its project's avatar, as tasks are.
- **Chat:** follows the automations it creates, and is told (as for tasks it follows) when a run
  waits on an answer or the automation fails, so you can ask it to fix them.
- Nothing else notifies. Done runs are only in the history; a run that wants you to see something sends
  it where its instructions say.

## 7. Creating one

**By asking Chat** ("watch meza PRs and review the ones that need me"). Chat reads what's there, writes a
draft (in a project when the ask names one or comes from a project's chat; standalone otherwise, on the
machine Chat runs on), runs it once as a trial, and shows a card: the name with **Edit** and **Create**, then
instructions, triggers, where, and the trial's result (which opens its transcript).
Nothing is active until you press Create. Edit opens the same form the + opens.

- The trial is an ordinary run; only its notes are thrown away.

**From the Automations view's +:** a sheet with name, instructions, triggers, project (None by default),
machine, start folder (standalone only), sandbox (the default preselected) and agent, with Run a trial
and Create. A project's menu has New automation too, with the project set.

**CLI** (all JSON, as today; `--paused` creates without starting):

```
ouijit automation create "<name>" [--instructions -] [--run '<cmd>']   # at least one; --run "" on edit removes it
                         [--every 5m | --at "7:00" | --cron "<expr>"]...
                         [--on <event> [--in <project>] [--to <column>] [--change <change>] [--mine]]...
                         [--endpoint [--url [--listen machine|tailnet]] [--keep-running "<cmd>"]]
                         [--project <path>]            # omitted: standalone
                         [--machine <name>]            # default: this machine, or the project's
                         [--start-in <folder>]         # standalone: default ~/Ouijit/automations/<name>
                         [--sandbox host|nono|custom]  # default: the project's sandbox default; standalone:
                                                       # the default Chat and new terminals use
                         [--agent claude|codex|pi|opencode]
                         [--paused] [--trial]          # --trial: a draft plus its trial run, to confirm
ouijit automation list [--project <path>|--standalone] # → [{id, name, project|null, machine, state, next, last}]
ouijit automation get <id>                          # → its definition, state, triggers, notes
ouijit automation run <id>                          # Run now
ouijit automation pause <id> | resume <id>
ouijit automation edit <id> [same flags as create]
ouijit automation logs <id> [--run <run-id>] [--deliveries] [--kept] [--limit <n>]
                                                    # runs; one run's transcript; the delivery log; a kept command's output
ouijit automation trigger <name> [--payload <json>|-] [--id <key>]   # → {status: accepted|duplicate|capped|refused}
ouijit automation secret <id> --rotate              # → the new secret, once
ouijit automation delete <id>
```

Chat reaches for `create --trial` to draft (the card renders the draft), `list` and `logs` to answer
"what did the PR automation do today", and `pause`/`resume`/`run` when asked. It never creates an
active automation on its own.

## 8. Permissions and sandbox

A run is an ordinary agent session, as a task's or a chat's is, and has no rules of its own; its command
is an ordinary command in that same place. It runs on
the host or in a sandbox by the same default as everything else: the project's sandbox default
(`ouijit settings sandbox --default`), or for a standalone one the default Chat and new terminals use;
`--sandbox` overrides it per automation. It creates to-dos, stages drafts, messages chats
through the ouijit CLI, under the CLI access any session there has. A kept command runs the same way.
Ouijit sets no permission mode for a run: where the agent asks for approval, the run waits on you as a
chat would (section 3).

What's new is the endpoint's URL:

- Off until turned on, and reachable only from its machine until widened to the tailnet.
- A secret, shown once, sent as a bearer token, stored only as a hash, and rotatable.
- The payload reaches the run as data, wrapped as untrusted, so a leaked secret can start runs (up to the
  cap) but can't send instructions.

## 9. The design, as mocked

- Row: one line, 28px like every row: the mark, the name, and at the end the time and the sidebar's
  usual marks (section 4). No second line; the page has the rest.
- Page: a status sentence with Run now, Pause (Resume) and Edit; then Runs (each with its duration), Deliveries (for anything with an
  event or an endpoint), Instructions, Triggers, Where it runs, Notes, in the app's settings layout.
- Triggers: each listed in words; clicking one edits it in place. The last row, Add trigger, opens a menu
  of Schedule, Ouijit event and Endpoint (Endpoint only while there is none). Schedule is "Every" and a
  field; Ouijit event is the kind and its filters as pickers in a sentence ("A task moves in ouijit to In
  review"); Endpoint shows its CLI line, a checkbox for the URL (with the secret once, and where it's
  reachable from) and, folded, Keep a command running. The toolbar's Triggers radios open each of these
  (`?part=page&a=a-pr&t=add`, `t=schedule|event|endpoint|edit`); `&at=deliveries` scrolls to the log. Where it runs shows Project for a project's, Starts in for a
  standalone one, and Runs in: Host or Sandbox, from the default unless overridden.
- Standalone: the mark alone in the leading column, as a main chat's bubble is; pinned in the band
  (`?part=row`), first in the Automations view (`?part=view&pin=0`), under This Mac in Machines
  (`?part=machines`), its page at `?part=page&a=a-inbox`. `?part=page&a=<id>` opens any of the ten examples: schedules (a-ci, a-brief), a schedule with an event
  (a-pr), Ouijit events (a-handoff, a-asks, a-hooks, a-reviews), and endpoints called by a kept command
  (a-inbox, a-threads) or at a URL (a-payments).
- Chat: the draft is the transcript's decision card, marked with the automation's mark. Once created it
  settles to one line, "Created Review meza PRs", which opens it.
