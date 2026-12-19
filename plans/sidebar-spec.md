# Sidebar redesign spec

Status: design decided, not built. Visual source of truth is the mock in
`plans/mocks/sidebar-v5/` (run `npx vite --config plans/mocks/sidebar-v5/vite.config.mts`, port 5696;
`?view=projects|inbox|machines|tags|tasks|chats`, `&states=1` for every row state labeled,
`&theme=light`, `&menu=view`). Every behavior below has a staged scene: open
`http://localhost:5696/?scene=overview` and click through the scene list on the right (Dark/Light at
its top), or go to `?scene=<id>` directly; ids are in `scenes.ts`, and section 13 maps them.
Where this spec and the mock disagree, the mock wins on looks and this
spec wins on behavior; flag the mismatch rather than guessing.

Mock files:

- `sidebar.tsx`: layout, band, view picker, views, rows, headers, menus
- `pins.tsx`: project-chat ordering and the 3D bubble (geometry, mask)
- `mock.css`: the bubble's color tokens (`--b3-*`)
- `structure.tsx`: view icons
- `thinking.tsx`: the thinking glyph (today's, unchanged)
- `avatar.tsx`: project avatars (Depth 2 tiles, from PR #389)
- `data.ts`: sample data and the `?states=1` labels
- `scenes.ts`: the staged scenes (`?scene=`) and their data
- `README.md`: precedent research for the band

## 1. Purpose and principles

The sidebar shows everything the user has going on (chats, tasks, terminals) in one place, sliced
by a view the user picks, with one chat always on top.

Default rule for everything this spec doesn't change: **today's behavior stays.** Where a section keeps
today's behavior it says "as today" and cites the code; where it changes it, it names the user decision
(section 12) or rule below that changed it.

Rules (from the user; they override defaults):

- Lowkey. No status dots, lights, pills, badges, counts, eyebrows or colored state. The one exception is
  today's thinking glyph (`StatusGlyph status="thinking"`, purple), which the user chose to keep.
- State is shown in words or weight, or not at all. Healthy and idle show nothing.
- Flat. At most one level under a header. No nested trees. The one exception is a task's sessions, listed
  right under it as today (section 6).
- Nothing appears twice in the sidebar at the same time.
- System sans only, spacing and weight for hierarchy. No monospace, serif or cards.
- American English in all strings.
- Don't invent specifics: no "needs you"/"failed" words, no extra suffixes, no new dimming rules beyond
  what's below.

## 2. Structure

Top to bottom, inside the existing sidebar column (width unchanged, 264px in the mock):

1. Window chrome row, 72px (changed, section 14): **Hide sidebar** first, its left edge 88px from the
   window's edge (the traffic lights end at about 76px), then **Search** and **New chat** at the row's
   end, Search first. All three are 36px `HEADER_BUTTON`s with 20px icons (`sidebar-simple`;
   `magnifying-glass`, accessible name `Toggle search`; New chat is Phosphor `note-pencil`, added to
   `iconMap`), each with a `TooltipButton`. With Chat off (section 3) only New chat hides; Search stays
   at the row's end. **Back and Forward move to the content's title bar** (`TitleBarReact`):
   `HistoryArrows` before the title at the bar's left, as today when the sidebar is hidden. The content
   bar has no Search. Hide sidebar sits exactly where Show sidebar sits on the content bar when the
   sidebar is hidden (`leftPad` 88), and the arrows are on the content bar either way, so neither moves
   when the sidebar opens or closes. With the sidebar hidden, Search is reached by its shortcut, and New
   chat from the Chat page and `/clear`.
2. **The band.** Fixed; never scrolls with the view. Holds only the pinned chats (section 3), in pin
   order. Padding: 10px sides, 4px top, 12px bottom. With no pins, or Chat off, there's no band at all.
3. **Seam** where the band ends: the existing `.pane-seam-top` treatment (1px `--seam-cut` + 1px
   `--seam-catch`), drawn at the top of the picker row so it stays put while the view scrolls. No band,
   no seam: the picker row sits right under the title bar row, as the sidebar's first line.
4. **View area.** Scrolls (scrollbar hidden), 16px bottom padding. Its first row is the **picker row**
   (decided, section 14): the view picker (section 4), inset 4px from the rows' left edge, and the view's
   `+` (a 24px `ROW_BUTTON`, always visible when the view has one; section 4) at the line's right end,
   4px in from the edge like rows' hover buttons. The row belongs to the view, so it sits below the seam.
   It's `position: sticky; top: 0`, full width, filled with the sidebar's own background
   (`--sidebar-bg`) so rows scroll under it without showing through, stacked just under the pane seam
   between sidebar and content (`z-index: 1`). Padding: 12px top under the band (4px with no band, the
   band's own top inset), 12px bottom before the first row. Same place in every view.
5. Footer: Settings alone, above `.pane-seam-top`. Add project moved to the Projects view's + (section 4).

Width, hiding and opening (all as today, `stores/uiStore.ts`, `components/SidebarReact.tsx`,
`components/sidebar/sidebarShown.ts`):

- Width 264px by default, resizable 200–480px with the `ResizeHandle` at the right edge, saved as
  `ui:sidebar-width`. No narrow mode. At 200px the picker row still fits: the picker trigger keeps its icon and
  caret and its label truncates (`max-w`, `truncate`), the view's + stays at the line's end, and row titles
  fade out with `FadeLine`.
- Shown until the user hides it; before they choose, it opens once there's a project or a clone
  (`ui:sidebar-shown`, `choice ?? hasProjects`). So on first run with Chat on and no project the sidebar
  stays hidden (as today) and the Chat page is on screen anyway; the pinned chat is there when the sidebar
  is opened.
- Hidden: the 10px edge strip at the window's left edge (hover or focus shows a 2px accent line; click
  opens and saves), the title bar's Show sidebar button, and Hide sidebar in the window chrome row. No
  hover peek. Settings hides it while open.

Keyboard focus order (Tab), top to bottom: the chrome row's Hide sidebar and New chat, each pinned chat, the view picker, the view's +, the view's rows and header buttons in list order, then the footer. As today there's no arrow-key
movement between rows and no roving tab index. Rows' and headers' hover buttons are reachable while their
row has focus (`focus-within`, as today's headers).

The picker never moves within a session: whatever the view, it sits in the same place, and it never
scrolls away (it moves only when pins are added or removed). Today's Chats section (`ChatGroup` in `components/SidebarReact.tsx`)
and the Projects/Tags tablist in `TreeSection` are replaced by the band and the picker; the Chats
view lists what the section used to.

## 3. Pinned chats

### UX

- Each pinned chat is a row in the band: the 3D bubble alone in the leading column, then the title.
  Same row metrics and states as any main chat row (section 6). Order is pin order; pinning appends.
- Many pins: the band shows up to 5 pinned rows (140px); past that the pin list scrolls inside the
  band (scrollbar hidden, its bottom 20px fading out), so the picker row and the view always keep their
  room. This is how today's Chats box caps its rows; scrolled down, the top 20px fades too.
- The selected pin is always in sight: when a pin past the fifth is selected (clicked elsewhere, or
  switched to on the Chat page), the band's list scrolls just enough to show it.
- An unread or waiting pin out of sight below: the bottom fade carries the words "Unread below" (12px,
  weight 600, full color, at the title column). Clicking them scrolls the list to that pin. They go when
  no bold pin is out of sight. Nothing is shown for pins above (the user scrolled past them). Pins never
  also appear in Inbox.
- Home chats can be waiting: a question from a task the chat follows is routed to it (today's
  `useWaitingCount`, `components/waiting/placement.ts`). Waiting and unread both show bold; home chats
  have no failed state.
- Clicking opens it. Hover: More (•••) replaces the end slot. Right-click or •••: Unpin (icon `x`),
  a separator, Rename, Delete.
- Every unpinned main chat's menu starts with "Pin to top" (icon `arrow-up`) and a separator, then
  Rename, Delete. Pinning moves it from the Chats view to the end of the band.
- Reorder: drag a pinned chat within the band, with today's dnd-kit setup used for projects
  (`SidebarReact`: `PointerSensor` with 5px activation, `SortableContext`, vertical strategy); the
  row moving is drawn at 50% opacity, and the new order is saved. Only within the band; dragging
  doesn't pin or unpin. Pointer only, as today's project reorder (no `KeyboardSensor`); from the
  keyboard, order is changed by unpinning and pinning again.
- New chat: the compose button at the end of the window chrome row (decided, section 14; the Slack,
  Notes, Mail and ChatGPT pattern), and the Chats view's + (section 4). Either way the new
  conversation is on screen (selected) and not pinned: it's listed first in the Chats view as "New chat"
  until it gets a title. An untitled conversation is listed only while it's the
  current one; today's filter hides it always (new: show it while current).
- A pinned chat never also appears in the view area: the Chats and Inbox views leave pinned chats out.
- No pins: no band and no seam; the picker row is the sidebar's first line under the title bar row, and
  New chat stays in the chrome row. With Chat off: no pins, no New chat in the chrome row, and the Chats view has no +.
- Only main (home) chats can be pinned. Project chats already have a fixed place (first under their
  project, in every view), and pinning them would pull them out of their project or list them twice.

### System

Facts today (file references are to `src/`):

- Home conversations are `chat_sessions` rows with `role = 'home'` (`chat/model.ts` `ChatRole`,
  `chat/homeChat.ts` `isHomeChat`), ids `home-…`, titles in `info.label`. Trash sets `trashed_at`;
  purge deletes the row. No "main", "primary" or "pinned" conversation exists.
- The conversation Chat shows is `homeChat:current` in `global_settings`: the one chosen last, else
  the newest created, else a new one (`currentHomeChatId`). Trashing the current one moves current to
  the newest created remaining chat, or a new one.
- The renderer gets `HomeChatState { currentId, chats, following }` over `homeChat:changed`;
  `chats` is sorted by `activeAt` (most recently active first) and hides untitled "New chat"s.
  `useHomeChatStore` adds the renderer-only `unread` set.
- Chat is off by default (`chat:enabled`). With Chat off there are no home conversations to show.
- Project chats are `role = 'card'`, `task_id = null`; task chats are `role = 'card'` with a task.
- Follows (`chat_subscriptions`) are shown in the chat pane (`ManagedTasks`), not the sidebar. This
  redesign doesn't change them.
- Home conversations have no CLI or HTTP surface today beyond `ouijit chat restore`; listing,
  switching, renaming and trashing are Electron IPC only (`homeChat:*`).
- Today's project reorder uses `@dnd-kit/core` and `@dnd-kit/sortable` in `SidebarReact`, saved with
  `window.api.reorderProjects`.

Pins (new):

- New setting `homeChat:pinned` in `global_settings`: a JSON array of home chat ids, in pin order.
- `pinnedHomeChatIds()` in `chat/homeChat.ts` reads it and drops ids that aren't live home chats
  (trashed, purged or unknown). It never adds ids on its own except on first run.
- First run with Chat on: when `startHomeChat` creates the first conversation and `homeChat:pinned`
  has never been written, it's set to `[thatId]`. The pinned chat shows "New chat" until it has a
  title; the untitled filter doesn't apply to pinned chats.
- Pin: append the id (no-op if present). Unpin: remove it. Reorder: write the new array.
- Switching conversations on the Chat page changes `homeChat:current`, never the pins.
- Trashed (the sidebar's Delete, `trashHomeChat`): its id is removed from `homeChat:pinned`. Nothing
  is pinned in its place, so the band can end up empty. Restoring it doesn't pin it again. Today's
  trash-of-current behavior (choose another current, or create one) is unchanged; the new current
  isn't pinned.
- Purged: same as trashed (it was trashed first).
- Closing: home chats have no close today (they keep running), so there's nothing to handle.
- Chat turned off: the pins hide; `homeChat:pinned` is kept for when it's turned back on.

Data, IPC and API changes:

| Change | New or existing |
| --- | --- |
| `homeChat:pinned` setting, an ordered id array (`HOME_CHAT_SETTING_KEYS.pinned`) | new |
| `pinnedHomeChatIds()`, the first-run pin and the trash hook in `chat/homeChat.ts` | new |
| `HomeChatState.pinnedIds: string[]` (and in `useHomeChatStore`) | new field on an existing type |
| IPC `homeChat:pin(id)`, `homeChat:unpin(id)`, `homeChat:setPinned(ids)` (reorder) | new |
| `ouijit settings chat --pin <chat-id>` and `--unpin <chat-id>`; `pinned` (array) in `GET/PUT /api/chat-settings` | new options on an existing command and route |
| `homeChat:current`, `homeChat:switch`, `trashHomeChat`, `restoreHomeChat`, the `unread` set | existing, unchanged |

Clicking a pinned chat does what clicking a chat in today's Chats section does: `homeChat:switch`
to it and show the Chat page.

## 4. View picker

- A trigger built like `SettingsTrigger` (`btn-secondary btn-compact`, `gap-1.5`, caret-down 12px)
  with the current view's icon (14px) before its name.
- Opens a `MenuPopover` (`placement="bottom-start"`, width 176px) of `MenuItem`s, each with its view
  icon (14px slot) and a check on the current one. Never tabs or segmented controls.
- Order and icons (Phosphor regular, from `@phosphor-icons/core`, the set `src/utils/icons.ts` uses;
  add the missing ones to `iconMap`):

| View | Icon | In `iconMap` today |
| --- | --- | --- |
| Projects | `folder-simple` | no, add |
| Inbox | `tray` | no, add |
| Machines | `desktop` | yes |
| Tags | `tag` | yes |
| Tasks | `list-checks` | yes |
| Chats | `chat-circle` | yes |

- The chosen view persists across launches (section 9).

### The view's +

The `+` at the end of the picker's line belongs to the view showing (decided, section 14). Its tooltip
(`TooltipButton`, below) and accessible name are its action. Where the view has nothing to make, it's
hidden and the line holds just the picker.

| View | + does | Tooltip and label | Hidden when |
| --- | --- | --- | --- |
| Projects | Today's Add project flow (the footer's `onAddProject`, which it replaces); each + makes the thing at its view's level, and new tasks stay on each project header's hover + | "Add project" | never |
| Inbox | nothing | none | always |
| Machines | Today's add-machine flow (T-660: `openAppSettings('Machines')`, `requestAdd()`) | "Add machine" | never |
| Tags | A name field ("New tag", today's `RenameField` look) first in the list; Enter tags what's on screen with it and it sorts into place as a group holding that item; Escape, blur or an empty name cancels | "New tag" | what's on screen can't be tagged (a main chat, or nothing) |
| Tasks | Opens the new-task sheet (`openSheet(null, path)`) in the project of what's on screen, else the project a task was last made in; the sheet's `ComposerProjectPicker` changes it | "New task in ouijit" | no reachable project |
| Chats | A new main chat, unpinned (section 3) | "New chat" | Chat is off |

Out-of-reach projects are skipped when picking the default project (their New task is disabled, section
10). The view's + replaces the Machines view's "Add machine…" row and the footer's Add project.

## 5. Views

Common to every view: one level of headers at most; groups collapse (section 9); rows are the row
types in section 6. "Tile" below means the row leads with its project's avatar (a terminal with no
project leads with the `terminal-window` icon, tertiary). Rows from a machine that's out of reach are
dimmed in every view (section 10).

What each view lists:

| | Projects | Inbox | Machines | Tags | Tasks | Chats |
| --- | --- | --- | --- | --- | --- | --- |
| Project chats | yes | if bold | yes | yes | no | yes |
| Main chats (not pinned) | no | if bold | no | no | no | yes |
| Tasks with sessions open | yes | if bold | yes | yes | yes | no |
| Idle tasks, no terminal (faint) | yes | no | yes | no | yes | no |
| A task's sessions (2+) | under it | no | under it | under it | under it | no |
| Terminals, shells | yes | if bold | yes | yes | no | no |
| Failed sessions | no extra rows | yes, with the failed mark | no extra rows | no extra rows | no extra rows | no extra rows |
| To do row (only with something open) | yes | no | no | no | no | no |
| Clones arriving | yes | no | under This Mac | no | no | no |
| Terminals with no project | last, by folder | if bold | under This Mac | yes | no | no |

"If bold" = unread or waiting (section 6).

### Projects (default view)

- Every project in the user's project order (as today), each a header (avatar, name, hover actions
  Board, New task, More). Rows under it have no tile; they're indented to the title column (32px left
  padding), and project chats show the bubble alone in the indent.
- A project with nothing open is a bare header: no rows under it, no caret, row rhythm (decided,
  section 14). New task is the header's hover +; its to-dos are on the Board.
- Under a project with something listed, in order: its project chats (decided), then today's **To do**
  row when it has to-dos with no terminal, then tasks and terminals in today's order (`GroupRows`, board order then shells),
  including in-progress and in-review tasks with no terminal open, drawn faint (section 6).
- **To do row** (today's `TodoMenuRow`): `TodoStackGlyph` in the indent, "To do" in dim text; click opens
  today's menu of those to-dos (with a filter past 8), and picking one starts it. Change: no count pill
  (rule: no pills or counts).
- Today's `NewTaskRow` is gone (decided, section 14).
- A remote project's header shows its machine's name at the end, in dim 12px text, with the
  out-of-reach mark before it when away (T-660's `machineLabel`). Change from T-660: the Projects view
  never splits into machine sections; that's the Machines view.
- After the projects: projects still arriving, as today's `CloneRow`: the avatar at 50%, the name in dim
  text, and today's summary at the end (`42%`, `Cloning…`, or `Failed`) in dim 12px system sans. Changes:
  no monospace and no red (rules). Click does what it does today (`onCloneSelect`); no drag, no menu.
- Last: terminals opened where no project is registered (a shell in `~`), grouped by folder as today's
  `PathGroup`: a header named by the `~`-relative path with a blank icon slot, no actions or menu, its
  shells under it. A project that was removed while its terminals were open falls here, as today.
- Empty view (no projects): today's note, "No projects yet. Add one to list its tasks and terminals
  here."
- Reorder: drag a project header (today's dnd-kit, 5px activation, saved with `reorderProjects`); the one
  moving is drawn at 50% opacity. Pointer only, as today. Only Projects reorders; other views follow the
  project order. (T-660 limits a drag to projects on one machine; that stays.)

### Inbox

- Lists: every row drawn bold anywhere, flat, tiled: tasks, terminals, project chats and unpinned main
  chats that are unread or waiting, and failed sessions (decided, section 14). Most recent activity first.
- A failed session is listed by its title only (the reason is in the terminal), dim like everywhere
  else, with the **failed mark** in its end slot: Phosphor `warning-circle`, 12px, tertiary,
  `aria-label="Failed"`, the same weight as the out-of-reach mark. Without it a failed row reads as a
  bold row already viewed. The mark is Inbox's only: elsewhere failed shows nothing (section 6). Home
  chats have no failed state.
- Leaving: a row leaves when it stops being bold (it's viewed, or its question is answered); a failed
  one leaves when it's viewed or its session is restarted or closed. The row on
  screen stays listed, not bold, until something else is selected or the view changes, so it doesn't
  jump out from under the pointer (new; there's no Inbox today).
- Pinned chats aren't listed (they're in the band; see section 3 for out-of-sight pins).
- Empty: note "Nothing needs you."

### Machines

Depends on T-660 (1.14, remote machines; `/Users/prentice/Ouijit/worktrees/ouijit/T-660`). Until that
ships, the picker leaves Machines out and a saved `machines` view opens Projects.

- One header per machine: "This Mac" (`LOCAL_NAME`) first, then the other machines T-660 lists
  (`otherMachines`: turned on, or holding a listed project), in the order added. Header icon `desktop`.
- Under each: that machine's open items, tiled, grouped by project in project order with each project's
  chats first; then its projects with nothing open, as quiet rows (avatar plus name, dim, no actions).
  Under This Mac, after those: clones arriving (as in Projects) and terminals with no project (tiled
  with the terminal icon).
- A connected machine with no projects shows a "New project" add row (T-660).
- Adding a machine is the view's + ("Add machine", section 4), which does what T-660's footer button does
  (`openAppSettings('Machines')`, `requestAdd()`). There's no "Add machine…" row. With no other
  machines, the view is just This Mac.
- Right-click a machine header: Details (remote only, `openSheet`), Stop Sessions Here (T-660's
  `MachineHeader`). Click: folds the group (T-660). Connection states: section 10.

### Tags

- One header per tag, alphabetical, icon `tag`; then "No tag" last (blank icon slot). Items tiled, grouped
  as in Machines. An item with several tags appears under each of them (decision 2).
- Header click as today (`TagGroup`): clicking a tag's name opens everything under it as one stack;
  "No tag" folds; ⌘-click stacks the group; the icon/caret folds.
- No faint idle tasks, as today's tag groups. A row's tooltip adds its project (T-660: "Project ·
  Machine" for remote ones).
- Empty (no tags anywhere): note "No tags yet. Tag a terminal from its header to group it here."

### Tasks

- Tasks only, flat, tiled: those with sessions open and, faint, in-progress and in-review ones with none.
  No chats, no terminals. Most recent activity first.
- Empty: note "No tasks in progress."

### Chats

- Every chat, flat: unpinned main chats (bubble alone) and project chats (avatar with bubble). Most
  recent activity first.
- With Chat off there are no main chats; the view stays and lists project chats only (they're Ouijit
  chats, not Chat's conversations). A saved `chats` view still opens it.
- Empty: note "No chats yet."

### A selected item that isn't in the view

The view never changes by itself. When what's on screen isn't listed in the current view (a main chat
while in Tasks, a new untitled chat while in Projects, a task while in Chats), the view stays as it is
and nothing in it is highlighted; the main area's title says what's on screen. If it's listed but inside a
folded group, today's `useRevealShown` unfolds that group. A selected pinned chat is always in sight
(section 3).

## 6. Rows

Metrics (all rows and headers): height 28px, `gap-2`, 8px side padding, radius 7px, 13px text,
truncation by the existing `FadeLine`. Leading column 16px. Hover fill `ink/5`; selected fill
`accent/15` (selected = on screen).

Text color and weight carry all state:

- Unread (a turn finished unseen) or waiting (on the user): full `--color-text-primary`, weight 600. As
  today (`wantsYou`: `isUnread`, or a pending ask from it that isn't on screen).
- Selected: full color, normal weight (bold if also unread or waiting).
- Faint: a task with no terminal open (in progress or in review): `--color-text-tertiary`, as today's
  `FAINT`. Its tooltip says "No terminal open", as today.
- Everything else, including idle, working, failed: dim, `--color-text-primary` at 62%, normal weight.
- Thinking (an agent is working): today's thinking glyph, `StatusGlyph status="thinking"`, unchanged,
  in a 14px slot at the row's end, hidden while the row is hovered (the ••• takes the slot).
- Failed shows nothing beyond the dim text (rule; today's red dot is gone). No words, no color. The
  one exception is Inbox, which lists failed sessions with the failed mark (section 5).
- Sandboxed: today's `SandboxRing` around the thinking glyph (ansi-blue at 60%). With no glyph showing
  there's no ring; the tooltip's second line adds the sandbox's name (as `StatusDot`'s tooltip,
  `Label · <Sandbox>`).
- Out of reach (T-660): the whole row at 45% opacity, 70% when selected (`fadeStyle`); section 10.

Tooltips, as today (`rowTooltip`, `statusPhrase`; `placement="right"`, 500ms): the title, then a
secondary line "{project} · {Working|Ready} for {n}m". Main chats: the title only. Project headers have
none (their hover buttons do).

Row types:

- **Task** (or terminal): tile in tiled views, none under a project header. Title. Hover: ••• (24px) at
  the end, opening the same menu as right-click.
- **A task's sessions**: a task with one session is one row. With several, as today each session is
  also listed right under the task (`TaskRows`' child rows), by its terminal's own title (OSC title, else
  label), one step further in (48px under a project header, 32px in tiled views), dim, with its own
  thinking glyph. Change: no monospace "└" (rules). Clicking the task shows all its sessions as one stack
  (today); clicking a session shows just it. The task row's glyph shows if any session is thinking.
- **Project chat**: ordered first within its project wherever a project's items run together
  ("First + chat mark"). Under a project header: the 3D bubble alone in the indent. In tiled views:
  the project avatar with the 3D bubble over its lower right (section 8). Same states as a task.
- **Main chat**: the 3D bubble alone in the leading column. Same states. Hover: More (•••).
- **Selected with several tags**: in Tags, the selected item is highlighted under every tag it shows
  under.
- **Rename inline**: today's `RenameField` replaces the title: an underlined field (`border-accent`),
  text selected; Enter saves, Escape or an unchanged name cancels, blur saves.

Several at once (as today, `pick` in `SidebarRows`): ⌘-click toggles a row in or out of what's on
screen; Shift-click adds the range from the last clicked row. Within one group only (a project, machine,
tag, or the whole list in a flat view), since a stack stays in one group. Picking an idle task resumes it
into the stack. Every picked row has the selected fill. Right-click (or •••) on a picked row opens
today's selection menu (`selectionEntries`): Move to ▸ (when tasks are among them), Tag ▸, and Close N
sessions. Main chats and pins aren't multi-selectable (as today's Chats section).

Headers (projects, machines, tags, folders):

- Leading 16px icon (avatar, `desktop`, `tag`, or blank); on header hover, the icon swaps for a caret
  (12px, rotates 90° when open, 150ms) that toggles the group. Name in weight 500, full color.
- Hover actions replace the end slot (projects: Board, New task, More); they stay visible while their
  menu is open, and show on keyboard focus.
- Collapsed group with something thinking inside: the thinking glyph in the header's end slot. Change:
  today's unread dot on a folded group is gone (rule); nothing else summarizes hidden state.
- Spacing: an expanded group with children gets 12px above and below its block; collapsed and empty
  headers sit at row rhythm with no extra space.

## 7. Project avatars

Depth 2 tiles, 16px, radius 4.5px, with the real project icons where set: see PR #389
(https://github.com/ouijit/ouijit/pull/389) and `avatar.tsx`. This spec doesn't restate them.

## 8. The 3D bubble

One shape, drawn as an SVG in a 10-unit viewBox:

```
M5.4 0.5a4.1 4.1 0 1 1-2 7.7L0.6 9.4l0.9-2.6A4.1 4.1 0 0 1 5.4 0.5z
```

Paint, top to bottom:

1. Body: vertical linear gradient `--b3-top` → `--b3-bot`.
2. Sheen: white, opacity `--b3-sheen` at the top fading to 0 at 55% height, same path.
3. Border: 1px solid `--b3-border`, `vector-effect: non-scaling-stroke`, round joins.
4. Drop shadow on the whole SVG: `drop-shadow(0 0.75px 0.75px rgb(0 0 0 / var(--b3-drop)))`.

No inner highlight or shade strokes.

Tokens:

| Token | Dark | Light |
| --- | --- | --- |
| `--b3-top` | `#8f8a84` | `#ffffff` |
| `--b3-bot` | `#5a5651` | `#e4e2df` |
| `--b3-border` | `#2f2c29` | `#b3aea8` |
| `--b3-sheen` | 0.14 | 0.6 |
| `--b3-drop` | 0.55 | 0.22 |

Placement:

- **Alone** (main chats, project chats under a header): 13×13px, centered in the 16px leading
  column, then translated (-0.5px, +0.5px) so the round body, not the tail, is optically centered.
- **Over a badge** (project chats in tiled views): the avatar stays 16px at its normal place. The
  bubble is 13×13px with its box at x 7px, y 8px from the avatar's top left (overhangs ~3px right
  and ~5px down; titles stay aligned). The avatar is masked to cut out the bubble's outline grown by
  1.7px (1.2px gap + half the border), so the gap shows whatever is behind the row (hover and
  selected fills included). Mask: a 16×16 SVG, white rect, the path in black, translated (7, 8),
  scaled 1.3, stroked black at `(1.7 * 2) / 1.3` units with round joins (see `MASK` in `pins.tsx`).

## 9. Interactions and persistence

- Click a row: opens it (as today). Click a header's icon or caret: toggles the group.
- Click a header's name, as today: a project opens the project (`openProject`: its last terminal view,
  else the board), and its header shows selected while one of its pages is open; a tag opens everything
  under it as one stack; "No tag", folder groups and machine headers (T-660) fold. ⌘-click on a project
  stacks all of it (`showProject`, as "All terminals"); on a tag or folder, stacks its group.
- Right-click menus:
  - Task: today's task menu (`taskEntries`: Open, New chat, New terminal, In a sandbox ▸, Open with ▸,
    Create pull request, Move to ▸, Branch from this task, Rename; "Rename terminal" when it has one),
    plus Tag ▸ (new on task rows).
  - Terminal, project chat (today's shell menu): Rename, Tag ▸, Close, plus Delete for chats.
  - Several rows picked: today's selection menu (section 6).
  - Main chat: Pin to top, Rename, Delete. Pinned chat: Unpin, Rename, Delete.
  - Project header (and its •••): New terminal, New sandbox terminal, New chat, New sandbox chat,
    Earlier chats ▸ (that project's closed chats; only when there are some), All terminals, then
    Pull requests, Issues, Settings.
  - Machine header: Details (remote only), Stop Sessions Here.
  - Clone rows and folder headers: none, as today.
- **Tag ▸**: one checked item per tag in use, a separator, "New tag…", and "Clear tags" when the row has
  tags. Terminals and chats have it today (`selectionEntries`); task rows gain it.
- **The view's +**: section 4 (New task, Add machine, New tag, New chat; none in Inbox).
- **New chat**: the chrome row's compose button and the Chats view's +, section 3, plus today's
  other entry points (the Chat page, `/clear`).
- **Earlier chats**: main chats have none; every main chat is in the Chats view. A project's closed
  chats stay in its menu's "Earlier chats ▸" (existing).
- Persistence (all in `global_settings` via `uiStore`, as today):
  - View: the existing `ui:sidebar-group` key, widened from `'project' | 'tag'` to
    `'projects' | 'inbox' | 'machines' | 'tags' | 'tasks' | 'chats'`, migrating `project` → `projects`
    and `tag` → `tags`. Default `projects`. An unknown value, or `machines` before T-660 ships, opens
    Projects (the saved value is left alone). Chat off doesn't change the saved view (Chats stays).
  - Collapsed groups: the existing `ui:sidebar-collapsed` array. Keep today's keys (a project's path,
    `tag:<name>`, T-660's `machine:<host|local>`), add `notag` and folder paths for path groups. Projects
    are headers only in the Projects view, so keys don't clash across views. The `home-chat` key is
    retired with the Chats section. Keys for groups that no longer exist are left in place, as today
    (never pruned; harmless).
- Keyboard: Space or Enter on the picker opens it with focus on the current view; ↓/↑ move focus
  and wrap; Enter picks; Escape closes (`MenuPopover` already handles Escape; the arrow keys and the
  initial focus are new). Focus shows the app's global `:focus-visible` ring. Rows keep today's
  keyboard behavior (Tab order, Enter/Space on the focused row; no arrow keys). Focus order: section 2.
  No view shortcuts in this build. Reorder (projects, pins) is pointer only, as today.

## 10. Machine connection states

From T-660 (`types.ts` `MachineStatus`, `components/machines/machineState.ts`, `machineStatus.ts`,
`MachineBar.tsx`, `components/sidebar/MachineHeader.tsx`). The sidebar keeps T-660's rule: a machine is
either fine (nothing shows) or **out of reach** (dimmed, with the mark). Words for every state already
exist in T-660 (`machineState(machine, 'row')`); in the sidebar they become the machine header's tooltip
(new; T-660's header has none) and the remote project header's machine name tooltip, and
the full reason with its one action is T-660's bar on the project's board and terminal pages.

| State (T-660 status) | Out of reach? | Header tooltip (T-660 words) | Bar action when a row is opened |
| --- | --- | --- | --- |
| Connecting, on launch or after a retry (`connecting`) | no | Connecting… | none |
| Installing Ouijit there (`installing`) | no | Installing Ouijit… | none |
| Connected (`connected`) | no | Connected · Ouijit 1.14 · 1 project | none |
| Updating (`updatingTo`); older but compatible (`update`) | no | Updating to 1.15 / Connected · … | none |
| Line dropped, under 30s (any status below, `lastSeen` < `QUIET_MS`) | no | as before the drop | none |
| Offline, unreachable (`unreachable`, 30s+) | yes | Offline · last seen 12 min ago | Retry |
| SSH needs a login (`needs_login`) | yes | Needs login · … | Log in |
| Host identity changed (`rebuilt`) | yes | Not connected · a different Ouijit answered | Details |
| Ouijit not installed there (`needs_install`) | yes | Not installed · … | Details |
| Version mismatch (`needs_update`) | yes | Needs an update | Details |
| Can't run there (`unsupported`) | yes | Ouijit can't run there | Details |
| Turned off or removed, projects still listed (no machine) | yes | Not connected · 1 project | Details |

Out of reach, in every view:

- Machines: the header's end slot holds the `cloud-slash` mark (12px, tertiary, `aria-label="Out of
  reach"`); its rows and quiet project rows at 45% (70% selected). Its "New project" row isn't shown.
- Projects: the project header's machine name gets the mark before it; its rows at 45%; the header's New
  task button is disabled (35%), as T-660.
- Tags, Tasks, Inbox, Chats: its rows at 45% where they're listed; nothing else changes.
- Rows keep their last known state: a row that was thinking keeps its glyph (dimmed), since agents there
  keep running (T-660's bar says so). Bold rows stay bold and stay in Inbox.
- Still clickable: rows open their page, which shows T-660's bar (Retry, Log in or Details); headers
  fold; menus open (Details stays useful). The project's New task button is disabled, as T-660;
  nothing else is.

Transitions: nothing flashes, animates or reorders. A drop that recovers within 30 seconds shows nothing
at all. Past 30 seconds the rows dim in place; on reconnect they return to full strength in place and
their states refresh from the machine (a row may then turn bold or stop thinking like any update). Order
never changes because of connection state; flat views sort by activity, which a drop doesn't touch.

## 11. Accessibility

- Reduced motion (new; today `terminal-status-orbit` keeps running): under
  `prefers-reduced-motion: reduce`, the thinking glyph holds still with one cell dim, and the caret
  rotation and hover fills don't animate.
- Labels: picker trigger `aria-label="View"`, `aria-haspopup="menu"`, `aria-expanded`; the view's + and
  the chrome row's New chat are named by their action (section 4; "New chat"); Inbox's failed mark "Failed"; header toggles
  "Show <name>" / "Hide <name>"; row ••• "More for <title>"; the thinking glyph "Thinking". The bubble
  and avatars are `aria-hidden`; a project chat row's accessible name adds "chat" (for example
  "Planchette, chat") so the chat/task difference isn't visual only. Unread/waiting rows expose
  "unread" / "waiting on you" to assistive tech only (visually they're just bold).
- Contrast, measured in the mock (WCAG ratio against the sidebar background, opaque; `?scene=machine-unreachable`,
  dark and light):

| Text or mark | Dark | Light | Note |
| --- | --- | --- | --- |
| Full (selected, bold, headers) | 14.9 | 14.0 | |
| Dim, 62% | 6.5 | 4.4 | light is just under 4.5 (AA for 13px); as today |
| Faint / tertiary (idle tasks, To do, clone summary, the marks) | 2.7 | 3.0 | as today's `FAINT` |
| Dim row, out of reach (45%) | 2.4 | 1.8 | as T-660's `fadeStyle` |
| Bold row, out of reach (45%) | 4.1 | 2.7 | as T-660 |
| Bubble border vs background | 1.2 | 1.8 | the dark bubble's body carries it; the light one doesn't; kept as is (section 14) |

  Re-check light mode with real wallpapers if the sidebar becomes translucent. Light-theme shots of every
  scene: `ux/v5/scenes-r5-light/`.

## 12. Decisions (2026-12-19)

1. Pinned chats: any number of main chats can be pinned, in pin order; first run pins the first
   conversation; deleting a pinned chat just removes it (no automatic re-pin), so the band can be empty.
   (Replaces the earlier single "top chat".)
2. Tags view: an item with several tags shows under each of them.
3. Keyboard shortcuts for views: not now. Out of scope for this build.
4. With Chat turned off there are no pins and no band; the picker row is first (section 14). No "Turn on Chat" row.
5. Thinking: today's thinking glyph, unchanged (the exception in section 1).
6. Project chats first within their project ("First + chat mark"); the 3D bubble in every view.

## 13. Scenes

`?scene=<id>` on the mock; all 79 are in the scene list on the right. Shots of every scene:
`ux/v5/scenes-r5b/` (dark) and `ux/v5/scenes-r5-light/` (light) in the Chat conversation folder; scenes
added or changed since are in `ux/v5/scenes-r6/` (dark, plus light for the + scenes), the
toolbar New chat round in `ux/v5/scenes-r7/`, the title bar layouts in `ux/v5/scenes-r8/`, and every scene with the picker row in the view (dark, plus key light shots) in `ux/v5/scenes-r9/`.

| Group | Scenes |
| --- | --- |
| Overview | `overview`, `states`, `picker`, `picker-keyboard` |
| Toolbar | `toolbar-new-chat` (the default, C), `toolbar-c-200`; alternatives `toolbar-a`, `toolbar-a-200`, `toolbar-b`, `toolbar-b-200` |
| Views | `inbox` (with failed sessions), `machines`, `tags`, `tasks`, `chats` |
| Empty | `first-run`, `empty-inbox`, `empty-tasks`, `empty-chats`, `empty-tags`, `empty-machines`, `chat-off` (no New chat anywhere) |
| Pins | `pins-one`, `pins-three`, `pins-many`, `pins-many-unread` (Unread below), `pins-many-selected`, `pins-none`, `drag-pinned` |
| The view's + | `plus-projects`, `plus-tasks`, `plus-inbox` (none), `plus-machines`, `plus-tags` (the name field), `plus-chats` |
| Pinned chat | `untitled-pinned`, `long-title`, `hover-pinned`, `menu-pinned` (Unpin), `new-chat`, `menu-main-chat` (Pin to top) |
| Rows | `hover-task`, `hover-main-chat`, `menu-task`, `menu-task-tag`, `menu-project-chat`, `rename`, `sessions`, `sessions-tiled`, `multi-select`, `todo-menu`, `sandboxed`, `selected-elsewhere`, `two-tags` |
| Headers | `hover-project`, `menu-project` (Earlier chats), `collapsed-thinking`, `hover-machine`, `menu-machine`, `offline`, `drag` |
| Projects | `arriving` (clones, folders with no project), `arriving-machines`, `arriving-inbox` |
| Machine connection | `machine-connecting`, `machine-connected`, `machine-quiet` (dropped under 30s), `machine-unreachable`, `machine-needs-login`, `machine-rebuilt`, `machine-needs-install`, `machine-needs-update`, `machine-updating`, `machine-unsupported`, `machine-removed`, `machine-offline-projects`, `machine-offline-tags`, `machine-offline-tasks`, `machine-offline-inbox` |

## 14. Decided 2026-12-19 (supersede anything above that disagrees)

1. A machine out of reach keeps the `cloud-slash` mark. The word alternative and its scene (`machine-words`) are removed.
2. A project with nothing open shows a bare header: no "New task" or "To do" rows. New task stays on
   the header's hover +, and to-dos stay on the Board. This is a deliberate change from today.
3. Inbox lists failed sessions (title only; the reason is in the terminal), with Inbox's failed mark,
   since without it a failed row reads as one already viewed (section 5).
4. The light-theme bubble stays as reviewed; no border change.
5. The + on the picker's line belongs to the view showing and makes the thing at its level: Add project
   (Projects), New task (Tasks), Add machine, New tag, New chat (Chats); none in Inbox (section 4). It
   replaces the "Add machine…" row and the footer's Add project; new tasks stay on project headers' +.
6. New chat is a compose button (`note-pencil`) in the window chrome row, like Slack, Notes, Mail and
   ChatGPT; hidden with Chat off. Its new chat is selected and not pinned, so it lists in
   Chats. No hover + on the pins (it made the top pin look special). The Chats view's + is New chat too.
7. The title bars, laid out as a whole (section 2): the sidebar's row holds only sidebar things (Hide
   sidebar by the traffic lights, Search and New chat at its end); Back and Forward go to the content's
   bar, as Finder, Mail and Notes place them. Search stays in that row with Chat off. Four controls plus New chat didn't fit the sidebar's row: at
   264px Back touched the traffic lights, and at the 200px minimum they overlapped. Set aside: A (New
   chat, Search, Hide sidebar at the sidebar row's end) crowds the lights at 200px and moves the toggle
   away from where Show sidebar sits when hidden; Search at the content bar's end, which split search
   from what it searches.
8. The view picker and its + belong to the view, so they sit below the seam as the view area's sticky
   first row; the band holds only the pinned chats and disappears with none (no seam then).
