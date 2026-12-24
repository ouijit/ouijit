# Triggered agents: competitor research

Researched 2026-12-19 from vendor docs, changelogs and blog posts. "Verified" means read on the linked primary source; anything marked *(inferred)* or *(third-party)* is not.

## Summary table

| Product | Name for the thing | Triggers | Runs where | Created by | Status / liveness shown |
|---|---|---|---|---|---|
| Claude Code (cloud) | **Scheduled task**, formerly **Routine** | Schedule, **API** (POST to per-task Fire URL), **GitHub event**; several per task | Anthropic cloud or self-hosted env, fresh clone | Web form, `/schedule` in CLI (chat) | Detail page: on/off switch, **Run now**, **History** rows marked **Error**/**Cancelled**, each run opens as a full session |
| Claude Code Desktop | **Scheduled task** (Local / Cloud), sidebar **Scheduled** | Hourly/Daily/Weekdays/Weekly/**Manual**/**Custom** cron | Your machine, optional per-run **Worktree** | Form, or ask Claude in a session; prompt stored as `SKILL.md` on disk | **Status** Active/Paused, **Run now**, History incl. **skipped runs with reason**, one catch-up run on wake with a notification, **Scheduled** group in session list |
| Claude Code `/loop` | Session-scoped scheduled task / loop | Interval, or self-paced (Claude picks 1m–1h) | Current session | `/loop 5m …` | `next run` row under the tool call; prints chosen delay and why; expires after 30 days |
| ChatGPT (and Codex desktop surface) | **Scheduled tasks**, sidebar **Scheduled** | Schedule (RRULE), app events (Gmail, Slack, GitHub PR) | Cloud; desktop runs in project dir or worktree | Ask in chat; desktop schedule controls | **Scheduled** is an inbox: runs with findings appear, **unread indicator**, active/paused/completed, **Run now**; next run shown in hub (press) |
| Codex app (earlier docs) | **Automations**; **thread automations** = heartbeat in an existing thread | Schedule | Local project or new worktree; app must be running | Describe in a thread | Automations pane in sidebar; findings to inbox, **empty runs auto-archived** |
| Cursor | **Automations** (Bugbot = "the original automation") | Schedule/cron, GitHub/GitLab/Bitbucket events, Slack, **Webhook**, Linear, Sentry, PagerDuty; several per automation | Cloud agent sandbox | Agents Window / web form, `/automate` skill (chat), Marketplace template; **Save and activate** | On/off; runs are cloud-agent runs. Docs describe no run-history or next-run view. Memory: `MEMORIES.md` per automation, on by default |
| GitHub Copilot | **Automations** (personal / shared) | Hourly/daily/weekly, issue created, PR opened/synchronized, issue status change, API | Copilot cloud agent session in Actions | **Automations** tab (repo Agents tab, Copilot app, VS Code), REST | Sessions visible to repo readers; notification when the automation **proposes an improvement** to itself. Shared persistent storage across runs |
| GitHub Agentic Workflows | **Agentic workflow** | Any Actions trigger, schedules, slash commands | GitHub Actions | Markdown file + YAML frontmatter, compiled | Actions run list *(inferred)* |
| Google Jules | **Scheduled Task**, tab **Scheduled** | Daily/weekly/monthly | Google cloud VM, opens PRs | Planning dropdown → **Scheduled Task** in task box | **Monitor Status**: last run and next run; no edit, no pause |
| Devin | **Automations** (Schedules are legacy) | Every hour/day/week, Run once, Custom; Slack, GitHub, Linear, webhooks | Devin cloud | **Create automation**; or **Schedule Devin** from an existing session | Status **Active / Paused / Error** (Error = consecutive failures); **Past Sessions** tab; email **On failure only** by default |
| Factory | **Automations** (Private / Shared) | Scheduled (plain words or cron), Slack, GitHub, Webhook | Droid Computer (incl. **Remote Control** machine), Environment, or GitHub Actions | **New automation** (marketplace/forms), **Create from template**, **Create with Droid** (chat) | Status **Creating / Running / Active / Paused / Degraded / Failed**; **Events** feed; 7-day success rate; **Run now**; **Paused after repeated failures** (5 in a row); first failure emailed, rest in daily digest. Folder has `HEARTBEAT.md`, `memory/`, `reports/` |
| Warp (Oz) | **Scheduled agents**, page **Schedules**; reusable **Agents** | Cron; Slack/Linear/GitHub mentions; CLI, API | Oz cloud | **New schedule**, `oz schedule create` | Columns **Name, Frequency, Next run, Environment, Agent, Status**; Runs page statuses **Working / succeeded / failed / canceled / errored / blocked**; filter **Recurring** |
| Linear | **Automations** (renamed from **Loops**, July 2026), run by Linear Agent | Schedule (hourly–yearly), issue/project/cycle/release/PR events, Slack, webhook, triage | Linear Agent | Ask Linear Agent in chat; **New automation** with templates | **Run history** with follow-up questions; **Enable/Disable**; **Run now**; failure notifications; versions |
| CodeRabbit | **Automations** of CodeRabbit Agent (**Triggers** tab) | Schedule (min 10 min), Slack/Discord messages, webhooks from 11 providers; one trigger each | CodeRabbit cloud | Web form, `@coderabbit` in Slack (runs once as a **trial** before saving), API | Stat tiles: runs, success rate, average duration, **last trigger**; recent runs; **Activity**; save as paused or active |
| Zapier | **Agents** (Zapier Agents) | **On Demand**, **Schedule by Zapier**, app triggers, Zap/MCP | Zapier cloud | Agent builder, **+ Add trigger** | **Activity** tab (last 2 days by default) |
| Notion | **Custom Agents**, sidebar **Agents** | Recurring, Notion events, Slack | Notion | **Create with AI chat** / template / blank → **Publish** | **Activity** tab per run with trigger, steps, errors; next run under **Triggers**; opt-in **Memories** |
| Slack | **Slackbot Scheduled Tasks**; agents inside **Workflow Builder** | Schedule, workflow events | Slack | Slackbot / Workflow Builder | A tab to view, run, manage scheduled tasks (blog, Aug 2026) |
| Lindy | **Agents** ("Lindy") | Many app triggers incl. other agents' task events | Lindy cloud | Builder or chat | **Tasks** → task history *(third-party summary)* |
| Relevance AI | **Agents** with **Triggers**; **Recurring Schedule** | Schedule, app triggers, manual | Relevance cloud | Agent settings | **Task View** |
| n8n | **Workflow** with AI Agent node | Schedule Trigger, webhooks, app events | Self-hosted or cloud | Canvas | **Active** toggle, Executions list *(community sources)* |

