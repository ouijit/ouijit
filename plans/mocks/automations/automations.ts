import { PART, PINNED_INBOX, STATE, STEP, type AutoState } from './mockState';

/** done: finished cleanly without reporting; its summary is the first line of its final message. */
export type Outcome = 'nothing' | 'reported' | 'done' | 'needs' | 'failed' | 'running';

export interface Run {
  id: string;
  /** "10:45", or a day for daily automations. */
  at: string;
  /** What woke it: "Schedule", "Run now", an Ouijit event in words, or "CLI" / "URL" for the endpoint. */
  woke: string;
  /** For the endpoint: the call's id. */
  wokeId?: string;
  /** Further events folded into the same run. */
  more?: number;
  outcome: Outcome;
  /** One line: what it did, or why it failed. */
  summary: string;
  /** Needs you and not yet opened: bold, as an unread row. */
  unread?: boolean;
  /**
   * A run with no agent: `command` ran the command alone (its line is the output's last line);
   * `check` ran the command first and it printed nothing, so no agent woke.
   */
  kind?: 'command' | 'check';
  /** What the command printed, its tail as kept; and how it exited. */
  output?: string[];
  exit?: number;
}

export type Trigger =
  | { kind: 'schedule'; /** What follows "Every". */ every: string; next?: string }
  | { kind: 'event'; label: string }
  | {
      kind: 'endpoint';
      /** Set when it also takes requests at a URL on ouid; otherwise only the CLI reaches it. */
      url?: string;
      /** Advanced: a command ouid keeps running, which calls the endpoint itself. */
      keepRunning?: { command: string; since: string };
    };

export type DeliverySource = 'Schedule' | 'Ouijit event' | 'CLI' | 'URL';

/** One event reaching the automation, whether or not it started a run. */
export interface Delivery {
  at: string;
  source: DeliverySource;
  /** The idempotency key: the caller's --id, the event's own id, or the tick. */
  id: string;
  status: 'accepted' | 'deduped' | 'capped' | 'skipped';
  run?: string;
}

export interface Automation {
  id: string;
  title: string;
  /** A project's name, or null for one that stands on its own, as a main chat does. */
  project: string | null;
  machine: string;
  /** Where a run starts: the project's folder, or for a standalone one its own folder unless you pick another. */
  startIn: string;
  /** Standalone only: pinned to the band, as a main chat can be. */
  pinned?: boolean;
  agent: string;
  sandbox: string;
  /** Its folder's name, and its name on the CLI. */
  slug: string;
  triggers: Trigger[];
  deliveries?: Delivery[];
  /** Runs an hour it accepts events for; past it, deliveries are refused. 30 unless set. */
  cap?: number;
  state: AutoState;
  /** With a schedule: when it runs next. */
  next?: string;
  last?: string;
  /** A run's result waits on you: the row is bold and in Inbox until opened. */
  needsYou?: boolean;
  /** The page's status line, in a sentence. */
  sentence: string;
  instructions: string;
  /** Run first: alone it is the whole run; with instructions the agent wakes only on output. */
  command?: string;
  notes: string;
  runs: Run[];
}

const nothing = (id: string, at: string, woke = 'Schedule'): Run => ({
  id,
  at,
  woke,
  outcome: 'nothing',
  summary: 'Nothing to report',
});
const gh = (id: string, at: string): Run => ({
  id,
  at,
  woke: 'Schedule',
  outcome: 'failed',
  summary: 'gh isn’t logged in',
});

const PR_RUNS: Run[] = [
  nothing('r1050', '10:50'),
  {
    id: 'r1045',
    at: '10:45',
    woke: '#418 asked for your review',
    more: 1,
    outcome: 'reported',
    summary: 'Reviewed #418: two draft comments to send',
  },
  nothing('r1040', '10:40'),
  { id: 'r1035', at: '10:35', woke: 'Schedule', outcome: 'reported', summary: 'Nudged T-31, quiet since Tuesday' },
  nothing('r1030', '10:30'),
  {
    id: 'r1027',
    at: '10:27',
    woke: '#415 asked for your review',
    outcome: 'needs',
    summary: '#415: the author asked whether to split the migration',
  },
  nothing('r1025', '10:25'),
  { id: 'r1021', at: '10:21', woke: 'Run now', outcome: 'reported', summary: 'Reviewed #417 and approved it' },
  nothing('r1020', '10:20'),
];

