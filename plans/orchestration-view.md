# Live orchestration view: plan

Brings the prototype into the app. The prototype is in
`~/Library/Application Support/ouijit/chat/conversations/home-1797791542950-zx87xw8/orchestration/`
(`now.html`, `common.js`, `server.mjs`, `busy.js`). The design is signed off. This plan covers where the view
lives, where its data comes from, and the order it ships in. It builds on `build-automations-686` and ships
after ouid and Automations.

## What the prototype does, and what changes

- `server.mjs` polls the CLI every 2.5 s, reads SQLite read-only, and runs `gh` and `git` itself. All of that
  goes. ouid already knows almost all of it, and it can push changes as they happen.
- `hierarchy()` (common.js) and `condense()`/`group()` (now.html) turn a snapshot into a tree. Both are kept
  in spirit as pure functions, rewritten in TypeScript and tested.
- `frame()` recomputes the whole layout on every animation frame. In the app, layout runs only when the
  tree changes. Frames only draw.
- Hover cards are HTML strings. They become React components built from the app's own pieces.

## Where it lives

Decided: **a new panel kind, Overview**. There is no sidebar home and no selection kind of its own.

- It is a tab on a card, like a browser or markdown panel: `{ id, kind: 'overview' }` joins `TerminalPanel`
  in `components/terminal/panelTypes.ts`, with its icon in `panelIcon`.
- It is opened two ways:
  - from the add-panel place, the new-tab picker (`NewTabPanel`) that lists what a tab can become;
  - with `ouijit panel open overview [session-id]`. `CliPanelKind` and `CliPanelShownKind` grow `overview`,
    `cliPanelListener` maps it, and CLI_REFERENCE, cli.astro and llms.txt document it.
- It works on any card, including Chat's own panels (`homeChatPanels`), and goes full width with the card's
  existing `panelFullWidth`.
- It always shows the whole system. The card it sits on does not scope it.
- Folds and spreads belong to the panel. Each Overview panel has its own, keyed by panel id. They are not saved,
  and Show everything clears them.
- Each mounted Overview panel counts as one watcher in ouid. Two open panels share one model.

**Opening the thing behind a node.** Its hover card has an Open action, which goes there through the
existing `navigation.ts` helpers: `openTaskChat`/`activateTask`, `openProjectChat`, the automation page, the PR
panel. Clicking a node still folds or unfolds it. So the card takes the pointer: it stays up while the pointer
moves from the node onto the card, and closes when the pointer leaves both.

## Data model

ouid builds and owns one model: `src/orchestration/` (ouid only). It reads what ouid already holds in
memory and the DB, keeps a snapshot, and pushes changes.

```ts
interface OrchestrationSnapshot {
  version: number;
  chats: OrchChat[];          // main, project, task and automation-run chats, and terminals
  tasks: OrchTask[];          // in progress or in review, in every project; plus any task with a session open
  automations: OrchAutomation[];
  prs: OrchPr[];              // the PR of each task that has one
  follows: { subject: string; chat: string }[];
  projects: { path; name; iconColor; iconUrl; iconTransparent; machine }[];
}
interface OrchChat {
  id; kind: 'chat' | 'terminal'; role: 'home' | 'card' | 'automation';
  label; projectPath; taskNumber | null; automationId | null;
  agent; mode; sandbox; status: 'working' | 'needs-you' | 'idle' | 'failed';
  step: string | null;        // the newest top-level tool call's title, while working
  subagents: { id; title; agentType; startedAt }[];   // running ones only
  context: number | null;     // % used
  activeAt: number;
}
```

Where each part comes from. None of it polls the CLI.

| Piece | Source, in ouid |
|---|---|
| Chats and their status | `chatHost.list()` for the starting set. After that, `chatHost`'s own session patches (`status`, `background`). Working means `stillWorking()`. Needs you means `status === 'awaiting'`. |
| Terminals and their status | `ptyManager.getActiveSessions()` plus `hookStatusMap`, updated by `recordHookStatus`. |
| Step text and subagents | `chatHost` node events, subscribed in-process: the last top-level `tool_call` title, and `SubagentNode` with `status: running`. These are not stored; ouid keeps only the newest step per chat. |
| Context | `info.usage` (the same numbers as `ContextUsage`). |
| Follows | `getChatRepo().allFollowing()`, read again whenever `follow()`/`announce()` runs. This covers automation subjects, which `homeChat:changed`'s `following` map leaves out. |
| Tasks | The tasks DB, across every project, read again on `taskEvents` (the source of `task:status` and the `cli:task-*` pushes). |
| Automations | The automations service (`list`, which has state, next, last, needsYou and failingUnseen), read again on `onAutomationsChanged`. Run sessions map to their automation through `automationRepo.runBySession`. |
| PRs | A shared PR cache that grows out of `src/github/prNews.ts` (see below). |
| Projects | The projects the app already lists, with the same icon fields `ProjectAvatar` takes. |

