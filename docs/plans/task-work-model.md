# Connect every pull request a task opens to that task

T-706. Nothing is built.

**What Prentice sees.** When a task's work opens several pull requests, all of them show under it in the Overview, each
with a solid line. T-704 shows #409, #411 and #412. Nothing else on screen changes.

## What changes

**Links.** A small table, `task_pull_requests`, holds a task's links: project, task, pull request number, and whether a
person removed it. No check ever drops a link.

**Automatic linking**, for the project's own repository, in either of two ways:

- **The task's branch, as today.** The Overview's existing read also saves what it finds, and keeps looking at the
  branch after a first link, so a second pull request from it is found too. It saves one that is open, or was opened
  after the task was created. Forks don't count.
- **The task's session.** When a chat step prints a pull request's address, Ouijit asks GitHub about that number once.
  If it was created during that step, it is linked. If it's on another task's own branch, it goes to that task.

**No new polling.** The session gives the number, and the branch check rides on a read that already runs.

**Overview.** It draws all of a task's links instead of one, plus the stacks they sit in, as now.

**CLI**

- `ouijit pr link <n> --task <t>` adds a link. `--remove` takes a wrong one off, and it stays off.
- `task get`, `current` and `list` gain `pullRequests: [409, 411, 412]`. `githubPrNumber` stays: the first one linked.
- The CLI reference and docs describe both. "Fix failing pull requests" needs one phrase changed when this ships, to
  look in `pullRequests`; until then it can still start a duplicate task.

**Existing tasks.** Today's single links are copied over. For tasks in flight, stored chat steps are checked once by the
session rule, which finds #411 and #412. That costs a request or two.

**What it won't catch.** A pull request opened off the task's branch by an agent in a terminal, or by a background
subagent. Those need `pr link`.

## Tests

Real git repositories and a stand-in `gh`:

- T-704 as it happened: one pull request on its branch, two pushed from separate clones, all three under the task.
- Reading a pull request's address links nothing.
- A second pull request from the task's branch is linked, and the first stays.
- Links survive the branch being deleted and a failed read. A removed link doesn't come back.
- `pr link` adds; the task commands list all; `githubPrNumber` still answers.
- The copy of old links, and the one-time check of stored steps.

## Size and time

About 250 lines of code and 250 of tests, in one pull request. Roughly 30 to 45 minutes of my time, not counting review
and CI.

**Decisions for Prentice:** none.

---

Not part of this plan, two bugs reproduced on the way: restarting a renamed task whose worktree is gone strands its commits on the old branch.
Recovering a missing worktree can record the project folder as the task's, so trashing that task could trash the project folder.