const pr = (): Pick<Automation, 'runs' | 'next' | 'last' | 'sentence'> => {
  switch (STATE) {
    case 'running':
      return {
        runs: [{ id: 'rnow', at: '10:55', woke: 'Schedule', outcome: 'running', summary: 'Running…' }, ...PR_RUNS],
        last: '10:50',
        sentence: 'Running since 10:55.',
      };
    case 'paused':
      return { runs: PR_RUNS, last: '10:50', sentence: 'Paused. Last run 10:50.' };
    case 'degraded':
      return {
        runs: [gh('r1047', '10:47'), gh('r1042', '10:42'), ...PR_RUNS.slice(2)],
        next: '4m',
        last: '10:47',
        sentence: 'The last 2 runs failed: gh isn’t logged in on this Mac. A third failure pauses it.',
      };
    case 'failed':
      return {
        runs: [gh('r1052', '10:52'), gh('r1047', '10:47'), gh('r1042', '10:42'), ...PR_RUNS.slice(2)],
        last: '10:52',
        sentence: 'Paused after 3 failed runs in a row: gh isn’t logged in on this Mac.',
      };
    default:
      return {
        runs: PR_RUNS,
        next: '4m',
        last: '10:50',
        sentence: 'Next run in 4m. Last run 10:50, nothing to report.',
      };
  }
};

const PR_NEXT: Record<AutoState, string | undefined> = {
  active: 'Next at 10:55',
  running: undefined,
  paused: undefined,
  degraded: 'Next at 10:52',
  failed: undefined,
};

const PR: Automation = {
  id: 'a-pr',
  slug: 'review-meza-prs',
  title: 'Review meza PRs',
  project: 'meza',
  machine: 'This Mac',
  startIn: '~/Ouijit/projects/meza',
  agent: 'Claude',
  sandbox: 'Sandbox',
  triggers: [
    { kind: 'schedule', every: '5 minutes', next: PR_NEXT[STATE] },
    { kind: 'event', label: 'A pull request in meza asks for your review' },
  ],
  state: STATE,
  deliveries: [
    { at: '10:50', source: 'Schedule', id: '10:50', status: 'accepted', run: 'r1050' },
    { at: '10:45', source: 'Ouijit event', id: 'meza#418:review_requested', status: 'accepted', run: 'r1045' },
    { at: '10:45', source: 'Schedule', id: '10:45', status: 'accepted', run: 'r1045' },
    { at: '10:40', source: 'Schedule', id: '10:40', status: 'accepted', run: 'r1040' },
    { at: '10:27', source: 'Ouijit event', id: 'meza#415:review_requested', status: 'accepted', run: 'r1027' },
  ],
  instructions:
    'Review meza pull requests that ask for a review from pbjer: read the diff, stage draft comments, and approve what is ready. Then look over meza’s tasks in progress and nudge any that have been quiet for a day.',
  notes:
    'Reviewed through #418. #415 waits on its CI fix; look again when it’s green. T-31 nudged at 10:35, quiet since Tuesday.',
  ...pr(),
};

