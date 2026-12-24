# What a task produces: branches, pull requests and issues

Plan for T-706, 2026-12-24, against main at 8e0c74c7. Nothing here is built.

## Summary

**What went wrong.** Ouijit treats a pull request as a property of a task's branch. It is really something the task's
*work* produced, and that work can happen on any branch, in any clone, from any session. T-704's two missing pull
requests (#411 and #412) were built in separate clones under `node_modules/.cache/x/`. Their branches never existed as
local branches of the project's repository, and one was pushed without going through that repository at all.
Watching the task's worktree for new branches would have missed both.

**The proposed model, in five rules.**

1. **A link is a record.** Tasks and pull requests are many-to-many, in a table, keyed by repository and number. A
   link survives a branch being renamed, deleted, force-pushed or merged.
2. **Finding is separate from attributing.** Ouijit asks GitHub what is new in the repository since it last looked:
   one cheap request, whatever the repository's size. It then decides which task each new pull request belongs to.
3. **Attribution needs proof.** In order: the task's own branch; the task's session was running the step that created
   the pull request; the branch was checked out in the task's worktree. Anything weaker is not linked automatically.
4. **Nothing of yours disappears.** A pull request Ouijit can't attribute is shown as having no task.
5. **A stack is a fact about pull requests, not about a task.** It is computed once, and every screen reads that.

**Evidence.** I ran rule 3 over Prentice's last 54 pull requests in this repository (#347 to #412), using Ouijit's
own stored chats and git's own logs:

| Found by | Pull requests |
| --- | --- |
| The task's own branch | 45 |
| The task's session | 5, including #411 and #412 |
| The task's worktree history | 1 |
| A chat that has no task (correct: there was no task) | 1 |
| Nothing (neither shows any sign of a task) | 2 |

No pull request was claimed by two tasks. Today's stored link covers far fewer: of the 58 pull requests opened by
anyone since #347, 35 have one.

**Decisions for Prentice** are in [part 4](#decisions-that-are-prentices). **Two data-safety bugs** turned up on the
way and shouldn't wait for this plan: see [Found along the way](#found-along-the-way).

---

## 1. The model today

### Where things live

A task is one row in `tasks` (`src/db/repos/taskRepo.ts:5`). Each of these is a single value:

| Column | Written by | Guard |
| --- | --- | --- |
| `branch` | Start (`worktree.ts:657`), import | Overwrites. HEAD is never read back into it |
| `worktree_path`, `merge_target`, `parent_task_number` | Start, reparent | One each |
| `github_pr_number` | `linkTaskToPr`, "Create pull request" | Overwrites. Checks neither that the pull request exists nor who else has it |
| | Sweep and detect (`claimGithubPrNumber`) | Only when empty and no live task has it |
| `github_issue_number`, `linear_issue_*` | Create from issue, link | One issue per task, one live task per issue |

A pull request can't be unlinked from a task. Linking a second one replaces the first.

### Four sets of rules answer "which pull request is this task's?"

| Rule | Used by | Matches |
| --- | --- | --- |
| Stored number | Board, menus, Pull requests panel, palette, `task get`, `pr list` | Whatever was last written |
| `pullRequestOf` (`prChain.ts:4`) | Overview, its hover card | Stored number; else open from `task.branch`; else last merged. Accepts a fork's branch of the same name |
| Sweep (`github/service.ts:527`) | Fills the stored number | Open, same repository, newest 50 only |
| Detect (`github/service.ts:489`) | Fills the stored number | Any state, *including closed* |

They disagree in practice. #409 sits on its task's own branch and shows in the Overview, yet its task has no stored
number, so the board shows no badge and offers "Create pull request".

The stored number is filled in unevenly because the sweep runs only for the project on screen while the window is
visible (`MainView.tsx:55`), and detect runs only when a *terminal* opens (`terminalActions.ts:334`), never a chat.
Neither runs in ouid.

### How the Overview finds pull requests

Once a minute (`taskPullRequests.ts`), for each local project and each task in progress or in review:

1. Skip an unlinked task whose branch has no remote-tracking ref.
2. Ask GitHub for the linked number, or else the branch, plus whatever is based on that branch.
3. Follow bases and heads outward, for up to 8 rounds of 20 lookups per query.
4. `buildLocalPart` (`orchestration/local.ts:277`) keeps **one** pull request per task, plus its stack.

A second pull request is seen only if it is stacked on the first. #411 and #412 both target main, so nothing led to
them.

### Every consumer that assumes one

"Holds" means it is keyed by pull request number and already works with several.

**Overview**

| Consumer | Assumption | Effect with several |
| --- | --- | --- |
| `local.ts:277` | One own pull request per task | The others are absent, with no sign of it |
| `graph.ts:300` owners | One number per task | Same |
| `graph.ts:327` stack edges | Recomputes stacks without project, trunk or fork checks | False stacks (reproduced below) |
| `graph.ts:314` | Failed checks count whatever the state | A merged pull request keeps its task marked failing |
| `layout.ts:155` | A row is ordered by its first pull request | Stacks through a second one aren't ordered |
| `NodeCard.tsx` task, PR and group cards | One start point; the first one's state speaks for all | "merged" while two are open |
| `taskGit.ts:17` | The base comes from the one pull request; counts HEAD but prints `task.branch` | Names one branch and measures another |
| `local.ts:184` | Only tasks in progress or in review | A done task takes its open pull requests with it |

**Board, menus, palette, panel**

| Consumer | Assumption | Effect with several |
| --- | --- | --- |
| `KanbanCard.tsx:213` | One badge, no state | The others are unseen |
| `taskMenu.ts:173` | "Pull request #n" *or* "Create pull request" | No way to open a second or reach the rest |
| `PullRequestsPanel.tsx:185`, `github/service.ts:271` | One task per pull request, last one wins | #411 looks taskless |
| `paletteFrecency.ts:58`, `github/service.ts:1048` | One task per pull request, *first* one wins | Disagrees with the row above |
| `SummaryPane.tsx:70` | No stored link means "Check out as task" | Offers a duplicate task for T-704's own work |
| `paletteItems.ts:381` | Hides the linked pull request, since the task row stands for it | It can't be found by number or title |

**Diff, review, lenses, notes**

| Consumer | Assumption | Effect |
| --- | --- | --- |
| Diff base (`worktree.ts:242`) | `mergeTarget`, never the pull request's base | Wrong for the middle of a stack and after a retarget |
| `diffSource.ts:58`, `lens/subjectKeys.ts:12` | Keyed by worktree, not branch | Base choice and lens carry over when the branch changes |
| `diffNotesService.ts:46` | A note whose code is gone is deleted on read | Switching branch can lose notes (read, not reproduced) |
| Pull request diff, drafts, lenses, viewed files | Keyed by number | Holds |

**Lifecycle, hooks, merging**

| Consumer | Assumption | Effect |
| --- | --- | --- |
| Done (`taskCompletion.ts`), trash (`taskTrash.ts`) | Never look at pull requests; count only `task.branch` | Finishes silently with work open or unmerged elsewhere |
| Done hook default | `git push origin HEAD` | Pushes only what is checked out |
| `hookEnvVars.ts:27` | One `OUIJIT_TASK_BRANCH`, no pull request variable | Names one of three |
| "Create pull request" (`github/service.ts:889`) | Pushes `task.branch`, not HEAD; overwrites the link | Can propose the wrong branch and drops the old link |
| `Fixes #n` (`github/service.ts:932`) | Only on pull requests Ouijit opens | An agent's own `gh pr create` gets nothing |
| Merge, queue, close | Keyed by number | Holds, but the task isn't told and a child's `mergeTarget` isn't moved |

**Automations, chats, CLI**

| Consumer | Assumption | Effect |
| --- | --- | --- |
| `pr-changed` payload (`automations/events.ts:153`) | Carries no task and no branch | Each automation has to find the task itself |
| "Fix failing pull requests" | Finds the task by `githubPrNumber` or branch | Finds nothing for #411 or #412. Its step 5 then starts a new task |
| "Turn new issues into tasks" | "Handled" means some task has that `githubIssueNumber` | A task handling two issues leaves one looking new |
| Following | Turn ended, asked, moved column, hook failed | **There are no pull request notifications today** |
| CLI reference (`hookServer.ts:589`, `:751`), `agents.astro:68` | `PR=$(ouijit task current \| jq .githubPrNumber)` | Agents draft on the wrong pull request, or on `null` |
| `pr link` | Replaces | The obvious repair for T-704 loses #409 (reproduced) |

**Sandbox and other machines**

- A sandboxed task can write only its own branch's ref (`sandbox/gitDir.ts:44`), so it can't create a branch, though
  the reference text says it can write "the repo's … branches". It can still push `HEAD:another-name`, which leaves
  nothing in git locally.
- Each machine's ouid reads its own projects with its own `gh` and sends the Overview its part. A machine may run an
  older Ouijit, so new fields must be optional.

---

## 2. Use cases

**How today was checked.** *Reproduced* means I ran the app's real code against real git repositories in a temp
folder, with a stand-in `gh` program that implements the queries Ouijit sends, returns only the fields asked for, and
fails on anything it doesn't model. *Read* means from the code only.

| # | Situation | Today | Should be |
| --- | --- | --- | --- |
| 1 | One task, three pull requests, three branches | **One shown, two vanish** (reproduced). `pr link 411` swaps #409 for #411 (reproduced) | All three under the task |
| 2 | One task owns a stack | Shown whole, but only one line is solid; the rest look like someone else's (reproduced) | All solid, in stack order |
| 3 | A stack across tasks | Works while every task is in flight. When the top task is done, its pull request moves under another task (reproduced) | Each stays with its own task; the stack is drawn between them |
| 4 | A task pushes to an existing pull request's branch | Nothing until someone runs `pr link` (reproduced) | Linked once the pull request's newest commit is one made in the task's worktree |
| 5a | A task made from a pull request | Linked. Its branch isn't saved, so a start that fails can later use a fresh branch (read) | Branch and link saved together |
| 5b | A task made from an issue | Linked. One issue only | Also allows several issues |
| 6 | Subagents and separate clones | Missed (#411, #412). Subagent worktrees land in the *main* checkout's `.claude/worktrees`, so their location says nothing about the task | Linked through the session. A background subagent's steps aren't stored today, so those fall back to other proof, or show with no task |
| 7a | Branch renamed | Pull request vanishes from the Overview (reproduced) | Link unaffected; `task.branch` follows a rename made in its worktree |
| 7b | Branch deleted after merge | Merged pull request vanishes once the remote ref is pruned (reproduced) | Link unaffected |
| 7c | Force-pushed | Fine | Same |
| 7d | Branch reused for a second pull request | Second is never seen; the task stays on the merged one (reproduced). 8 branches in this repository have had two | Both linked; the open one leads |
| 8a | Merged | Shown while the task is in flight, if 7b doesn't bite | Shown while the task is in flight, folded when others are open |
| 8b | Closed unmerged | Not found by branch; shown if linked. Detect links it, the Overview's own match doesn't (reproduced) | Same rule as merged, worded "closed" |
| 9 | From a fork | The Overview gives your task a stranger's pull request if the branch names match (reproduced). A fork whose branch is called `main` makes every pull request look stacked on it (reproduced) | A fork is never matched by branch name, never part of a stack, and linked by number only |
| 10 | Two tasks, one branch | Overview shows both; the board badges only one; `pr list` names whichever is last (reproduced) | One automatic link; the second task can be added by hand; one shared rule picks who leads |
| 11 | Opened by hand on GitHub from a task's worktree | Found only if it is on `task.branch` | Found by branch or worktree history |
| 12 | Retargeted | Overview follows; the diff base and `mergeTarget` don't (reproduced) | The diff follows the pull request's base |
| 13 | Task with no pull request | Fine | Same, at no request per task |
| 14 | Your pull request with no task | **Never shown** (reproduced), including when its task is done | Shown as having no task |
| 15 | Another machine | Same rules there | Same rules there; older versions show one as now |
| 16 | Several repositories in one task | Not possible. T-704-style `gh -R other/repo` work is lost | A link can name another repository. Worktrees for them remain T-691 |
| 17 | 2,000 open pull requests | An older one is never swept into a link, and the panel's Authored group is empty although one is yours (reproduced) | Found, whatever its age |

Also reproduced: a pull request in one project can be drawn as stacked on one in *another project* when branch names
match.

### What GitHub charges

Measured on `microsoft/vscode`, 3,551 open pull requests. The allowance is 5,000 points an hour, shared with every
tool using the same login.

| Request | Points | Time |
| --- | --- | --- |
| 20 newest pull requests, number, branch and author only | 1 | 0.9 s |
| 50 branches looked up, thin | 1 | 1.4 s |
| 20 by number, everything a row shows | 1 | 3.3 s |
| 50 by number, everything | 1 | 5.5 s |
| 100 by number, everything | **fails** | |
| 20 by branch, everything | 2 | 2.9 s |

Points are cheap; GitHub's own computing time is what runs out. So look things up thinly, ask for detail by number,
and keep to 20 a query. That repository gets about 55 new pull requests a day, so "what is new since a minute ago" is
nearly always one short page.

---

## 3. How other tools model this

**Several started with one pull request per workspace, and are moving off it.**

| Tool | Model | Gets right | Gets wrong |
| --- | --- | --- | --- |
| **Paradev** (was Superset), [source](https://github.com/ParadevAI/Paradev) | A current pull request per workspace, plus a many-to-many table, plus one remembered unlink | Reads finished ones no more; a failed lookup never clears a link; reads GitHub's own stacks | Learns only from the checked-out branch, so it would miss T-704's ([#8473](https://github.com/ParadevAI/Paradev/issues/8473)) |
| **Orca**, [source](https://github.com/stablyai/orca) | One linked pull request, plus a list of attached items | Spots addresses in agent output; several repositories | Accepts an address only if it matches the checked-out branch. A cleanup check deleted links people had made by hand ([#31962](https://github.com/stablyai/orca/issues/31962)). Stacks show one layer ([#38554](https://github.com/stablyai/orca/issues/38554)) |
| **Conductor**, [changelog](https://www.conductor.build/changelog/0.105.0-gpt-6-3-astra) | Docs say one workspace, one branch. Since Dec 11, agents "add every pull request they create to their workspace" | Same direction as this plan; stacks | A stricter branch match lost merged pull requests ([#34](https://github.com/meltylabs/conductor-releases/issues/34)). How it detects them isn't public |
| **Vibe Kanban**, [source](https://github.com/BloopAI/vibe-kanban) | Pull requests in their own table, one workspace each | Archives only when none is still open | Knows only those it opened itself ([#2050](https://github.com/BloopAI/vibe-kanban/issues/2050)) |
| **Emdash**, [source](https://github.com/generalaction/emdash) | Nothing stored; worked out on each read | Matches the fork's repository as well as the branch | Fetches every open pull request each minute; users ran out of quota ([#1704](https://github.com/generalaction/emdash/issues/1704)) |
| **Claude Code**, [docs](https://code.claude.com/docs/en/agent-view.md) | Many per session, learned from the commands it runs | Works in any folder; "3 PRs" in one row | Its auto-fix followed only the first, though all were on screen ([#65488](https://github.com/anthropics/claude-code/issues/65488)). That is our automation's bug too |
| **Codex app** | By branch, any state | | An old pull request from `main` showed on every chat ([#25392](https://github.com/openai/codex/issues/25392)) |
| **GitHub** | Issues and pull requests are many-to-many. [Stacks](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests) are now real objects, readable on each pull request | The number outlives its branch; merged ones stay in their stack | Renaming a pull request's branch on GitHub [closes it](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-branches-in-your-repository/renaming-a-branch). The first `Fixes` to merge closes the issue |
| **Linear**, [docs](https://linear.app/docs/github) | Many per issue; links can close or merely contribute | The issue moves when the "final linked PR" does | A link you remove by hand "can return" |
| **Graphite**, [docs](https://graphite.com/docs/command-reference) | A branch is a pull request; no task above it | Best at stacks; "frozen" marks work you build on but don't own | Unrelated pull requests can't be grouped. Branches it wasn't told about are left out |

**What this plan takes from them**

- Links are rows, and only a person removes one. A branch check may add a link but never delete it.
- "The current pull request" is worked out from the links. It never owns them.
- A lookup that failed isn't an answer of "none".
- A branch name alone isn't proof. `cli/cli` has 302 pull requests from branches called `patch-1`.
- Stacks and ownership are separate, and GitHub's own stack is used where there is one.
- Automations read the same links the screen does.
- Finished pull requests cost nothing. Paradev measured about 60% of its requests going on merged ones
  ([#8031](https://github.com/ParadevAI/Paradev/issues/8031)).

**What I found none of them doing:** checking that a pull request was created *during* the step that printed its address.

---

## 4. The proposed model

### How a task knows what it produced: both, in a fixed order

Deriving alone fails: nothing in git or on GitHub ties #411 to T-704. Recording alone fails too: a person can open a
pull request in a browser. So Ouijit finds pull requests by asking GitHub, attributes each with evidence it holds
locally, and **records the answer once**. After that the link doesn't depend on the evidence still existing.

A new pull request is linked to the first task that matches:

1. **Its branch is a task's own branch**, in the same repository. This comes first because one agent may open the
   pull request for another task's branch: the project chat did that for T-674, T-677, T-680 and T-682.
2. **A task's session created it.** A step in that session printed the pull request's address, and GitHub says it was
   created *while that step was running*. This works for any agent, tool, folder or clone.
3. **Its branch has been checked out in a task's worktree**, by git's own log of that worktree. The default branch
   and other tasks' branches don't count.

Branch matches (1 and 3) also need the pull request to be newer than the task, or its newest commit to be in the
task's history. Without that, an old pull request from a reused branch name would attach itself. The default branch is
never matched.

An existing pull request is adopted when its newest commit is one git logged as *made* in a task's worktree. Checking
a branch out to read it isn't enough.

**Why the timing in rule 2 matters.** Agents print the addresses of pull requests they only looked at. Claude Code
keeps its own list of a session's pull requests, and it already ties #412 to this task because I read it. Going by
any printed address would have tied 7 pull requests to more than one task. With the timing check, none were.

**Limits, stated plainly**

- A pull request opened by a background subagent, on a branch no task's worktree had, isn't attributed. It shows with
  no task, and `ouijit pr link` fixes it.
- Rule 2 needs the address to be printed. An agent that hides the output, or creates the pull request outside its
  session, relies on rules 1 and 3.
- In terminals, Ouijit sees agent hooks rather than steps. The hook would have to pass on any address the step printed,
  with the previous hook bounding when it began. This is **unproven** and is the riskiest piece, so it gets its own
  phase.
- #412 contains #409 but targets main, so GitHub has no record that it is stacked. They show side by side.

### Data

```sql
CREATE TABLE task_pull_requests (
  project_path TEXT NOT NULL,
  task_number  INTEGER NOT NULL,
  repo         TEXT NOT NULL DEFAULT '',  -- '' is the project's own; else host/owner/name
  pr_number    INTEGER NOT NULL,
  source       TEXT NOT NULL,             -- branch | session | worktree | commit | user | checkout | migrated
  linked_at    TEXT NOT NULL,
  removed_at   TEXT,                      -- set when a person unlinks it
  PRIMARY KEY (project_path, task_number, repo, pr_number)
);

CREATE TABLE pull_requests (              -- last known facts, so screens draw without asking
  project_path TEXT NOT NULL,
  repo         TEXT NOT NULL DEFAULT '',
  pr_number    INTEGER NOT NULL,
  summary      TEXT NOT NULL,             -- title, state, draft, head, base, checks, review, size, stack
  read_at      TEXT NOT NULL,
  PRIMARY KEY (project_path, repo, pr_number)
);
```

- **`removed_at`**: an unlinked pull request must not come back. Linear's docs admit theirs can.
- **`repo` is empty for the project's own**, so renaming the repository on GitHub breaks nothing.
- **No branches table.** T-704 pushed four throwaway branches that never became pull requests. A branch matters here
  only as evidence. `task.branch` stays, meaning *the branch the task's worktree was made on*. The branch checked out
  now is read from git when needed.
- **`source` is for explaining a link**, not for behavior.

One module, `src/github/taskWork.ts`, holds every rule as pure functions, used by the main process and the renderer:

| Function | Answers |
| --- | --- |
| `attribute(pr, evidence)` | Which task, if any |
| `leadPullRequest(task)` | The one to name when there's room for one: open before merged before closed, then own branch, then oldest |
| `leadTask(pr)` | Not done before done, then own branch, then latest link |
| `stacksOf(prs)` | Stack order: GitHub's own stack where there is one, else base and head within one repository, never through the default branch or a fork |

### Staying cheap

One reader in ouid replaces the sweep, detect, and the Overview's minute read. Per project, each minute:

1. **What's new?** The newest 20 pull requests, thin, back to the last one seen: 1 point. After a long sleep it pages
   back up to 5 times, then looks up the in-flight tasks' branches directly, 50 to a point.
2. **What changed on linked ones?** Those not merged, by number, 20 to a query, 1 point each. A merged pull request is
   read once more and never again.
3. **Nothing per task, and no scan of open pull requests.**

A step that prints a pull request address triggers step 1 at once, so a new one appears in seconds.

| | Today | Proposed |
| --- | --- | --- |
| Quiet project | 0 to 1 point a minute | 1, or 1 every 5 minutes with no session open |
| 61 tasks in flight | 7 queries a minute (reproduced), roughly 10 to 15 points | 5 queries, about 5 points |
| 2,000 open pull requests | Older ones missed | No difference in cost |

The rest of the allowance matters when many projects are open, so below 1,000 remaining points the reader slows to
every 5 minutes.

### What each consumer becomes

| Area | Change |
| --- | --- |
| **Overview** | A task has a list. The main process sends each pull request with its tasks and what it is stacked on; the graph stops working either out. Solid means linked to this task, dashed means only in the same stack. Yours with no task get one folded row per project |
| **Board card** | One open pull request: as now, plus its state. Several: "3 pull requests", opening a list |
| **Task menu** | Lists them all. "Create pull request" stays available whenever the checked-out branch has none, and names the branch it will push |
| **Pull requests panel** | Tasks from the shared rule. A pull request that has a task offers to open it, not to make another |
| **Palette** | A task row is found by any of its pull requests' numbers or titles |
| **Diff panel** | The default base is the base of the pull request on the checked-out branch, else the merge target. Base choice and lens are kept per branch |
| **Lenses, drafts, review** | No change: keyed by number |
| **Done, trash** | Say what is still open or unmerged across all of the task's pull requests. Neither blocks |
| **Merge** | When a pull request merges and another task's work is based on it, that task's merge target moves with it |
| **Hooks** | Add `OUIJIT_TASK_PRS`, numbers separated by spaces. `OUIJIT_TASK_BRANCH` is unchanged |
| **`task get`, `task list`, `task current`** | Add `pullRequests: [{number, repo, url, title, state, head, base, checks}]`. `githubPrNumber` stays, as the lead one, so existing scripts work |
| **`pr link`, `pr list`** | `link` adds. New `pr unlink <n> --task <t>`. `list` gives every task of each |
| **`pr-changed` events** | Carry `tasks: [{number, status}]`, `head` and `base`. Add `opened` and `closed` |
| **"Fix failing pull requests"** | Uses `tasks` from the event, and `pullRequests` in its sweep. This is Prentice's own automation, so I'd propose the new text rather than change it |
| **"Turn new issues into tasks"** | Its check reads every issue linked to a task |
| **Following** | A task's followers can be told about its pull requests. The model makes this possible; T-688 is where it belongs |
| **CLI reference, `agents.astro`, `cli.astro`, `llms.txt`** | Replace the `jq .githubPrNumber` snippet. Correct the sentence on what a sandbox may write |
| **Other machines** | `OrchTask.prs` is optional; without it, use `pr` as now |
| **`projectPathRename`, purge, `dev-db.mjs`, `seedData.json`** | Carry the new tables |

### Issues

An issue is why a task exists; a pull request is what came out of it. Which issues a pull request *closes* is already
recorded by GitHub, so Ouijit reads that and stores nothing.

A task may have several issues, in a `task_issues` table of the same shape. Two tasks on one issue stays refused
automatically but is allowed by explicit link, because splitting an issue is ordinary. When Ouijit opens one of several
pull requests for a task, it writes `Fixes #n` only if no other is open. Otherwise it writes `Part of #n`, since the
first `Fixes` to merge closes the issue.

### Several repositories

The `repo` column is all this plan adds. A task whose agent opens a pull request elsewhere (`gh -R`) is linked by rule
2 and shown. Worktrees for several repositories, their sandbox grants and a diff switcher remain T-691, which could
then store its pull requests with no schema change.

### Migration

1. The migration creates the tables and copies each `github_pr_number` and issue as a `migrated` link. 128 tasks in
   Prentice's database have a pull request.
2. On first run, ouid replays stored chats for tasks not yet done, using rule 2. That alone would link #411 and #412 to
   T-704. Older builds didn't store when a step ended, so the next step's start stands in; the 54-pull-request run
   above includes that.
3. The old column is still *written*, with the lead pull request, so going back to an older build loses nothing. No
   code reads it.
4. Done tasks aren't backfilled.

### Testing

- **The matrix is the test.** One table-driven integration test has a row per situation in part 2: real git
  repositories, real clones and worktrees, and the stand-in `gh` program. It asserts what each surface shows.
- **T-704 as it happened** is a row: clone inside the worktree, new branch there, pushed by address, never fetched.
- **One rule checked on every row:** each open pull request of yours is in the Overview exactly once, under a task or
  under "no task".
- **The stand-in can't drift:** its replies are checked against responses recorded once from GitHub, the cassette
  direction `CLAUDE.md` describes.
- **Cost is asserted:** requests a minute with 2,000 open pull requests equals the number with 20.
- **Rows from other tools' bugs:** an old pull request on a reused branch, a hand-made link surviving a refresh, a
  failed lookup changing nothing, and an unlinked one staying unlinked.
- Existing `overviewStacks`, `overviewPullRequests` and `githubPrDetection` tests move onto it, removing their mocks of
  `github/client`.

### Rejected alternatives

| Alternative | Why not |
| --- | --- |
| Make `github_pr_number` a list, matched by branch as now | Fixes the display and still misses #411 and #412 |
| Watch branches made in the task's worktree | Misses clones and pushes by address, and picks up throwaway branches |
| Match the `-704` ending agents tend to copy | A naming habit, not proof. #349, #378 and #379 don't have it, and numbers in names can mean issues |
| Trust any address a session prints, or Claude Code's own list | Links pull requests that were only read, and the list is for one agent |
| Ask agents to run `ouijit pr link` | Worth documenting as a repair. It can't be the mechanism, since it fails silently when forgotten |
| Wrap `gh`, or install git hooks | Intrudes on the user's tools, conflicts with repositories' own hooks, and misses GitHub's website, MCP servers and other clones |
| Trace every git command through `GIT_TRACE2_EVENT` | Reaches clones and any agent, but reports pushes rather than pull requests, and needs a sandbox grant. Kept in mind if terminal hooks fall short |
| Mark the pull request's body or commits with the task | Writes Ouijit's bookkeeping into other people's repositories |
| Search GitHub for `author:@me` each minute | One point, but searches have their own limit of 30 a minute, and it misses pull requests opened under another login |
| Derive every time, store nothing | Evidence disappears: worktrees are trashed, branches deleted, chats removed |
| Create a task per pull request | Splits one piece of work to suit the schema |

### Decisions that are Prentice's

1. **Your pull requests with no task: show them in the Overview?** I recommend yes, one folded row per project. The
   alternative keeps the Overview to tasks only, and then something can still go missing.
2. **A done task whose pull requests are still open: does it stay in the Overview?** I recommend yes, until they
   merge or close. Otherwise marking a task done hides unfinished work.
3. **How long do merged and closed ones stay?** I recommend for as long as the task is in flight, folded to "2 merged"
   when others are open.
4. **Several issues on one task?** I recommend yes, as the last phase. It is separable.
5. **Do the two data-safety fixes below go first, on their own?** I recommend yes.

---

## 5. Cost, order and what changes on screen

Times are for me, building and testing in a task like this one. They are estimates, mostly test and gate runs, and leave out review and CI.

| Phase | What you'd see | Size | My time |
| --- | --- | --- | --- |
| **0. Safety fixes** (own pull request) | Nothing, except that two ways to lose track of work are gone | ~150 lines | 10 to 15 min |
| **1. Links, reader, attribution, Overview, CLI** | T-704 shows all three. A new pull request appears in seconds. No false stacks. `pr link` adds, `pr unlink` exists | ~1,600 lines, half tests | 1 to 1.5 h |
| **2. Agents and automations** | Automations find the right task and don't start duplicates. The agent reference is right | ~400 lines | 20 to 30 min |
| **3. Board, menus, panel, palette, diff base, done and trash wording** | A card shows all its pull requests with their state. The diff compares against the right base | ~900 lines | 45 to 60 min |
| **4. Terminals** | Agents in terminals get the same linking as chats | ~300 lines, four agents | 30 to 45 min, starting with a trial that decides if it works |
| **5. Issues** | A task can hold several issues | ~500 lines | 30 min |

Phases 1 and 2 belong in one release: until 2 lands, "Fix failing pull requests" can still start a duplicate task.
Phase 3 needs a mock of the card with several pull requests first. Phases 4 and 5 can wait or be dropped.

The riskiest parts are phase 4's hooks, and layout in the Overview once a task has several separate stacks.

---

## Found along the way

These are separate from the model. The first two can lose track of work and shouldn't wait.

1. **Restarting a task can strand its commits.** If its worktree is gone and the task was renamed since, Start makes a
   new branch from the new name and overwrites `task.branch` (`worktree.ts:587`). The old commits stay on a branch no
   task knows. *Reproduced.*
2. **Recovering a worktree can adopt your project folder.** If the task's worktree is gone and its branch is checked
   out in the project folder, recovery records the *project folder* as the task's worktree (`worktree.ts:883`).
   *Reproduced.* Trashing that task would then send the project folder to the system Trash: `trashTask` has no check
   against it. I read that last step and did not run it.
3. A merged pull request whose checks failed keeps its task marked failing in the Overview. *Reproduced.*
4. The Pull requests panel's "Authored" group covers only the 50 most recently updated open pull requests.
   *Reproduced.*
5. A failed `gh pr list` is treated as "no pull requests" (`github/api.ts:900`). *Read.*
6. A task made from a fork's pull request pushes to `origin`, not the fork. *Read.*

## How this was researched

- Two code audits and two studies of other tools ran in parallel. I checked what the plan relies on. One audit claim
  was wrong and is left out: the sweep does *not* link forks, since `listPrs` filters them.
- Reproductions ran with a temp `HOME`, against temp repositories. No branch, comment or pull request was created on
  GitHub. The test and its stand-in `gh` are not in this branch.
- The attribution figures come from read-only passes over Ouijit's database, git's logs and `gh pr list`. They cover
  one person, one repository and mostly Claude in chats. Codex, pi, OpenCode and ACP steps carry the same fields, but I
  haven't tested the rule on real pull requests from them. The age check on branch matches was added afterwards, from
  other tools' bugs, and wasn't part of that run.
