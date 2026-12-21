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

**A full-window page, as its own selection kind:** `{ kind: 'orchestration' }` in `appStore.selection`.

- It is not a sidebar view. The sidebar views are lists in a 260 px column, and this is a canvas that needs
  the whole window.
- It is not a panel on a card. It is about everything, not one card.
- It is reached from:
  - a fixed row in the sidebar footer, beside Settings;
  - the command palette;
  - a shortcut.
- It is restored on relaunch like any other selection. That means entries in `persistSelection`,
  `restoredSelection`, `selectionPath`, `navigationHistory`'s `Place` and `MainView`'s `Selected`.
- It is drawn as `PanelFrame`-style content beside the sidebar, so the sidebar stays usable while it is open.
- It works from any project and needs none selected.

Clicking a node folds it, as designed. Opening the thing a node stands for is open question 2.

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

**Remote machines.** Each ouid can build its own model. The local ouid asks each connected machine's ouid for
its snapshot and relays its pushes, rewriting paths with `toLocal` as `machines.ts` already does. In the first
cut this is open question 3.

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
   - The selection kind and its entry points.
   - Graph, layout, canvas, marks, working state, step text and shimmer.
   - Packets, folding, groups (condensed and spread), condensing and its control.
   - Hover cards for chat, task, automation, group and subagent.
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
5. **Remote machines**, if not in the first cut (question 3).

Phases 1–3 are one PR into `build-automations-686`, or onto whatever branch it has merged into by then.
Phase 4 can be the same PR or the next one.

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