const CI: Automation = {
  id: 'a-ci',
  slug: 'watch-ci-on-main',
  title: 'Watch CI on main',
  project: 'ouijit',
  machine: 'This Mac',
  startIn: '~/Ouijit/projects/ouijit',
  agent: 'opencode',
  sandbox: 'Host',
  triggers: [{ kind: 'schedule', every: '5 minutes', next: 'Next at 10:55' }],
  state: 'active',
  next: '2m',
  last: '10:50',
  sentence: 'Next run in 2m. Last run 10:50, nothing to report.',
  instructions:
    'Look at the latest CI run on main. If it failed and the failure is new, find the commit that broke it and report the failing test and the likely cause. If it’s one you’ve reported, say nothing.',
  notes: 'main green since 10:20. e2e chat-follow is flaky on macOS runners; only report it if it fails twice in a row.',
  runs: [
    nothing('ci1050', '10:50'),
    nothing('ci1045', '10:45'),
    nothing('ci1040', '10:40'),
    nothing('ci1035', '10:35'),
    nothing('ci1030', '10:30'),
    { id: 'ci1025', at: '10:25', woke: 'Schedule', outcome: 'done', summary: 'main is green: 412 tests pass' },
    { id: 'ci1020', at: '10:20', woke: 'Schedule', outcome: 'reported', summary: 'main is green again after a41c2f' },
    { id: 'ci1015', at: '10:15', woke: 'Schedule', outcome: 'reported', summary: 'main is red: resume.test.ts, since 9e07b1' },
  ],
};

const BRIEF: Automation = {
  id: 'a-brief',
  slug: 'morning-brief',
  title: 'Morning brief',
  project: null,
  machine: 'This Mac',
  startIn: '~/Ouijit/automations/morning-brief',
  agent: 'Claude',
  sandbox: 'Host',
  triggers: [{ kind: 'schedule', every: 'day at 8:00', next: 'Next tomorrow at 8:00' }],
  state: 'active',
  next: '21h',
  last: '8:00',
  sentence: 'Next run tomorrow at 8:00. Last run 8:00, a brief of 6 lines.',
  instructions:
    'Look over every project’s board and what changed since yesterday’s brief: tasks moved, pull requests opened or merged, chats left waiting. Write six lines or fewer on what needs me today, most pressing first.',
  notes: 'Yesterday’s brief flagged #415 and T-31; both still open. Skip prntc unless something moves there.',
  runs: [
    { id: 'b19', at: '8:00', woke: 'Schedule', outcome: 'reported', summary: 'Brief: 6 lines, #415 first' },
    { id: 'b18', at: 'Dec 18', woke: 'Schedule', outcome: 'reported', summary: 'Brief: 4 lines, T-677 first' },
    { id: 'b17', at: 'Dec 17', woke: 'Schedule', outcome: 'reported', summary: 'Brief: 5 lines, night-shift was down' },
    { id: 'b16', at: 'Dec 16', woke: 'Run now', outcome: 'reported', summary: 'Brief: 3 lines' },
  ],
};

const INBOX: Automation = {
  id: 'a-inbox',
  slug: 'file-inbox',
  title: 'File ~/Inbox',
  project: null,
  machine: 'This Mac',
  startIn: '~/Ouijit/automations/file-inbox',
  pinned: PINNED_INBOX,
  agent: 'pi',
  sandbox: 'Sandbox',
  triggers: [{
      kind: 'endpoint',
      keepRunning: {
        command: 'fswatch ~/Inbox | while read f; do ouijit automation trigger file-inbox --payload "$f" --id "$f"; done',
        since: 'Running since Dec 17',
      },
    },],
  state: 'active',
  last: '9:14',
  sentence: 'Last run 9:14, a file filed.',
  deliveries: [
    { at: '9:14', source: 'CLI', id: '~/Inbox/invoice-dec.pdf', status: 'accepted', run: 'i0914' },
    { at: '9:14', source: 'CLI', id: '~/Inbox/invoice-dec.pdf', status: 'deduped' },
    { at: '8:02', source: 'CLI', id: '~/Inbox/IMG_2208.heic', status: 'accepted', run: 'i0802' },
    { at: '8:02', source: 'CLI', id: '~/Inbox/IMG_2207.heic', status: 'accepted', run: 'i0802' },
  ],
  instructions:
    'Each event’s payload is a path in ~/Inbox. If the file is new, work out what it is, give it a clear name, and file it where its kind lives. Receipts and invoices go under ~/Documents/Taxes by year.',
  notes: 'Receipts → ~/Documents/Taxes/2026. Photos of whiteboards → ~/Pictures/Boards.',
  runs: [
    { id: 'i0914', at: '9:14', woke: 'CLI', wokeId: '~/Inbox/invoice-dec.pdf', outcome: 'reported', summary: 'Filed in Taxes/2026' },
    { id: 'i0802', at: '8:02', woke: 'CLI', wokeId: '~/Inbox/IMG_2207.heic', more: 1, outcome: 'reported', summary: 'Renamed both, moved to Pictures/Boards' },
    { id: 'i1840', at: 'Dec 18', woke: 'CLI', wokeId: '~/Inbox/notes.md', outcome: 'reported', summary: 'Appended to Weekly notes' },
    { id: 'i1712', at: 'Dec 17', woke: 'CLI', wokeId: '~/Inbox/Screenshot 2026-12-17.png', outcome: 'nothing', summary: 'Left it: not sure where it goes' },
  ],
};