## Notes per product

**Claude Code.** Three tiers: cloud tasks, Desktop local tasks and `/loop`. The cloud feature launched as **Routines** and is now **Scheduled tasks** ("formerly routines"). A task can take several triggers at once: schedule, GitHub event and an API Fire URL. Run outcomes are only **Succeeded / Failed / Cancelled**, and the docs say plainly that these describe how the session ended, not whether the work got done. Desktop is the closest analogue to Ouijit. It runs locally, optionally in a worktree, and stores the prompt as `~/.claude/scheduled-tasks/<name>/SKILL.md`. Its history lists skipped runs and says why on hover (computer asleep, previous run still going, too many running), and it runs one catch-up on wake. Each run is an ordinary session the user can open and answer permission prompts in. A task can rewrite its own schedule or prompt through `update_scheduled_task`.
[routines](https://code.claude.com/docs/en/routines) · [desktop](https://code.claude.com/docs/en/desktop-scheduled-tasks) · [/loop](https://code.claude.com/docs/en/scheduled-tasks)

**OpenAI.** The ChatGPT **Scheduled** hub (June 2026) replaced Pulse. It lists active tasks with next run times and pause/resume/edit/delete controls. The current docs (learn.chatgpt.com, which the old Codex automations URL redirects to) call the feature **Scheduled tasks**. The view works as an inbox, with an unread indicator on runs that need attention. Event triggers (Gmail, Slack, GitHub PR) cannot be mixed with a schedule. Earlier Codex docs called these **Automations**, sent findings to an inbox and auto-archived runs with nothing to report. They also had **thread automations**, a heartbeat that wakes the same thread instead of starting fresh. Naming at OpenAI is in flux.
[docs](https://learn.chatgpt.com/docs/automations) · [9to5mac](https://9to5mac.com/2026/06/17/openai-launches-scheduled-tasks-in-chatgpt-details-here/) · [help](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)

**Cursor.** **Automations** (March 2026) are "always-on agents". The trigger catalogue is the widest of any coding tool and includes a generic webhook. Each automation keeps a memory file outside the working tree, `MEMORIES.md`, which the user can edit; the docs warn that untrusted input can poison it. The docs say little about run status, and a forum thread reports hourly schedules silently stopping.
[docs](https://cursor.com/docs/cloud-agent/automations) · [blog](https://cursor.com/blog/automations) · [forum](https://forum.cursor.com/t/cursor-automations-stopped-running-on-hourly-schedule/155679)

**GitHub.** Copilot **Automations** (June 2026) pair a prompt with a trigger and come as personal or shared. Runs keep shared storage, and an automation can **propose improvements to itself**, which notifies the owner. Agentic Workflows are the config-file version: Markdown with frontmatter, compiled to Actions.
[about automations](https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-automations) · [changelog](https://github.blog/changelog/2026-06-02-schedule-and-automate-tasks-with-copilot-cloud-agent/) · [gh-aw](https://github.github.com/gh-aw/introduction/overview/)

**Jules.** **Scheduled Task**, created from the normal task box. It shows last run and next run, with no editing and no pause. The separate **Suggested Tasks** feature is the "proactive" one.
[docs](https://jules.google/docs/scheduled-tasks/) · [blog](https://blog.google/innovation-and-ai/technology/developers-tools/jules-proactive-updates/)

**Devin.** Moved from **Scheduled sessions** to **Automations**. Its status enum adds **Error** for consecutive failures, and email defaults to failures only. **Schedule Devin** turns an existing session into an automation.
[docs](https://docs.devin.ai/product-guides/scheduled-sessions) · [blog](https://cognition.ai/blog/devin-can-now-schedule-devins)

**Factory.** The richest liveness model found, and the closest to Ouijit's design. Each automation is a folder holding `HEARTBEAT.md` (instructions), `memory/` (notes between runs) and `reports/`. Runs can target a specific machine connected through Remote Control. Statuses include **Degraded**, and an automation auto-pauses after 5 consecutive failures with the reason shown. It shows a 7-day success rate and an **Events** feed covering runs, alerts and webhook deliveries. The first urgent failure is emailed right away; the rest go into a daily digest.
[docs](https://docs.factory.com/web/automations)

**Warp Oz.** **Schedules** list with a **Next run** column and Active/Paused status, plus a global **Runs** page where **Source** shows what started each run and a **Recurring** filter. The saved config is called an **Agent**.
[web app](https://docs.warp.dev/platform/oz-web-app) · [scheduled agents](https://docs.warp.dev/platform/triggers/scheduled-agents)

**Linear.** Launched as **Loops** (July 2026) and renamed **Automations** soon after; settings still live at `/settings/loops`. The user can ask follow-up questions about a run from its **Run history**.
[docs](https://linear.app/docs/automations) · [changelog](https://linear.app/changelog/2026-07-20-introducing-loops)

**CodeRabbit.** **Automations** with stat tiles for runs, success rate, average duration and **last trigger**. An automation created in Slack runs once as a trial before it is saved, and can be saved paused as a draft.
[docs](https://docs.coderabbit.ai/automations) · [blog](https://coderabbit.ai/blog/now-the-agent-moves-first)

**No-code agent builders (Zapier, Notion, Lindy, Relevance, n8n).** These call the thing an **Agent** and attach triggers to it. Status is an **Activity** or **Tasks** log per agent. Notion shows the next run in the trigger section and makes memory opt-in.
[Zapier](https://help.zapier.com/hc/en-us/articles/45394909914381) · [Notion](https://www.notion.com/help/custom-agent) · [Lindy](https://docs.lindy.ai/testing/monitoring-your-agents) · [Relevance](https://relevanceai.com/docs/build/agents/build-your-agent/agent-triggers/scheduled-triggers) · [n8n community](https://community.n8n.io/t/active-workflow-not-executing/219822)

**Slack.** **Slackbot Scheduled Tasks** (April 2026) and agents in Workflow Builder (Nov 2026). Only announcements were found, no docs.
[feature drop](https://slack.com/blog/news/slack-feature-drop-april2026) · [workflow builder](https://slack.com/blog/news/agents-in-workflow-builder)

## Naming

- **Automation** is the default for developer agent platforms that take both events and schedules: Cursor, Devin, Factory, GitHub Copilot, Linear and CodeRabbit (verified). Two of them renamed to it: Devin (from Schedules) and Linear (from Loops).
- **Scheduled task** is used by assistants whose triggers are mostly time-based: ChatGPT, Claude, Jules and Slackbot (verified). Anthropic moved from Routines to it.
- **Agent** is used where the saved thing is a persistent configured worker with triggers attached: Zapier, Notion, Lindy, Relevance and Warp (verified).
- None of the products checked use **Watcher**, **Bot** or **Job** as the feature name. "Bugbot" is a product name.

## Presentation patterns worth copying

1. **A status enum richer than on/off**: Factory's Active/Paused/Degraded/Failed and Devin's Error. Pair it with auto-pause after N consecutive failures, with the reason shown, and failure-only notifications.
2. **Next run and last run on the list row**: Warp's columns, Jules's Monitor Status, CodeRabbit's last trigger and success rate. Also show skipped runs with a reason (Claude Desktop).
3. **Each run is a normal session you can open**, from a per-item History list (Claude, Devin, Warp, Linear). Cross-cutting runs views filter by source and recurring (Warp).
4. **Inbox, not log**: runs with findings surface with an unread mark and empty runs archive themselves (ChatGPT/Codex).

## Implications for Ouijit *(inference)*

- Factory has already shipped Ouijit's model: a folder of standing instructions, memory and reports, run on a chosen machine. Read it closely before finalising.
- Allow several triggers per item, as Claude, Cursor and Factory do.
- Offer **Run now** and creation by chat, and consider CodeRabbit's trial run on create.
- Run outcomes need a "did nothing / nothing to report" state distinct from success. Claude's docs admit that Succeeded only means the session ended.
