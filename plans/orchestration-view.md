# Live orchestration view: plan

Brings the prototype into the app as the **Overview** panel.

- The prototype is the source of truth for the design: `now.html`, `common.js` and `busy.js` in
  `~/Library/Application Support/ouijit/chat/conversations/home-1797791542950-zx87xw8/orchestration/`.
- Its activity bars and pane are out (decision 4).
- `server.mjs` is only a stand-in for the data.
- This builds on `build-automations-686` and ships after ouid and Automations.
- Nothing is built until Prentice says so.

## Decisions

1. Overview is a new panel kind. It opens from the add-panel place and with `ouijit panel open overview`. It
   always shows the whole system, and it has no home in the sidebar.
2. A node's hover card has an Open action. Clicking a node folds or unfolds it.
3. It is fully live across machines from the first version. Each machine builds its own part and the Mac merges
   them. Automations on other machines show unconnected until the cross-machine reporting gap is fixed. That fix
   is its own task, not this one.
4. There is no activity pane for now. That rules out:
   - the `activity_spans` table;
   - the step ring;
   - activity history per machine;
   - the "Steps, last 6 hours" bars in hover cards.
5. Every task in progress or in review is shown, whether or not anything is open on it. To-do and done tasks
   are not.
6. Plain agent terminals are nodes, with no special work. They are expected to be rare.
7. GitHub is called once a minute per project with an open PR, and only while an Overview panel is open.

## What the prototype does, and what changes

- **The data.** `server.mjs` polls the CLI every 2.5 s, reads SQLite read-only, and runs `gh` and `git`
  itself. All of that goes. ouid already knows almost all of it, and it can push changes as they happen.
- **The tree.** `hierarchy()` (common.js) and `condense()`/`group()` (now.html) turn a snapshot into a tree.
  Both are kept in spirit as pure functions, rewritten in TypeScript and tested.
- **Layout.** `frame()` recomputes the whole layout on every animation frame. In the app, layout runs only
  when the tree or the panel's size changes, and frames only draw.
- **Hover cards.** They are HTML strings in the prototype. They become React components built from the app's
  own pieces.
- **Kept exactly from the prototype as it stands now:**
  - **Connectors.** A connector runs straight out of its parent as a trunk for about 55% of the gap. It then
    turns and fans out to each child. This is `curve()` with `q.from`. Siblings share the trunk.
  - **Packets.** They travel the trunk first, for the trunk's share of the length, then the turn. This is
    `along()`.
  - **Truncation.** Text that runs out of room is never cut with an ellipsis. It keeps its letters and fades to
    nothing over its last stretch, at most 32 px. This applies everywhere:
    - on the canvas, where `fit()` marks the room and `fillText` draws through a gradient clip;
    - in hover cards, with a CSS mask, `linear-gradient(to right, #000 calc(100% - 28px), transparent)`, and
      `text-overflow: clip`.
  - **Hover cards.** A card waits for the pointer to rest for 500 ms, or 150 ms when a card was showing within
    the last 400 ms. It then fades in. A press cancels the wait.

## Where it lives: the Overview panel

**The panel kind**

- `{ id, kind: 'overview' }` joins `TerminalPanel` in `components/terminal/panelTypes.ts`, with its icon in
  `panelIcon`.
- `CardPanel.kind` grows `'overview'`, so ouid keeps it with the card's other tabs between windows and
  relaunches, as a browser or plan tab is kept.

**How it opens**

- From the add-panel place, the new-tab picker (`NewTabPanel`).
- With `ouijit panel open overview [session-id]`:
  - `CliPanelKind` and `CliPanelShownKind` grow `overview`.
  - `cliPanelListener` maps it.
  - `panel list` reports it.
  - CLI_REFERENCE, cli.astro and llms.txt document it.
- Opening one where an Overview is already open brings that one forward, as with other kinds.
- It works on any card, Chat's own panels (`homeChatPanels`) included.

**What it shows.** Always the whole system. The card it sits on does not scope it.

**Opening the thing behind a node.** The hover card has an Open action, which goes there through the existing
`navigation.ts` helpers:

| Node         | Open goes to                    |
| ------------ | ------------------------------- |
| Task         | `activateTask` / `openTaskChat` |
| Project chat | `openProjectChat`               |
| Main chat    | Chat                            |
| Automation   | Its page                        |
| PR           | The PR panel                    |

That needs the card to take the pointer:

- It stays up while the pointer crosses from the node onto it, and closes once the pointer has left both.
- The prototype's cards ignore the pointer and so do not do this.