const THREADS: Automation = {
  id: 'a-threads',
  slug: 'social-threads',
  title: 'Social threads',
  project: 'Odd jobs',
  machine: 'night-shift',
  startIn: '~/Ouijit/projects/odd-jobs',
  agent: 'Codex',
  sandbox: 'Sandbox',
  triggers: [
    { kind: 'endpoint', keepRunning: { command: './poll-mentions.sh --every 120', since: 'Running since Dec 18' } },
  ],
  state: 'active',
  last: '10:31',
  sentence: 'Last run 10:31, a thread added to today’s report.',
  cap: 3,
  deliveries: [
    { at: '10:31', source: 'CLI', id: 'reddit:1hq3x2', status: 'accepted', run: 't1031' },
    { at: '9:47', source: 'CLI', id: 'x:1869725501', status: 'accepted', run: 't0947' },
    { at: '8:14', source: 'CLI', id: 'x:1869690117', status: 'capped' },
    { at: '8:13', source: 'CLI', id: 'x:1869689555', status: 'capped' },
    { at: '8:12', source: 'CLI', id: 'x:1869688140', status: 'accepted', run: 't0812' },
  ],
  instructions:
    'Each event’s payload is a post that mentions Ouijit: where, who, and a link. Read it and the thread around it. If it’s a question or a complaint I could answer, add it to today’s report with a link and one line on what to say. Skip praise and bots.',
  notes: 'Already in today’s report: the r/LocalLLaMA thread. @mitsuhiko’s post was a quote of the docs; nothing to add.',
  runs: [
    { id: 't1031', at: '10:31', woke: 'CLI', wokeId: 'reddit:1hq3x2', outcome: 'reported', summary: 'Added to today’s report: asks how resume works' },
    { id: 't0947', at: '9:47', woke: 'CLI', wokeId: 'x:1869725501', outcome: 'nothing', summary: 'Nothing to report' },
    { id: 't0812', at: '8:12', woke: 'CLI', wokeId: 'x:1869688140', more: 2, outcome: 'reported', summary: 'Added 1 to today’s report, skipped 2 bots' },
    { id: 't1923', at: 'Dec 18', woke: 'CLI', wokeId: 'reddit:1hp8k0', outcome: 'nothing', summary: 'Nothing to report' },
  ],
};