**Push.**

- `orchestration:changed` carries the full snapshot with its `version`.
- ouid coalesces changes and pushes at most four times a second, and only while a client is watching.
- Watching is counted: the renderer calls `orchestration:watch` when the page mounts and `orchestration:unwatch`
  when it unmounts, so ouid does no work when nobody is looking.
- A full snapshot of a few hundred nodes is about 100 KB of JSON. Four a second is fine over the local socket.
  If profiling says otherwise, send patches keyed by id. The first version does not.
- Token-by-token `chat:event` appends never reach the model; it reacts only to status and node events.

**PR cache.** Today `prNews` polls the inbox every 60 s, only while an automation listens, and throws the
summaries away after diffing them.

- Keep the latest summaries per project.
- Let a watching view be a listener too, for projects where an in-flight task has a PR.
- The summary already has everything the cards need: title, state and draft, additions, deletions and files,
  checks state, review decision, head and base ref, and merge queue.
- Add `headRefOid` to `prSummaryFields`. That is a query change, not a new call.
- Stacks are derived: a PR whose `baseRefName` is another PR's `headRefName`. When neither is open,
  `parentTaskNumber` stands in.
- There is still one `gh` call per project per minute, capped at 50 PRs. No PR-per-task calls are added.

**Task git rows** (branch, into, last commit, ahead, behind, not committed) are fetched only when a task's
hover card opens, through one invoke, `orchestration:task-git`, which runs git in ouid. Nothing watches
hundreds of worktrees. The branch and merge target come straight from the task row.

**Remote machines.** Each ouid builds its own model, and the Mac merges them. See "Other machines" below
for what that takes and the decision still open.

## Message packets

A packet is one event: `orchestration:message { id, from, to, at }`. It is pushed immediately, not coalesced
into the snapshot.

- **One hook point: `chatHost.prompt`.** Every message that lands in a chat goes through it.
  - `chat send` and `chat open --prompt` on an existing chat: the input carries `from`, the sender's session.
  - A new chat opened with a prompt has no `from` today. The router passes the opener, which it already
    records with `chatHost.openedBy`.
  - Wake deliveries: the mailbox delivers through `chatHost.prompt(id, { wake: true, ... })`. The subject being
    reported on is carried from `mailbox.post` into that input as `wokenBy: subject`. The packet then runs
    from the subject's node (a task, a chat or an automation) back to its follower.
  - Messages the user types have no sender node and are not drawn.
- The packet is emitted when the message lands, not when it is posted. The mailbox holds a wake until the
  recipient is idle, so the packet arrives at the moment the recipient reads it.
- The renderer maps `from` and `to` through its own node index (session → task, run → automation, folded →
  whatever holds it). If the two nodes share a line, the packet travels it in either direction. Otherwise it
  draws the fading dotted bezier. Messages to a row in a group travel the group's connector, then its rule.

## Renderer

- **`src/components/orchestration/`**:
  - `OrchestrationView.tsx`: the page.
  - `graph.ts`: snapshot to tree; follows, groups and condensing. Pure.
  - `layout.ts`: tree to positions; columns by kind, packing, trays. Pure.
  - `draw.ts`: canvas lines, packets, thinking marks and shimmer.
  - `cards/`: one card per kind.
  - `ActivityPane.tsx`.
- **Store.** `orchestrationStore` (zustand) holds the latest snapshot plus the user's folds and spreads. Folds
  and spreads are per window, are not persisted, and are reset by Show everything.