### Sizing inside a panel

A panel is anything from a split as narrow as 15% of the card up to full width (`panelFullWidth`).

- **Layout follows the panel.** It takes its width and height from a `ResizeObserver` on the panel, never from
  `innerWidth` and `innerHeight`. Everything the prototype sizes against the window moves to the panel's box:
  - the column gap, at most 300 px;
  - the last column's room;
  - tray widths and their columns of names;
  - the condensing threshold, which is 75% of the panel's height.
- **Folded counts.** A folded node's name is followed by one row of ticks, one 2.5 × 8 rounded tick per thing it
  holds: waiting (unread blue), failing (error red), working (thinking color), idle (grey, faded), in that order;
  past 24 each tick stands for several. The total follows the ticks.
- **Attention marks.** Waiting on the user is a filled blue dot; failing is the red crossed circle a failed check
  shows. The words stay "needs you".
- **Stacks cross nothing.** Among a node's children, a pull request built on one already placed above goes first,
  and one that something below is built on goes last; everything else keeps its order.
- **Columns by depth.** Something nothing follows starts in the first column; anything else sits one column right
  of what it hangs off. An automation shares the column of a chat that owns it, and a group's rows share the
  group's; an automation another one called sits one column right of its caller.
- **Automations as connectors.** Only what is recorded draws: an automation hangs off the automation whose run
  called for its latest delivery naming one, ahead of any chat following it, and a task no chat follows hangs off
  the automation whose run started it, else created it. A call back to something earlier in its own chain is a return rail: out of
  the caller's underside, level along a lane kept clear 40 px beneath everything the target leads to, and up into
  the target with a small arrowhead, stepping into the gap beside the column when something sits under the caller. There are as
  many columns as the longest chain.
- **Long lines stay clear.** A line reaching past the next column, such as a pull request's line from a second task
  further back, turns inside the first gap and runs level along its node's row. That node sits below everything
  already in the columns it crosses and keeps its row clear in them, its own parent included. Packets follow the
  same path.
- **Columns sized to their content.** A column is as wide as its widest node's words (the name, and its second
  line up to 200 px), kept between 70 and 280 px, plus 112 px for its lines to fan in (none after the last). Too
  wide for the panel, every column scales down, to no less than 150 px (120 px for the last), and past that the
  graph scrolls sideways. With room to spare, names capped at 280 px grow first (up to 520), then every gap gets up
  to 70 px, and the rest is margin with the graph centered. Text fades where it runs out of room.
- **Scrolling.** The panel scrolls both ways inside its own box.
- **Nothing to draw yet.** Until the background server answers, the panel says it is waiting for it; an older
  server answers that it has no Overview, and the panel says that instead. Each reconnect watches again, so the
  panel goes live by itself once the server updates.
- **Hover cards.**
  - They are portalled to the document and kept inside the window, not the panel. A card may overhang the
    panel's edge, because a narrow split would otherwise cut it off.
  - They are anchored to the node: below it and its words, or above when there is no room below.
- **Opening one.** `ouijit panel open overview` needs no approval, from a sandbox either: like a markdown
  panel it only shows, and nothing in it is readable back through the CLI.
- **Resizing.** A split drag or a full-width toggle resizes continuously. Layout is throttled to one pass per
  animation frame while that happens, and nodes ease to their new places as they do on any change.

### Where it mounts

- `TerminalBody` mounts only the active panel in the slot (browsers excepted). So an Overview mounts when its tab
  is active and the slot is open, and unmounts when another tab or the diff takes the slot.
- A card can be mounted behind others in a stack, or in a window that is hidden. Being mounted is therefore not
  the same as being seen. The panel counts as **showing** when all three hold:
  - it is mounted;
  - it intersects the viewport, checked with an `IntersectionObserver` on its element;
  - `document.visibilityState` is `visible`.
- Drawing, and watching (below), follow "showing", not mounting.

### More than one open at once

- Any number can be open: on different cards, and in Chat's panels as well as on a card.
- **Shared:** the snapshot. One renderer `orchestrationStore` holds it and its packets. Packets reach every
  panel.
- **Per panel**, keyed by panel id:
  - folds and spreads;
  - its scroll position.

  None of these are saved.

- **Drawing:**
  - One shared `requestAnimationFrame` ticker draws every showing panel in the same frame. It runs only while
    something on a showing panel moves.
  - Layout is computed per panel, because folds and size differ. It is cached until that panel's tree or size
    changes.

### Watching, counted across panels and machines