const PAYMENTS: Automation = {
  id: 'a-payments',
  slug: 'failed-payments',
  title: 'Failed payments',
  project: null,
  machine: 'night-shift',
  startIn: '~/Ouijit/automations/failed-payments',
  agent: 'Claude',
  sandbox: 'Host',
  triggers: [
    { kind: 'endpoint', url: 'https://night-shift.tail3e1c.ts.net/automations/failed-payments' },
  ],
  state: 'active',
  last: '10:12',
  needsYou: true,
  sentence: 'Last run 10:12, an email to send.',
  deliveries: [
    { at: '10:12', source: 'URL', id: 'evt_1QhT8aKx', status: 'accepted', run: 'p1012' },
    { at: '10:12', source: 'URL', id: 'evt_1QhT8aKx', status: 'deduped' },
    { at: '9:30', source: 'URL', id: 'evt_1QhR2bLm', status: 'accepted', run: 'p0930' },
    { at: 'Dec 16', source: 'URL', id: 'evt_1QgZ0cNq', status: 'accepted', run: 'p1608' },
    { at: 'Dec 16', source: 'URL', id: 'evt_1QgZ0cNq', status: 'skipped' },
  ],
  instructions:
    'Each event’s payload is a Stripe event. If a payment failed, look the customer up and draft a short, kind email asking them to update their card, in Mail’s drafts. Ignore every other event.',
  notes: 'Ortiz Studio: second failure this month; mention the 7-day grace. Hanna Berg updated her card Dec 16.',
  runs: [
    {
      id: 'p1012',
      at: '10:12',
      woke: 'URL',
      wokeId: 'evt_1QhT8aKx',
      outcome: 'needs',
      summary: 'Drafted an email to Ortiz Studio',
      unread: true,
    },
    { id: 'p0930', at: '9:30', woke: 'URL', wokeId: 'evt_1QhR2bLm', outcome: 'nothing', summary: 'Nothing to report' },
    { id: 'p1608', at: 'Dec 16', woke: 'URL', wokeId: 'evt_1QgZ0cNq', outcome: 'needs', summary: 'Drafted an email to Hanna Berg' },
    { id: 'p1411', at: 'Dec 14', woke: 'URL', wokeId: 'evt_1QfY7dPw', outcome: 'nothing', summary: 'Nothing to report' },
  ],
};

const HANDOFF: Automation = {
  id: 'a-handoff',
  slug: 'review-handoff',
  title: 'Review handoff',
  project: 'ouijit',
  machine: 'This Mac',
  startIn: '~/Ouijit/projects/ouijit',
  agent: 'Codex',
  sandbox: 'Host',
  triggers: [{ kind: 'event', label: 'A task in ouijit moves to In review' }],
  state: 'active',
  last: '9:52',
  sentence: 'Last run 9:52, a note on T-677.',
  deliveries: [
    { at: '9:52', source: 'Ouijit event', id: 'ouijit/T-677:in_review', status: 'accepted', run: 'h0952' },
    { at: '9:11', source: 'Ouijit event', id: 'ouijit/T-680:in_review', status: 'accepted', run: 'h0911' },
  ],
  instructions:
    'A task moved to In review. Read its diff against its description and leave me a short note: what changed, what to look at first, and anything the description asked for that the diff doesn’t do.',
  notes: 'T-677 has no test for the 200-task case; said so. T-680 was a one-line fix; no note needed.',
  runs: [
    { id: 'h0952', at: '9:52', woke: 'T-677 moved to In review', outcome: 'reported', summary: 'Look at resume.ts first; no test for 200 tasks' },
    { id: 'h0911', at: '9:11', woke: 'T-680 moved to In review', outcome: 'nothing', summary: 'Nothing to report' },
    { id: 'h1730', at: 'Dec 18', woke: 'T-675 moved to In review', outcome: 'reported', summary: 'Close button lacks a confirm on dirty PRs' },
  ],
};

const ASKS: Automation = {
  id: 'a-asks',
  slug: 'safe-asks',
  title: 'Safe asks',
  project: 'meza',
  machine: 'This Mac',
  startIn: '~/Ouijit/projects/meza',
  agent: 'pi',
  sandbox: 'Sandbox',
  triggers: [{ kind: 'event', label: 'An agent in meza asks to run a command' }],
  state: 'active',
  last: '10:44',
  sentence: 'Last run 10:44, approved npm test.',
  deliveries: [
    { at: '10:44', source: 'Ouijit event', id: 'meza/T-38:ask:7', status: 'accepted', run: 'q1044' },
    { at: '10:29', source: 'Ouijit event', id: 'meza/T-41:ask:3', status: 'accepted', run: 'q1029' },
    { at: '10:03', source: 'Ouijit event', id: 'meza/T-38:ask:6', status: 'accepted', run: 'q1003' },
  ],
  instructions:
    'An agent in meza is waiting on a command. If it only reads, or runs the tests or the linter, approve it. Leave anything that writes outside its worktree, pushes or deletes for me.',
  notes: 'Approved: npm test, npm run lint, git log. Left for you: git push, rm -rf dist (outside the worktree).',
  runs: [
    { id: 'q1044', at: '10:44', woke: 'T-38 asked to run npm test', outcome: 'reported', summary: 'Approved npm test' },
    { id: 'q1029', at: '10:29', woke: 'T-41 asked to run git push', outcome: 'needs', summary: 'Left git push for you' },
    { id: 'q1003', at: '10:03', woke: 'T-38 asked to run npm run lint', outcome: 'reported', summary: 'Approved npm run lint' },
  ],
};

