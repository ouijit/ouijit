<img alt="ouijit" src="website/public/assets/ouijit-logo-dark-open.svg#gh-light-mode-only" width="160"><img alt="ouijit" src="website/public/assets/ouijit-logo-open.svg#gh-dark-mode-only" width="160">

<br><br>

Ouijit is a task and terminal manager for running Claude Code, Codex, Pi, OpenCode and Antigravity in parallel. Each task gets its own git worktree and opens as a chat or a terminal, where hooks start the agent on the task's prompt. A main chat starts and follows tasks across your projects, and the `ouijit` CLI lets any agent start tasks, steer other agents and show you a plan or a page as it works. Diffs, pull requests and issues are reviewed in the same window, and a note on a diff line goes to the agent working in that worktree. Agents can run sandboxed, and they keep working after you quit the app, on your computer or on others over SSH.

Download the latest release:

- [macOS (Apple Silicon)](https://github.com/ouijit/ouijit/releases/latest/download/ouijit-darwin-arm64.dmg)
- [macOS (Intel)](https://github.com/ouijit/ouijit/releases/latest/download/ouijit-darwin-x64.dmg)
- Linux (x64): `curl -fsSL https://ouijit.com/install.sh | sh`, or [the zip](https://github.com/ouijit/ouijit/releases/latest/download/ouijit-linux-x64.zip) to unpack and update by hand

Free and open source under AGPL-3.0. No account, no sign-in, no telemetry. Everything is stored locally in SQLite.

[Website](https://ouijit.com/) · [Docs](https://ouijit.com/docs/) · [FAQ](https://ouijit.com/faq/) · [All releases](https://github.com/ouijit/ouijit/releases)

<img src="website/public/assets/screenshots/overview-light.png#gh-light-mode-only" alt="A chat getting a release ready, and beside it the Overview panel mapping the project chats, tasks, automations and pull requests it is following" width="100%"><img src="website/public/assets/screenshots/overview-dark.png#gh-dark-mode-only" alt="A chat getting a release ready, and beside it the Overview panel mapping the project chats, tasks, automations and pull requests it is following" width="100%">

## Chat

Describe the work in the main chat and it splits it into tasks across your projects, starts them, and follows each one: it hears when one finishes a turn, waits on an approval, changes column or has a hook fail. Tasks open as chats too, with Claude Code, Codex, Pi, OpenCode, Antigravity or any ACP agent, and a project can have a chat of its own. The main chat runs on the host, in the sandbox, or under a launcher of your own.

<img src="website/public/assets/screenshots/task-ask-light.png#gh-light-mode-only" alt="A task open as a chat, asking to run a command on your computer, beside a browser tab showing the app it is building" width="100%"><img src="website/public/assets/screenshots/task-ask-dark.png#gh-dark-mode-only" alt="A task open as a chat, asking to run a command on your computer, beside a browser tab showing the app it is building" width="100%">

## Overview

Overview is a live map of what your chats have set going, down to the pull requests and their checks, across every project and machine. Whatever is waiting on you says so. Open it beside a chat to talk to the agent running the work while you watch all of it.

## Tasks and worktrees

Tasks live on a kanban board. Dragging a card between To Do, In Progress, In Review, and Done fires the matching lifecycle hook. Starting a task creates an isolated git worktree: a copy-on-write clone with `node_modules` and other gitignored files intact, or a clean checkout if you prefer. Chain tasks off a parent branch, act on several cards at once, set a per-task merge target, and attach images or files to a task's prompt.

<img src="website/public/assets/screenshots/kanban-light.png#gh-light-mode-only" alt="Kanban board with agent terminals attached to task cards" width="100%"><img src="website/public/assets/screenshots/kanban-dark.png#gh-dark-mode-only" alt="Kanban board with agent terminals attached to task cards" width="100%">

## Terminals and panels

Terminals sit in a stack. See only what is waiting on you, or everything by project, machine or tag. Panels attach as tabs: a runner for the dev server or any script, a shell, a browser, and markdown files with Mermaid diagrams, so a plan opens beside the agent working from it. Shells outside any task sit in the sidebar beside the tasks.

<img src="website/public/assets/screenshots/preview-light.png#gh-light-mode-only" alt="Agent terminal beside a browser tab showing the app it is building" width="100%"><img src="website/public/assets/screenshots/preview-dark.png#gh-dark-mode-only" alt="Agent terminal beside a browser tab showing the app it is building" width="100%">

## Agents

Inside an Ouijit terminal, `claude`, `codex`, `pi`, `opencode` and `agy` resolve to wrappers around the real binaries that add status hooks and the `ouijit` CLI reference to the session. Nothing outside Ouijit's terminals changes, and your own settings still apply. Agents can create tasks, advance the board, and open panels with no setup. The board shows each agent's live status, and a sound or OS notification fires when a turn ends.

- [Claude Code](https://claude.com/claude-code)
- [Codex](https://github.com/openai/codex)
- [Pi](https://pi.dev)
- [OpenCode](https://opencode.ai)
- [Antigravity](https://antigravity.google)

To request support for another harness, [open an issue](https://github.com/ouijit/ouijit/issues/new).

## CLI

Every terminal Ouijit opens has the `ouijit` command on PATH, and the supported harnesses get its reference in their context. So you shape the app by asking your agent: it can file follow-up tasks, move its own card, set up hooks, stage review comments, switch themes, or open panels beside itself.

```bash
# "file a task for the flaky login test"
ouijit task create "Fix flaky login test"
# "move this task to review"
ouijit task set-status 5 in_review
# "run claude on every task I start"
ouijit hook set start --name "Agent" --command 'claude "$OUIJIT_TASK_DESCRIPTION"'
# "leave a review comment on PR 116"
ouijit pr draft add 116 --file src/api.ts --line 88 --body "throws when the token is missing"
# "switch to dracula"
ouijit theme use dracula
# "fix my pull requests when their checks fail"
ouijit automation create "Fix failing pull requests" --project . --every 15m --instructions "Fix my open pull requests whose checks fail"
# "show me everything that's running"
ouijit panel open overview
# "open your plan next to you"
ouijit panel open markdown ./plan.md
# "show me the app"
ouijit panel open browser http://localhost:3000
```

It works from your shell too, with JSON output. Full command list in the [docs](https://ouijit.com/docs/cli/).

## Command palette

⌘K (Ctrl+K on Linux) jumps between chats, terminals, projects, tasks, pull requests and issues, ranked by how often you return to them. Opening an unstarted task creates its worktree on the way.

<img src="website/public/assets/screenshots/palette-light.png#gh-light-mode-only" alt="Command palette over the kanban board" width="100%"><img src="website/public/assets/screenshots/palette-dark.png#gh-dark-mode-only" alt="Command palette over the kanban board" width="100%">

## Diffs, pull requests, and issues

Every task terminal includes a diff of its worktree against its merge target, uncommitted changes, or any base you pick, with word-level highlighting. Leave a note on a diff line and it goes to the agent working in that worktree, re-anchoring as the code moves. An experimental GitHub surface adds a pull request inbox, review comments staged locally until you send them, and merging or closing. A task can carry several pull requests. It drives the `gh` CLI, so `gh auth login` is the only setup.

An issues list sits beside it, fed by GitHub, Linear, or both. Each group, from triage to the repo's open issues, is answered by whichever tracker can answer it, so an `ENG-231` and a `#299` sit side by side. Turn an issue into a task and it starts on the branch name Linear suggested; the pull request opened from it carries the identifier, so the issue moves when the work lands.

<img src="website/public/assets/screenshots/diff-light.png#gh-light-mode-only" alt="Worktree diff beside the agent terminal, with a note being written on a changed line" width="100%"><img src="website/public/assets/screenshots/diff-dark.png#gh-dark-mode-only" alt="Worktree diff beside the agent terminal, with a note being written on a changed line" width="100%">

## Lenses

A lens is a named instruction you keep with the project, like "lead with what could break in production". An agent applies it to one change and answers with the parts of that change: a titled group, a line on why those files belong together, and the hunks that make it up.

An experimental analysis reads the repository's history and marks hotspots, files that change often and nest deeply, in the diff, along with files that usually change with one but are missing from it.

<img src="website/public/assets/screenshots/lens-light.png#gh-light-mode-only" alt="A worktree diff regrouped into named parts, with one file appearing in two of them" width="100%"><img src="website/public/assets/screenshots/lens-dark.png#gh-dark-mode-only" alt="A worktree diff regrouped into named parts, with one file appearing in two of them" width="100%">

## Sandboxing

Run agents with their permission checks off without handing them your machine. Each project picks a default, Host, Sandbox or Custom, and any terminal, chat, hook, runner, or single command (`ouijit sandbox -- claude …`) can go elsewhere, so the agent runs contained while the dev server beside it stays on the host. The sandbox is [nono](https://github.com/nolabs-ai/nono), in place under Seatbelt/Landlock and configured by a profile file per project, or a launcher of your own.

## Automations

Give an agent a job that repeats, such as checking CI on main every five minutes, and it keeps at it while Ouijit is closed. An automation runs on a schedule, when a task moves or a pull request changes, or when something outside calls it. Put a command in front and the agent wakes only when there is something to do. Ask a chat for one, and it drafts the automation and tries it before you create it.

<img src="website/public/assets/screenshots/automation-light.png#gh-light-mode-only" alt="An automation that watches CI on main every five minutes, with its recent runs, instructions and trigger" width="100%"><img src="website/public/assets/screenshots/automation-dark.png#gh-dark-mode-only" alt="An automation that watches CI on main every five minutes, with its recent runs, instructions and trigger" width="100%">

## Work that keeps going

Quit Ouijit and your agents keep working. Open it again and everything is as you left it, with whatever they did meanwhile, and an update doesn't end a terminal. After a reboot or a crash, terminals and chats come back in their worktrees, with the agent resumed where it can be. Ouijit can also keep your computer awake while agents work.

To keep going with your laptop shut, add another Mac or a Linux box under Settings → Machines. If you can reach it over SSH, you can run tasks there just as you do on your own computer. Ouijit shows what it will install there before it does, and needs neither `sudo` nor Node.

## Themes

Choose system, light, dark, or one of five presets, or define your own theme as design-token overrides. Switch in settings or with `ouijit theme use`.

<img src="website/public/assets/screenshots/themes.png" alt="The same board in dark, Dracula, Sepia, and light themes" width="100%">

## Everything else

A sidebar across every project, a configurable projects folder, `git init` for folders that need it, an editor launcher, health checks for the agent CLIs, first-run onboarding, terminal font settings, keyboard shortcuts you can change, a choice of Enter or ⌘ Enter to send, auto-update on macOS with release notes, and a local REST API behind the CLI.

## Setup

Ouijit runs on macOS 13+ (Apple Silicon or Intel) and Linux x64, and needs git 2.20+ on PATH and at least one of the agent CLIs above installed and signed in. The pull request and issues surfaces also need `gh` 2.48 or newer. The downloads above are self-contained.

Building from source also needs Node.js 22.22+ and a C compiler for the terminal holder:

- **macOS:** `xcode-select --install`
- **Linux:** `sudo apt install build-essential python3` (Debian/Ubuntu)

```bash
git clone https://github.com/ouijit/ouijit.git
cd ouijit
npm install
npm start
```

## Contributing

Bugs and feature requests go in the [issue tracker](https://github.com/ouijit/ouijit/issues). Pull requests aren't accepted; the code is open so you can read it, build it and fork it.