- **Leases from the renderer.**
  - The renderer holds one lease per showing Overview panel: `orchestration:watch(leaseId)` and
    `orchestration:unwatch(leaseId)`, with the lease id taken from the panel id.
  - ouid drops a lease not renewed within 30 s. ouid's calls carry no client identity, so expiry rather than
    the closing connection is what ends a lease whose holder went away.
  - So a crashed or reloaded window cannot leave ouid
    watching.
  - On `onResync` (ouid restarted), the renderer takes its leases out again.
- **What a watched ouid does.** While any lease is held it:
  - keeps the model current and pushes changes;
  - polls GitHub for projects with an open PR (decision 7);
  - holds one lease on each connected machine that has the model.

  That last lease is one per machine connection, however many panels are open. It is taken when the Mac's
  count goes from 0 to 1 and released when it goes back to 0.

- **Remote machines count the same way.** The Mac holds one lease there and renews it. A Mac that goes away
  stops renewing, so it cannot leave a machine polling GitHub.
- **When the last lease goes**, after a 10 s grace period so a tab switch does not churn:
  - ouid stops pushing;
  - the GitHub poll stops, unless an automation still listens;
  - remote leases are released.

  The model's in-memory state is dropped. The next watch rebuilds it.

## Data model

Each ouid builds a model of its own machine in `src/orchestration/` (ouid only). The Mac's ouid merges its own
part with each machine's part and pushes the merge to the renderer.

```ts
interface OrchestrationPart {
  host: string;               // 'local' for the Mac
  state: 'live' | 'unreachable' | 'older';   // 'older': that machine's Ouijit has no model to give
  chats: OrchChat[];          // main, project, task and automation-run chats, and agent terminals
  tasks: OrchTask[];          // every task in progress or in review, in every project on that machine
  automations: OrchAutomation[];
  prs: OrchPr[];              // the open or recently merged PR of each shown task that has one
  follows: { subject: string; chat: string }[];
  projects: { path; name; iconColor; iconUrl; iconTransparent }[];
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

Where each part comes from, in each machine's ouid. None of it polls the CLI.

| Piece                            | Source                                                                                                                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Chats and their status           | `chatHost.list()` for the starting set. After that, `chatHost`'s own session patches (`status`, `background`). Working means `stillWorking()`. Needs you means `status === 'awaiting'`.          |
| Agent terminals and their status | `ptyManager.getActiveSessions()` plus `hookStatusMap`, updated by `recordHookStatus`.                                                                                                            |
| Step text and subagents          | `chatHost` node events, subscribed in-process: the last top-level `tool_call` title, and `SubagentNode` with `status: running`. Nothing is stored.                                               |
| Context                          | `info.usage`, the same numbers `ContextUsage` shows.                                                                                                                                             |
| Follows                          | `getChatRepo().allFollowing()`, read again whenever `follow()`/`announce()` runs. This covers automation subjects, which `homeChat:changed`'s `following` map leaves out.                        |
| Tasks                            | The tasks DB: every project's tasks in progress or in review, read again on `taskEvents`, which is the source of `task:status` and the `cli:task-*` pushes.                                      |
| Automations                      | The automations service's `list` (state, next, last, needsYou, failingUnseen), read again on `onAutomationsChanged`. Run sessions map to their automation through `automationRepo.runBySession`. |
| PRs                              | The PR cache, below.                                                                                                                                                                             |
| Projects                         | The projects ouid already lists, with the icon fields `ProjectAvatar` takes.                                                                                                                     |

**Pushes**

- Changes go out as patches: nodes added, changed or removed, keyed by id, with a version.
- A full snapshot is sent only when a watch starts, or when a version gap shows one was missed.
- Each ouid coalesces to at most four pushes a second.
- Token-by-token `chat:event` appends never reach the model; it reacts only to status and node events.

**PR cache.** Today `prNews` polls the inbox every 60 s, only while an automation listens, and throws the
summaries away after diffing them. The changes:

- Keep the latest summaries per project.
- A held lease also makes it poll, for every project that has a shown task with a PR.
- The summary already has what the cards need:
  - title, state and draft;
  - additions, deletions and files;
  - checks state and review decision;
  - head and base ref, and merge queue.
- Stacks are derived: a PR whose `baseRefName` is another PR's `headRefName`, never through the default branch.
  `parentTaskNumber` stands in where one side has no PR.
- A task shows its whole stack. Its own PR keeps a solid line; one linked to two tasks is drawn once with a line
  from each. A PR in the stack that no task owns hangs off the nearest task in it on a dashed line, drawing only its
  own turn so the trunk stays solid. The task's card lists the stack, its own first.
- The general list is one `gh` call per project per minute, capped at 50 PRs. Whatever the tasks and their stacks
  need past that is one more query in the same poll: linked numbers, branch heads, and one step past each stack's
  known ends. A stack lying wholly past the list fills in a step a minute.

**Task git rows** (branch, into, last commit, ahead, behind, not committed):

- They are read only when a task's hover card opens, through `orchestration:task-git`, which runs git in ouid.
- A task on another machine is reached by its `ssh://` path through `routeCall` with no new code.
- Nothing watches worktrees.
- The branch and merge target come straight from the task row.