- **Drawing.**
  - A canvas draws lines, packets, the four-square thinking mark (matching `StatusGlyph`'s timing), the
    shimmer on grey status text that fades out at its end, and trays.
  - Marks are DOM elements over the canvas, so they are the app's own components: `ChatTile` and `LoneBubble`,
    `ProjectAvatar`, `AutomationMark`, and the Phosphor `git-pull-request`, `stack` and `list-bullets` icons
    through `Icon`.
  - Colours come from tokens through `themeManager.readToken`, refreshed on `subscribeTheme`.
- **Not React Flow.** It is in the app for the terminal canvas, but this view has fixed columns, no dragging,
  and per-frame animation on edges. React Flow would re-render React for those, and its edge model fights the
  group rule and connector routing.
- **Hover cards.**
  - Each is a React component in a portal: it waits for a 500 ms rest, then fades in, and is anchored to the
    node.
  - They reuse `ContextUsage`, `prFormat` (`stateBadge`, `checkOutcome`, `reviewStateLabel`) and `Icon`.
  - Green/red counts and branch/commit rows exist only inline today. They become small shared components
    (`DiffCounts`, `BranchRow`), with the existing call sites moved onto them where that is a straight swap.
  - A node's name and counts are part of its hit area.
- **Condensing** is as in the prototype:
  - Quiet tasks fold first, then quiet project chats, then working tasks that are not loud.
  - Nothing that needs the user or is failing is auto-folded.
  - A top-left control shows everything or condenses again.

## Performance at a few hundred nodes

- Layout runs on snapshot change, fold or resize, at most four times a second. It is O(n) after the tree is
  built.
- The prototype recomputes layout and `find`s over node arrays every frame. That goes. It is the main cost at
  scale.
- **Frames:**
  - Edges are cached as `Path2D` per layout, and text widths are cached per (font, string).
  - A frame strokes the cached paths, then draws the animated bits: packets, thinking marks and shimmer for
    working nodes only.
  - `requestAnimationFrame` runs only while something moves (a working node, a packet in flight, or positions
    easing). Otherwise the canvas is idle.
  - It pauses when the page is not selected or the window is hidden.
- **Culling.** Only nodes in the viewport get a DOM mark and are drawn. The page scrolls, and marks are
  recycled from a pool keyed by node id.
- **Volume.** Groups (six or more siblings) and condensing keep the drawn count well under the total. The
  `?mock=busy&followed=1` case (about 130 nodes, 90 tasks under one chat) is the benchmark, and it should hold
  60 fps on an M1.
- **ouid.** The model updates incrementally on each event. A full rebuild happens only on watch and resync.
  Nothing runs `json_extract` over `chat_nodes` the way the prototype does.

## What ships first, and what later

1. **Model and push (ouid).**
   - `src/orchestration/`, the watch/unwatch and `orchestration:changed`/`orchestration:message` pushes, the
     `from`/`wokenBy` plumbing through `chatHost.prompt` and the mailbox, and contract and preload entries.
   - Integration tests.
2. **The view.**
   - The Overview panel kind, its picker entry and `ouijit panel open overview`.
   - Graph, layout, canvas, marks, working state, step text and shimmer.
   - Packets, folding, groups (condensed and spread), condensing and its control.
   - Hover cards for chat, task, automation, group and subagent, each with Open.
   - Screenshots and a recording on `pr-assets`.
3. **PRs.**
   - The shared PR cache and `headRefOid`.
   - PR nodes beside tasks, stack brackets, PR hover cards, and the task card's git rows via
     `orchestration:task-git`.
4. **Activity pane.** It starts collapsed, as designed, so it can come last. It needs history nobody keeps today:
   - ouid records working spans per session from the same status events (chats and hook terminals). The spans
     go in a small `activity_spans` table, pruned after 7 days, for "Agents working today".
   - Steps go in a 30-minute in-memory ring for "Last 30 minutes".
   - User sends come from `chatHost.prompt` with no `from` and no wake.
5. **Other machines**, if they are not in the first cut. See "Other machines".

Phases 1–3 are one PR into `build-automations-686`, or onto whatever branch it has merged into by then.
Phase 4 can be the same PR or the next one.

## Other machines

Prentice wants the first version fully live across machines, if that does not add bad complexity. What follows
is from reading `src/ouid/machines.ts`, `src/chat/wake.ts`, the router's forwarding branch and the existing
two-ouid tests.

### What exists to build on

- **Pushes already come through.** The Mac's ouid dials each machine's ouid over SSH. Every push from that
  machine is passed on to the app with its paths rewritten by `toLocal`, except a few channels that are kept
  back (`machines.ts:894-906`).
  - A new channel is relayed automatically, but it goes straight to the app. It does not pass through the Mac's
    own model.
  - `task:status` and `chat:news` are kept back and fed to Mac-side listeners through `machineNews`. That is
    the pattern for feeding a model on the Mac.
- **Calls already route.** A call whose first argument is an `ssh://` path or a known session id goes to its
  machine (`routeCall`, `remoteCall`).
- **Version checks exist.** Each machine's ouid lists its handlers in its hello, and the Mac checks
  `hello.invoke.includes(...)` before using newer ones (`chat:news-since`, `chat:list-cards` with
  `olderOuid.ts`).
- **Ids are mostly unique.** Session ids are UUIDs, and task keys carry the `ssh://host/` path. Automation ids
  are the exception: they are slugs, unique only on their own machine, and `automation:<slug>` names no host.
- **Follows a Mac chat makes are kept on the Mac.** When a Mac chat starts or messages work on a machine, the
  follow goes in the Mac's database. News comes back as `chat:news` and `task:status`, so those lines and wakes
  already work across machines.
- **There is a real test harness.** `src/__tests__/integration/ouid/machines.test.ts` runs a second ouid behind
  a stand-in `ssh`.

### 1. What fully live needs, piece by piece

| Piece | Size | Reuses |
|---|---|---|
| **Per-machine parts, merged on the Mac.** Each ouid builds the same model for its own machine. The Mac's model holds one part per host, with its own as one of them. The Mac watches each connected machine that has the model, takes a snapshot, then feeds that machine's `orchestration:*` pushes into its part. These are kept back in the relay switch, as `task:status` is. Follows recorded on the Mac join the Mac's chats to nodes on other machines. | ~150 lines | the connection and hello check, `remoteCall`, `toLocal`, the `machineNews` pattern |
| **Changes as patches, not whole snapshots.** `toLocal` deep-copies every relayed value, and a few-hundred-node snapshot at 4/s per machine is waste. Every ouid, the Mac's included, pushes changed nodes keyed by id, with a full snapshot only on watch. | ~100 lines, and it replaces the full-snapshot push in the plan | — |
| **Watching tied to the connection.** A machine stops counting the Mac as watching when the Mac's connection to it closes, so a crashed Mac cannot leave it working. | ~20 lines | the ouid server's client tracking |
| **Packets.** See the next table. | ~25 lines | — |
| **Activity history.** Each machine records its own spans in its own database. When the pane opens, the Mac asks each machine for today's spans and the last 30 minutes. | ~50 lines | `routeCall` |
| **Host-qualified automation ids in the model.** | ~20 lines | — |
| **Disconnect and reconnect.** Covered under hard edges. | ~40 lines | — |
| **A machine on an older release.** Covered under hard edges. | ~20 lines | — |
| **Tests:** two ouids through the existing harness. One test walks a chat on the remote working, its subagent, a follow on each side, a send in each direction, a disconnect and a reconnect. A second checks that an older machine shows as needing an update. | ~1 day | `machines.test.ts`, `ouidProcess.ts` |

**Packets, by where each comes from:**

| Packet | Where it comes from | Cost |
|---|---|---|
| Between two chats on the same machine | That machine's hook. Its packet is relayed. | Free |
| Mac → machine | The Mac's `runApi` forwarding branch, which already knows the caller and the target. The remote suppresses its own packet for forwarded calls, which would have no sender. | ~25 lines |
| Machine → Mac follower | Arrives as `chat:news`, then lands in the Mac's mailbox and `chatHost.prompt`. It is drawn by the hook already planned. | Free |

**PRs and task git on a machine.**

- PR summaries come from that machine's own PR cache, so they need `gh` signed in there, as the PR panel does
  for that project today.
- `orchestration:task-git` takes the task's `ssh://` path, so it routes to the machine without new code.

**Total: about 450 lines and 3 days**, on top of the local-only plan.

### 2. Hard edges, and what each costs

- **Work that crosses machines.**
  - A Mac chat following a task or chat on a machine: **works**, as above. Its line is drawn from the Mac's
    database to the node in that machine's part. No cost.
  - A Mac chat messaging a machine: the remote never learns the sender, because the forwarded call carries
    none (`ForwardedCall` has only `fromSandbox`). So the packet is drawn from the Mac side, as above. That
    costs ~25 lines.
  - **Automations on another machine (the night-shift gap):**
    - A Mac chat that creates one does not follow it: the follow is skipped on forwarded calls.
    - `automation:<slug>` names no host, and `following()` drops any automation it cannot find locally.
    - A run on night-shift cannot reach a Mac chat at all: night-shift has no connection back to the Mac.
    - So those automations appear **unconnected**. That is true to what is real, and the design draws only real
      follows.
  - **Fixing the gap is separate work** in `wake.ts` and the forwarding path, and is not part of this view.
    Roughly 2 days, and its own design question: a run on another machine reaching back to the Mac needs a
    channel that does not exist.
- **A machine on an older release.** It has no model to give, and the hello shows it. It is drawn as one row
  under its name, "On an older Ouijit. Update it to see its work", which is ~20 lines. Building its model on
  the Mac from older calls, as `olderOuid.ts` does for card lists, is possible but would mean a second copy of
  the model fed differently. Not worth it, because the app already offers the update.
- **Disconnect and reconnect.**
  - On close, that machine's nodes stay where they are, with "Not reachable" as their status words, and no
    packets.
  - On reconnect, the Mac watches it again, and the fresh snapshot replaces its part.
  - A restarted remote ouid loses its watchers, which the re-watch covers.
  - The renderer needs nothing new; the Mac's ouid does it all. ~40 lines.
- **Ids colliding across machines.**
  - Sessions and tasks don't collide.
  - Automation ids do. In the model they become `automation:<host>:<slug>` for other machines. The Mac's own
    keep their plain key, so follows recorded today still match. ~20 lines.

### 3. What this adds for good, and what is only relay

**Relay only:** the packets, the PR and git calls, activity fetched per machine, and the older-release row.

**Permanent:**

- The model is a set of per-host parts merged on the Mac, not one list.
- Changes are pushed as patches.
- Watching is counted per connection.

None of that is ugly: the Mac is simply the first part. Patches are what the plan would end up needing anyway
past a few hundred nodes.

**The ugly part is the automation key.** Follows still use `automation:<slug>`, while the model has to qualify
it for other machines. That is a translation at the seam, and it stays until the night-shift gap is fixed
properly. It is small, but it is the one place where the view knows more than the follow system does.

### 4. The cheaper alternative: other machines from what the Mac already hears

The Mac's ouid already receives every machine's `chat:event` (status, nodes and subagents), hook statuses,
automation changes and task moves. A Mac-only model could build other machines' nodes from those, plus
`chat:list-live`, `automations:list` and a forwarded task list.

- **Cost:** ~1.5 days. No code on the remote, so older releases work too.
- **What Prentice would not see:**
  - **Follows made on the machine itself.** A project chat on devbox following its own tasks lives in devbox's
    database, which nothing sends to the Mac. So those tasks would sit unconnected even though they are followed.
    This is the main loss.
  - Packets between two chats on that machine wherever the message carries no sender. Wakes don't, and neither
    do opening prompts.
  - Any activity history for that machine.
  - Its PRs, unless the Mac makes forwarded inbox calls itself.
- **What it adds:** a second way to feed the model, from raw events, alongside the in-process one. That
  duplicate is worse to keep than the per-machine parts.

### 5. Recommendation

**Fully live in the first version, built as per-machine parts from day one.**

- About 3 days on top of the local-only plan.
- A machine on an older release is drawn as one row asking for an update.
- Remote automations stay unconnected until the night-shift gap is fixed as its own task.

The cheaper path saves about a day and a half, but it misses the follows on the machine itself and leaves a
second way of feeding the model to remove later.

## Tests

- **Unit (`src/__tests__/orchestration*.test.ts`).** `graph.ts` and `layout.ts` against fixtures built from
  `busy.js`, ported into a typed fixture. A few comprehensive tests, each walking one behaviour:
  - A follow draws a line, and an unfollowed task sits loose, grouped per project.
  - Six siblings make one group; spreading it keeps one connector; opening a row shows its children and
    leaves the group alone.
  - Condensing never folds something that needs the user or is failing, and folds quiet things first.
  - Columns by kind, with PRs and subagents right of their owner.
  - Stacked PRs are paired.
  - A packet resolves through folds and groups to the node drawn.
- **Integration (`src/__tests__/integration/orchestration.test.ts`)**, against a real DB and a real
  `chatHost` with the agent CLI faked at its boundary, as the existing chat tests do:
  - `chat send` between two chats emits a message from → to and moves the follow.
  - A turn ending wakes the follower and emits the reverse packet when it is delivered.
  - A task moving to Done drops its follow from the snapshot.
  - An automation run's session maps to its automation.
  - Nothing is pushed while unwatched.
- **Renderer (`src/__tests__/renderer/orchestration/`)**:
  - The page renders from a snapshot.
  - Each kind's hover card shows its rows after the rest delay.
  - Clicking a node folds it and shows its counts.
  - The condense control toggles.
  - Canvas drawing is not asserted, since jsdom has no canvas. The DOM marks and cards carry what is checked.
- **Dev data.** `seedData.json` and `dev-db.mjs` get follows, an automation and in-flight tasks, so the view
  has something to show in a fresh dev build.
- **No e2e test.** A real-window probe checks frame rate on the busy fixture once, then is deleted.