const HOOKS: Automation = {
  id: 'a-hooks',
  slug: 'hook-failures',
  title: 'Hook failures',
  project: null,
  machine: 'This Mac',
  startIn: '~/Ouijit/automations/hook-failures',
  agent: 'opencode',
  sandbox: 'Host',
  triggers: [{ kind: 'event', label: 'A hook fails in any project' }],
  state: 'active',
  last: '9:58',
  sentence: 'Last run 9:58, a fix for T-681’s start hook.',
  deliveries: [
    { at: '9:58', source: 'Ouijit event', id: 'ouijit/T-681:start:2', status: 'accepted', run: 'k0958' },
    { at: 'Dec 18', source: 'Ouijit event', id: 'meza/T-39:review:1', status: 'accepted', run: 'k1902' },
  ],
  instructions:
    'A hook failed. Read its output. If the cause is small and clear, such as a stale lockfile or a missing tool, say how to fix it in one line. Otherwise say what failed and where.',
  notes: 'ouijit’s start hook fails on a stale lockfile after main moves; npm ci fixes it.',
  runs: [
    { id: 'k0958', at: '9:58', woke: 'Start hook failed on T-681', outcome: 'reported', summary: 'Lockfile out of date; run npm ci' },
    { id: 'k1902', at: 'Dec 18', woke: 'Review hook failed on T-39', outcome: 'reported', summary: 'Playwright browsers missing on night-shift' },
  ],
};

const REVIEWS: Automation = {
  id: 'a-reviews',
  slug: 'follow-up-on-reviews',
  title: 'Follow up on reviews',
  project: 'meza',
  machine: 'This Mac',
  startIn: '~/Ouijit/projects/meza',
  agent: 'Claude',
  sandbox: 'Sandbox',
  triggers: [{ kind: 'event', label: 'One of your pull requests in meza gets a review' }],
  state: 'active',
  last: '10:38',
  sentence: 'Last run 10:38, 3 comments sent to T-44.',
  deliveries: [
    { at: '10:38', source: 'Ouijit event', id: 'meza#418:review:2291', status: 'accepted', run: 'v1038' },
    { at: 'Dec 18', source: 'Ouijit event', id: 'meza#411:review:2204', status: 'accepted', run: 'v1811' },
  ],
  instructions:
    'One of my pull requests got a review. Find its task and send that task’s chat the review’s comments to address. If the review approves with nothing to change, say so and stop.',
  notes: 'alexk’s reviews on #418 sent to T-44. #411 approved Dec 18, nothing to do.',
  runs: [
    { id: 'v1038', at: '10:38', woke: 'alexk reviewed #418', outcome: 'reported', summary: 'Sent 3 comments to T-44' },
    { id: 'v1811', at: 'Dec 18', woke: 'mira approved #411', outcome: 'nothing', summary: 'Nothing to report' },
  ],
};

/** In the Chat flow's first step the PR automation is still a draft, so it isn't listed yet. */
const DISK_CMD = `df -h / | awk 'NR==2 { print $5 " used, " $4 " free" }'; [ $(df --output=pcent / | tail -1 | tr -dc 0-9) -lt 90 ]`;
const disk = (id: string, at: string, used: number, free: string): Run => ({
  id,
  at,
  woke: 'Schedule',
  outcome: used < 90 ? 'done' : 'failed',
  kind: 'command',
  summary: `${used}% used, ${free} free`,
  output: [`${used}% used, ${free} free`],
  exit: used < 90 ? 0 : 1,
});