## Other machines

Decided: fully live in the first version, built as per-machine parts.

**What exists to build on**

- **Pushes come through.** The Mac's ouid dials each machine's ouid over SSH and relays every push with paths
  rewritten by `toLocal` (`machines.ts:894-906`). `task:status` and `chat:news` are kept back and fed to
  Mac-side listeners through `machineNews`; the model's pushes are kept back the same way.
- **Calls route.** A call naming an `ssh://` path or a known session id goes to its machine (`routeCall`).
- **Version checks.** Each ouid lists its handlers in its hello, and the Mac checks `hello.invoke.includes(...)`.
- **Ids.** Session ids are UUIDs, and task keys carry the `ssh://host/` path. Automation ids are slugs, unique
  only on their own machine.
- **Follows a Mac chat makes are recorded on the Mac**, and news comes back as `chat:news` and `task:status`.
  So lines from a Mac chat to work on another machine already hold.
- **A test harness exists.** `src/__tests__/integration/ouid/machines.test.ts` runs a second ouid behind a
  stand-in `ssh`.

| Piece                                                                                                                                                                                                                                                                                         | Size       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| **Per-machine parts merged on the Mac.** It holds a lease on each machine that has the model, takes its snapshot, and feeds its patches into that machine's part. Follows recorded on the Mac join Mac chats to nodes on other machines.                                                      | ~150 lines |
| **Patches instead of whole snapshots.** `toLocal` deep-copies every relayed value. Patches are used everywhere, the Mac's own part included.                                                                                                                                                  | ~100 lines |
| **Leases that lapse unless renewed.** See "Watching".                                                                                                                                                                                                                                         | ~20 lines  |
| **Packets from the Mac to a machine.** The forwarded call carries no sender, so the Mac's `runApi` forwarding branch emits the packet, and the remote leaves out its own for forwarded calls.                                                                                                 | ~25 lines  |
| **Machine-qualified automation ids.** In the model, `automation:<host>:<slug>` for other machines. The Mac's own keep their plain key, so today's follows still match.                                                                                                                        | ~20 lines  |
| **Disconnect and reconnect.** The part goes `unreachable`, its nodes stay put, their status words read "Not reachable", and no packets are drawn. On reconnect the Mac takes a lease again and the fresh snapshot replaces the part. A restarted remote ouid is covered by the same re-watch. | ~40 lines  |
| **A machine on an older release.** The hello shows it has no model. It is drawn as one row under its name: "On an older Ouijit. Update it to see its work."                                                                                                                                   | ~20 lines  |
| **Tests.** Two ouids through the existing harness: a remote chat working, its subagent, a follow on each side, a send each way, disconnect and reconnect. A second test covers an older machine showing as needing an update.                                                                 | ~1 day     |

**About 375 lines and 2.5 days.**

**What is permanent and what is relay**

- Permanent: the per-host parts, the patches and the renewed leases. None is ugly; the Mac is just the
  first part.
- The one awkward seam is the automation key. Follows still use `automation:<slug>`, so the model translates at
  the boundary until the cross-machine reporting gap is fixed.

**Left unconnected, on purpose.** An automation on another machine shows with no line:

- A Mac chat that creates one does not follow it: the follow is skipped on forwarded calls.
- `following()` drops automations it cannot find locally.
- A run on that machine has no channel back to the Mac.

The design draws only real follows, so this is honest. The fix is its own task, roughly 2 days, and is not
part of this one.

## Message packets

A packet is one event, `orchestration:message { id, from, to, at }`. It is pushed immediately, not coalesced.

**Where packets come from.** One hook point: `chatHost.prompt`, on whichever machine the message lands.

