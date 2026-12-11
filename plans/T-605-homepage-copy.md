# Homepage copy, Chat-first (draft 1)

Section order: Hero → Demo → Plan → Build → Following (new) → Review → Power tools → Harnesses → CTA.

## Hero (unchanged)

**Command coding agents** on your terms.
Free and open source. No account, no sign-in, no telemetry.

## Demo (the app window, scripted)

The real main chat page: sidebar with Chats and the project's tasks, the conversation, the followed-tasks bar. No board beside it, because the app has none there.

1. Typed into the composer and sent:
   > Split the invoices work into tasks and start them. Keep the CSV export apart from the row selection.
2. Folded work line, as the app writes it: **Ran 6 commands · 9s** (three `ouijit task create`, three `ouijit task start`)
3. Reply:
   > Started three tasks, each on its own branch: **Add CSV export to invoices table**, **Add per-row selection to invoices** and **Refactor billing webhook router**. I'll tell you when one needs you.
4. The three appear in the followed-tasks bar and in the sidebar, each going to thinking.
5. A wake line: **Add CSV export to invoices table finished its turn**
6. Reply:
   > The CSV export is done and in review. Row selection is still running its tests.
7. The sidebar row moves to In Review. Clicking any task row opens it as its own chat.

## Plan at scale (headline unchanged)

| Row | Title | Body |
| --- | --- | --- |
| Chat (replaces "Agent assisted") | **Ask for it** | Describe the work and Chat splits it into tasks, in whichever project it belongs to. |
| Issues (unchanged) | Pull from GitHub or Linear | Turn any open issue into a task on the board with one click. |
| Composer (unchanged) | On the fly | ⌘N opens the composer from anywhere in the app. |

Options for the Chat row's title: **Ask for it** · **Say what you want** · **From a conversation**.

## Build in parallel (headline unchanged)

Stage: starting a task opens it as a chat, which flies to the stack, where terminals fly today.

| Caption | Title | Body |
| --- | --- | --- |
| 1 (unchanged) | Keep work isolated | Starting a task cuts it a git worktree and a branch, so agents never work in each other's files. |
| 2 | **Run your workflow on every move** | A hook can run a script and message the task's agent as it changes column, with the task's details filled in. |
| 3 (unchanged) | Run agents full auto | Turn permission checks off inside a sandbox that holds the agent to its worktree. The rest of your machine is out of reach. |

## Following (new section)

Headline options: **Follow from one place**.

Stage: the main chat while three tasks run, a wake line arriving, then a Run/Decline card above the message box.

| Title | Body |
| --- | --- |
| **Told when work moves** | The chat that started a task hears when it finishes a turn and tells you what changed, in a line you can open. |
| **One place to decide** | Anything that has to run outside a sandbox waits as a single card above the message box, until you run it or decline it. |
| **Talk to any task directly** | Each task is its own chat. Open one and keep going with its agent, or open its terminal instead. |

## Review in depth (unchanged)

## Power tools included (changes only)

- Chat card removed; Chat is the page now.
- New card, **Your agent's own CLI, a click away**: Open any task in a terminal and work in the CLI you already use.
- ⌘K body: Tasks, chats, projects and pull requests, ranked by how often you come back to them.
- Hooks card body: Each can run a script and message the task's agent, task context included.
- Tags card title: **Tag a session, find it under Tags**.
- Resume card body: Chats and terminals come back in their worktrees, panels included.

## Supported harnesses

Adds a fifth tile: **Any ACP agent** · agentclientprotocol.com (in chats).


## CTA (unchanged)

Start commanding.

## Elsewhere on the site

- Meta description and schema: **Run coding agents in parallel from one conversation. Each task is its own chat on its own git worktree, with hooks, diff review and an optional sandbox.**
- FAQ "What is Chat?": drop "optional" and "Turn it on in Settings"; say it is on for new installs.
- /for pages: "A worktree and terminal per task" → "A worktree and a chat per task".
- Comparison pages: Superset's "chat interface on the roadmap" is false; Vibe Kanban's "Chat interface → your CLI in a terminal" row now has Chat; the "Why Ouijit" blocks say a task opens a terminal.
- About page: "A chat interface is planned" is false. Your words, so yours to change.