/** Command only: no agent, no instructions. */
const DISK: Automation = {
  id: 'a-disk',
  slug: 'disk-space',
  title: 'Disk space',
  project: null,
  machine: 'night-shift',
  startIn: '~',
  agent: 'None',
  sandbox: 'Host',
  triggers: [{ kind: 'schedule', every: 'hour', next: 'Next at 11:00' }],
  state: 'degraded',
  next: '5m',
  last: '10:00',
  sentence: 'The last run failed: exited 1. Next run in 5m.',
  command: DISK_CMD,
  instructions: '',
  notes: '',
  runs: [
    disk('d1000', '10:00', 91, '9.1G'),
    disk('d0900', '9:00', 88, '12G'),
    disk('d0800', '8:00', 87, '13G'),
    disk('d0700', '7:00', 87, '13G'),
  ],
};

const CHECK_CMD = `gh run list --branch main --status failure --limit 1 --json databaseId,headSha,displayTitle --jq '.[]'`;
const quiet = (id: string, at: string): Run => ({
  id,
  at,
  woke: 'Schedule',
  outcome: 'done',
  kind: 'check',
  summary: 'Nothing to do',
  output: [],
  exit: 0,
});

/** Both: the command checks, and the agent wakes only when it prints something. */
const CI_CHECK: Automation = {
  id: 'a-cicheck',
  slug: 'fix-red-main',
  title: 'Fix red main',
  project: 'ouijit',
  machine: 'This Mac',
  startIn: '~/Ouijit/projects/ouijit',
  agent: 'Codex',
  sandbox: 'Sandbox',
  triggers: [{ kind: 'schedule', every: '5 minutes', next: 'Next at 10:55' }],
  state: 'active',
  next: '2m',
  last: '10:50',
  sentence: 'Next run in 2m. Last run 10:50.',
  command: CHECK_CMD,
  instructions:
    'The command printed main’s latest failed CI run. Find the commit that broke it, and make a to-do card naming the failing test and the likely cause. If there’s a card for it already, leave it.',
  notes: 'Card T-702 made for resume.test.ts at 10:15.',
  runs: [
    quiet('c1050', '10:50'),
    quiet('c1045', '10:45'),
    quiet('c1040', '10:40'),
    {
      id: 'c1015',
      at: '10:15',
      woke: 'Schedule',
      outcome: 'done',
      summary: 'Made T-702: resume.test.ts fails since 9e07b1',
      output: ['{"databaseId":4471,"displayTitle":"Resume tasks in parallel","headSha":"9e07b1c"}'],
      exit: 0,
    },
    quiet('c1010', '10:10'),
  ],
};

export const AUTOMATIONS: Automation[] = [
  DISK,
  CI_CHECK,
  ...(PART === 'chat' && STEP === 'draft' ? [] : [PR]),
  CI,
  BRIEF,
  INBOX,
  THREADS,
  PAYMENTS,
  HANDOFF,
  ASKS,
  HOOKS,
  REVIEWS,
];

export const DRAFT = PR;

/** Standalone automations, as main chats: no project, listed on their own. */
export const isStandalone = (a: Automation) => a.project === null;

/**
 * The row's time, where it means something: the next run for a schedule ("in 4m"), else the last run
 * ("9:14", as a list shows last activity). None while
 * running (the thinking glyph says it) or stopped (paused, or failed and paused by Ouijit).
 */
export function timeLine(a: Automation): string | null {
  if (a.state === 'running' || a.state === 'paused' || a.state === 'failed') return null;
  if (a.next) return `in ${a.next}`;
  return a.last ?? null;
}

/** The same, spelled out, for the row's tooltip. */
export function timeWords(a: Automation): string | null {
  if (a.state === 'running' || a.state === 'paused' || a.state === 'failed') return null;
  if (a.next) return `Next run in ${a.next}`;
  return a.last ? `Last run ${a.last}` : null;
}

export const isFailing = (a: Automation) => a.state === 'degraded' || a.state === 'failed';
/** Inbox lists an automation that fails, or whose last run needs you. */
export const inInbox = (a: Automation) => isFailing(a) || !!a.needsYou;