| Message                                                  | Sender                                                                                                                                                                                                                                             |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat send`, or `chat open --prompt` on an existing chat | The input carries `from`.                                                                                                                                                                                                                          |
| A new chat opened with a prompt                          | The router passes the opener it already records with `chatHost.openedBy`.                                                                                                                                                                          |
| Wake deliveries                                          | The mailbox delivers through `chatHost.prompt(id, { wake: true, ... })`. Each wake note carries the subject it reports on (`WakeNote.subject`, set where the follower is told), and the packet runs from that subject's node back to its follower. |
| Mac → another machine                                    | Emitted on the Mac, as above.                                                                                                                                                                                                                      |
| Another machine → a Mac follower                         | Lands in the Mac's mailbox, so it is the wake case.                                                                                                                                                                                                |
| Messages the user types                                  | No sender node, so not drawn.                                                                                                                                                                                                                      |

**When.** A packet is emitted when its message lands, not when it is posted. The mailbox holds a wake until the
recipient is idle.

**How it is drawn.** The renderer maps `from` and `to` through each panel's node index: session to task, run to
automation, folded to whatever holds it.

- If the two nodes share a connector, the packet travels it, trunk then turn, in either direction.
- If they don't, it draws the fading dotted line on the same curve.
- A message to a row in a group travels the group's connector, then down its rule, then into the row.

## Renderer

**Files, in `src/components/orchestration/`**

| File                | What it holds                                                               |
| ------------------- | --------------------------------------------------------------------------- |
| `OverviewPanel.tsx` | The panel: its sizing, the showing check, its lease and its per-panel state |
| `graph.ts`          | Snapshot to tree: follows, groups and condensing. Pure.                     |
| `layout.ts`         | Tree and panel size to positions: columns by depth, packing, trays. Pure.   |
| `curve.ts`          | The trunk-and-turn connector and `along()`. Pure.                           |
| `draw.ts`           | Canvas lines, packets, thinking marks, shimmer, and fade-out text           |
| `cards/`            | One card per kind: task, PR, automation, chat, group, subagent              |

**Store.** `orchestrationStore` (zustand) holds the merged snapshot, packets in flight, and per-panel view state
keyed by panel id.

**Drawing**

- A canvas draws:
  - lines and packets;
  - the four-square thinking mark, matching `StatusGlyph`'s timing;
  - the shimmer on grey status text, fading out at its end;
  - trays;
  - fade-out text.
- Marks are DOM elements over the canvas, so they are the app's own components:
  - `ChatTile` and `LoneBubble`;
  - `ProjectAvatar`;
  - `AutomationMark`;
  - the Phosphor `git-pull-request`, `stack`, `list-bullets` and `x-circle` icons, through `Icon`.
- Colors come from tokens through `themeManager.readToken`, refreshed on `subscribeTheme`.
- Not React Flow. This view has fixed columns, no dragging, per-frame edge animation, and a group rule and
  trunk routing that React Flow's edges would fight.

**Hover cards**

- React components, laid out per kind as the prototype's `cardHtml` does.
- They reuse:
  - `ContextUsage`;
  - `prFormat` (`stateBadge`, `checkOutcome`, `reviewStateLabel`);
  - `Icon`.
- Two small shared components are added, and existing inline copies are moved onto them where that is a
  straight swap:
  - `DiffCounts`, the green and red counts;
  - `BranchRow`, the branch and commit rows.
- Truncation is a mask fade, never an ellipsis.
- Each card has an Open action.
- A node's name and counts are part of its hover and click area.

**Condensing**, as in the prototype:

- Quiet tasks fold first, then quiet project chats, then working tasks that are not loud.
- Nothing that needs the user or is failing is auto-folded.
- Condensing is always on; folding or unfolding a node by hand overrides it for that node.

**Groups.** Six or more siblings of one kind share one group, condensed to a tray of names in columns.

- A group that holds more than its tray lists in five rows (tray columns × 5) is not listed at all. It becomes a
  live feed:
  - one thin bar dividing the group by state: waiting, failing, working, idle;
  - up to 6 rows for those waiting on the user or failing, counting anything folded into them;
  - up to 6 rows of the working ones' name and latest step, newest first, the newest easing in at the top.
- There is no "and N more" entry and no way to open the whole list. What a big group expands to beyond this is
  undecided.
- A spread group shows at most 12 rows. The rest stay inside the group, and its status counts them:
  "showing 12 · 5 more working · 3 idle".

## Performance at a few hundred nodes

- **Layout** runs per panel on a snapshot change, a fold, or a resize. It runs at most once per animation frame
  and is O(n) after the tree is built. The prototype relaid and searched node arrays every frame; that goes.
- **Frames**
  - Connectors are cached as `Path2D` per layout. Text widths are cached per font and string.
  - A frame strokes cached paths, then draws only what moves: packets, and thinking marks and shimmer on
    working nodes.
  - The shared ticker runs only while something on a showing panel moves.
- **Culling.** Only nodes inside a panel's scrolled viewport get a DOM mark and are drawn. Marks are recycled
  from a pool keyed by node id.
- **Volume**
  - Groups (from six siblings) and condensing keep the drawn count well under the total.
  - The benchmark is `?mock=busy&followed=1`: about 130 nodes, 90 tasks under one chat. It should hold 60 fps on
    an M1, both full width and in a half split, with two Overview panels showing.
- **ouid**
  - The model updates incrementally per event. It rebuilds in full only when a watch starts or on resync.
  - Nothing runs `json_extract` over `chat_nodes` as the prototype does.
  - No work happens with no lease held.

## What ships, in order

All of it is one PR into `build-automations-686`, or whatever that has merged into by then.

| #   | Phase                                  | Contents                                                                                                                                                                                                                                                                                                                                           | Estimate  |
| --- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| 1   | Model, leases and pushes (ouid, local) | `src/orchestration/`; leases renewed or lapsing, with the grace period; patches; `orchestration:message` from `from` and each wake note's subject; contract and preload entries; integration tests.                                                                                                                                                | ~3 days   |
| 2   | Other machines                         | Per-machine parts merged on the Mac; remote leases; the Mac-side packet for forwarded sends; qualified automation ids; unreachable and older rows; two-ouid tests.                                                                                                                                                                                 | ~2.5 days |
| 3   | The Overview panel                     | The panel kind, its picker entry and `ouijit panel open overview` with docs; sizing, showing and per-panel state; graph, layout, trunk connectors, canvas, marks; working state, step text, shimmer and fade-out text; packets; folding, groups and condensing; hover cards with Open; renderer tests; screenshots and a recording on `pr-assets`. | ~6 days   |
| 4   | PRs                                    | The PR cache gated by leases; PR nodes, stack brackets and PR cards; the task card's git rows via `orchestration:task-git`.                                                                                                                                                                                                                        | ~2 days   |

**Total: about 13.5 days.**

## Tests

**Unit** (`src/__tests__/orchestration*.test.ts`). `graph.ts`, `layout.ts` and `curve.ts` against a typed
fixture ported from `busy.js`. A few comprehensive tests, each walking one behaviour:

- A follow draws a connector, and an unfollowed task sits loose, grouped per project.
- Six siblings make one group, and spreading it keeps one connector. Opening a row shows its children and
  leaves the group alone.
- A group too big to list is a feed: those wanting the user first, then the working ones newest first, six of
  each at most, with no entry for the rest. A spread group shows twelve rows and counts the rest in its status.
- Condensing never folds anything that needs the user or is failing, and it folds quiet things first, against
  the panel's height.
- Columns go by depth: an unfollowed project chat starts the first column and moves right once a main chat
  follows it. A narrow panel scrolls rather than squeezing below the minimum.
- A line reaching past the next column runs level along its own row, which nothing in between takes.
- Stacked PRs are paired.
- A packet resolves through folds and groups to the node drawn, and its position runs trunk then turn.

**Integration** (`src/__tests__/integration/orchestration.test.ts`): a real DB and a real `chatHost`, with the
agent CLI faked at its boundary.

- `chat send` between two chats emits a packet and moves the follow.
- A turn ending wakes the follower and emits the reverse packet when it is delivered.
- A task moving to Done leaves the snapshot. A task in review with nothing open is in it.
- An automation run's session maps to its automation.
- With no lease held, nothing is pushed and GitHub is not polled. A lease not renewed lapses.

**Two machines** (`src/__tests__/integration/ouid/`): as in "Other machines".

**Renderer** (`src/__tests__/renderer/orchestration/`)

- The panel renders from a snapshot. Two panels keep separate folds.
- A hidden panel gives up its lease.
- Each kind's hover card appears after the rest delay and has Open.
- Clicking a node folds it and shows its counts. The condense control toggles.
- The canvas is not asserted, because jsdom has no canvas. The DOM marks and cards carry what is checked.

**Dev data.** `seedData.json` and `dev-db.mjs` get follows, an automation, and tasks in progress and in review,
so a fresh dev build has something to show.

**No e2e test.** A real-window probe checks frame rate on the busy fixture once, then is deleted.
