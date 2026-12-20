import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../../src/components/terminal/Icon';
import { FadeLine } from '../../../src/components/ui/FadeLine';
import { ThinkingTrail } from './thinking';
import { AT_DELIVERIES, RUN, TRIG, go } from './mockState';
import { AddTrigger, BLANK, TriggerForm, TriggerLine } from './triggers';
import { AUTOMATIONS, type Automation, type Delivery, type Run, type Trigger } from './automations';

// As the app's settings pages (ProjectSettingsSections PANEL and Part).
export const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

function Part({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className={`text-sm font-semibold text-text-primary ${description ? 'mb-1' : 'mb-3'}`}>{title}</h2>
      {description && <p className="text-xs text-text-tertiary mb-3">{description}</p>}
      {children}
    </section>
  );
}

const TONE: Record<Run['outcome'], string> = {
  nothing: 'text-text-tertiary',
  reported: 'text-text-primary',
  done: 'text-text-secondary',
  needs: 'text-text-primary',
  failed: 'text-text-secondary',
  running: 'text-text-secondary',
};

function Woke({ run }: { run: Run }) {
  return (
    <span className="w-[13rem] shrink-0 min-w-0 flex items-baseline gap-1.5 text-text-tertiary">
      {run.wokeId ? (
        <>
          <span className="shrink-0">{run.woke}</span>
          <FadeLine className="flex-1 font-mono text-[11px]">{run.wokeId}</FadeLine>
        </>
      ) : (
        <FadeLine className="flex-1">{run.woke}</FadeLine>
      )}
      {run.more && <span className="shrink-0 text-xs">+{run.more}</span>}
    </span>
  );
}

/** Mock durations, steady per run: failures are quick, quiet runs short, reported ones longer. */
function took(run: Run): string {
  const n = [...run.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7);
  if (run.kind) return `${(0.3 + (n % 12) / 10).toFixed(1)}s`;
  if (run.outcome === 'failed') return `${4 + (n % 6)}s`;
  if (run.outcome === 'nothing' || run.outcome === 'done') return `${20 + (n % 40)}s`;
  return `${1 + (n % 4)}m ${String(n % 60).padStart(2, '0')}s`;
}

function RunRow({ run }: { run: Run }) {
  return (
    <button
      type="button"
      data-run={run.id}
      onClick={() => run.outcome !== 'running' && go({ run: run.id })}
      className="group/run w-full h-9 flex items-center gap-3 px-4 text-left text-[13px] hover:bg-ink/[0.04] transition-colors duration-100"
    >
      <span className="w-12 shrink-0 tabular-nums text-text-secondary">{run.at}</span>
      <Woke run={run} />
      <span className="flex-1 min-w-0 flex items-center gap-1.5">
        {run.outcome === 'failed' && <Icon name="warning-circle" className="w-3.5 h-3.5 shrink-0 text-text-tertiary" />}
        <FadeLine
          className={`flex-1 ${run.kind === 'check' ? 'text-text-tertiary' : TONE[run.outcome]} ${run.kind === 'command' ? 'font-mono text-[12px]' : ''}`}
          style={run.unread ? { fontWeight: 600 } : undefined}
        >
          {run.summary}
        </FadeLine>
      </span>
      {run.outcome === 'running' ? (
        <ThinkingTrail active />
      ) : (
        <span className="w-14 shrink-0 text-right tabular-nums text-xs text-text-tertiary">{took(run)}</span>
      )}
      {run.outcome !== 'running' && (
        <Icon name="caret-right" className="w-3 h-3 shrink-0 text-text-tertiary opacity-0 group-hover/run:opacity-100" />
      )}
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-4 px-4 py-2.5">
      <div className="w-24 shrink-0 text-sm text-text-primary">{label}</div>
      <div className="flex-1 min-w-0 text-sm text-text-secondary text-right">{children}</div>
    </div>
  );
}

function Actions({ a }: { a: Automation }) {
  const stopped = a.state === 'paused' || a.state === 'failed';
  return (
    <div className="flex items-center gap-2 shrink-0">
      <button type="button" className="btn-secondary btn-compact" disabled={a.state === 'running'}>
        Run now
      </button>
      <button type="button" className="btn-secondary btn-compact">
        {stopped ? 'Resume' : 'Pause'}
      </button>
      <button type="button" className="btn-secondary btn-compact">
        Edit
      </button>
    </div>
  );
}

function Triggers({ a }: { a: Automation }) {
  const [editing, setEditing] = useState<number | null>(TRIG === 'edit' ? 0 : null);
  const [adding, setAdding] = useState<Trigger['kind'] | null>(
    TRIG === 'schedule' || TRIG === 'event' || TRIG === 'endpoint' ? TRIG : null,
  );
  return (
    <Part title="Triggers">
      <div className={PANEL}>
        {a.triggers.map((t, i) =>
          editing === i ? (
            <TriggerForm key={i} a={a} initial={t} onDone={() => setEditing(null)} scrollTo={TRIG === 'edit'} />
          ) : (
            <TriggerLine key={i} a={a} t={t} onClick={() => setEditing(i)} />
          ),
        )}
        {adding ? (
          <TriggerForm a={a} initial={BLANK[adding]} fresh open={TRIG === 'endpoint'} onDone={() => setAdding(null)} scrollTo={!!TRIG} />
        ) : (
          <AddTrigger a={a} defaultOpen={TRIG === 'add'} onPick={setAdding} />
        )}
      </div>
    </Part>
  );
}

const DELIVERED: Record<Delivery['status'], string> = {
  accepted: 'Accepted',
  deduped: 'Duplicate',
  capped: 'Over the hourly cap',
  skipped: 'Skipped, machine offline',
};

/** Every event that reached it, including those that started nothing. */
function Deliveries({ a }: { a: Automation }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (AT_DELIVERIES) ref.current?.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <section ref={ref}>
      <h2 className="text-sm font-semibold text-text-primary mb-1">Deliveries</h2>
      <p className="text-xs text-text-tertiary mb-3">Duplicates, and events past {a.cap ?? 30} an hour, start nothing.</p>
      <div className={PANEL}>
        {a.deliveries!.map((d, i) => (
          <button
            key={i}
            type="button"
            onClick={() => d.run && go({ run: d.run })}
            className="group/run w-full h-9 flex items-center gap-3 px-4 text-left text-[13px] hover:bg-ink/[0.04] transition-colors duration-100"
          >
            <span className="w-12 shrink-0 tabular-nums text-text-secondary">{d.at}</span>
            <span className="w-[6.5rem] shrink-0 text-text-tertiary">{d.source}</span>
            <FadeLine className="flex-1 font-mono text-[11px] text-text-secondary">{d.id}</FadeLine>
            <span className={`shrink-0 ${d.status === 'accepted' ? 'text-text-secondary' : 'text-text-tertiary'}`}>
              {DELIVERED[d.status]}
            </span>
            <Icon
              name="caret-right"
              className={`w-3 h-3 shrink-0 text-text-tertiary opacity-0 ${d.run ? 'group-hover/run:opacity-100' : ''}`}
            />
          </button>
        ))}
      </div>
    </section>
  );
}

/** What opens from an automation's row: where it stands, its runs, then what it does, when and where. */
export function AutomationPage({ a }: { a: Automation }) {
  return (
    <div className="h-full overflow-y-auto settings-scrollable">
      <div className="px-6 pt-4 pb-16 w-full max-w-[46rem] space-y-8">
        <div className="flex items-start gap-4">
          <p className="flex-1 min-w-0 pt-1 text-[13px] leading-snug text-text-secondary">{a.sentence}</p>
          <Actions a={a} />
        </div>
        <Part title="Runs">
          <div className={PANEL}>
            {a.runs.map((r) => (
              <RunRow key={r.id} run={r} />
            ))}
          </div>
        </Part>
        {a.deliveries && <Deliveries a={a} />}
        {a.command && (
          <Part title="Command" description={a.instructions ? 'Runs first. The agent wakes only when it prints something.' : undefined}>
            <div className={PANEL}>
              <p className="px-4 py-3 font-mono text-[12px] leading-relaxed text-text-primary break-all">{a.command}</p>
            </div>
          </Part>
        )}
        {a.instructions && (
          <Part title="Instructions">
            <div className={PANEL}>
              <p className="px-4 py-3 text-sm leading-relaxed text-text-primary">{a.instructions}</p>
            </div>
          </Part>
        )}
        <Triggers a={a} />
        <Part title="Where it runs">
          <div className={PANEL}>
            {a.project && <Field label="Project">{a.project}</Field>}
            <Field label="Machine">{a.machine}</Field>
            {!a.project && <Field label="Starts in">{a.startIn}</Field>}
            <Field label="Runs in">{a.sandbox}</Field>
            {a.instructions && <Field label="Agent">{a.agent}</Field>}
          </div>
        </Part>
        {a.instructions && (
          <Part title="Notes" description="Kept between runs.">
            <div className={PANEL}>
              <p className="px-4 py-3 text-sm leading-relaxed text-text-secondary">{a.notes}</p>
            </div>
          </Part>
        )}
      </div>
    </div>
  );
}

// ── A run's transcript ─────────────────────────────────────────────────

interface Said {
  wake: string;
  /** What the caller sent, shown as the run got it: as data, never as instructions. */
  payload?: string;
  work: string[];
  reply: string;
}

const READ_NOTES = 'Read its notes';
const LIST_PRS = 'Ran gh pr list --search "review-requested:pbjer"';

const TRANSCRIPTS: Record<string, Said> = {
  r1045: {
    wake: '#418 asked for your review, with the 10:45 schedule',
    work: [READ_NOTES, LIST_PRS, 'Read the diff of #418', 'Staged 2 draft comments on #418', 'Ran ouijit task list', 'Rewrote its notes'],
    reply:
      'Reviewed #418, “Keep composer drafts per chat”. Two draft comments, both on the migration: the new column has no default, and the backfill runs in the request path. They’re staged on the PR for you to send. No task has been quiet for a day.',
  },
  r1027: {
    wake: '#415 asked for your review',
    work: [READ_NOTES, 'Read the comments on #415', 'Rewrote its notes'],
    reply:
      'The author of #415 asks whether to split the migration into its own PR before you review. That’s your call, so I left it. Everything else is as it was.',
  },
  r1052: {
    wake: 'Schedule',
    work: [READ_NOTES, LIST_PRS],
    reply:
      'gh isn’t logged in on this Mac: `gh auth status` says the token for github.com has expired. I reviewed nothing and changed nothing. Run `gh auth login`, and the next run picks up from #418.',
  },
};
TRANSCRIPTS.i0914 = {
  wake: 'Called from the CLI, id ~/Inbox/invoice-dec.pdf',
  payload: '~/Inbox/invoice-dec.pdf',
  work: [READ_NOTES, 'Read invoice-dec.pdf', 'Moved it to ~/Documents/Taxes/2026/2026-12 Hetzner invoice.pdf', 'Rewrote its notes'],
  reply: 'A Hetzner invoice for December, €38.21. Filed in Taxes/2026 with the month and vendor in its name.',
};
TRANSCRIPTS.ci1015 = {
  wake: 'Schedule · every 5 minutes',
  work: [READ_NOTES, 'Ran gh run list --branch main --limit 3', 'Read the log of run 4471', 'Ran git log 9e07b1 -1 --stat', 'Rewrote its notes'],
  reply:
    'main is red since 9e07b1, “Resume tasks in parallel”. resume.test.ts fails: it expects tasks back in board order, and they now come back in the order they finish. Either the test or the sort after resume needs to change.',
};
TRANSCRIPTS.b19 = {
  wake: 'Schedule · every day at 8:00',
  work: [READ_NOTES, 'Ran ouijit task list in 7 projects', 'Ran gh pr list in meza and ouijit', 'Wrote reports/2026-12-19.md', 'Rewrote its notes'],
  reply:
    '#415 in meza has waited on you for two days. T-677 is in review with a note from Review handoff. T-31 is still quiet. Two chats in ouijit wait on approvals. night-shift is back. Nothing moved in prntc.',
};
TRANSCRIPTS.t1031 = {
  wake: 'Called from the CLI, id reddit:1hq3x2',
  payload: '{"site":"reddit","where":"r/LocalLLaMA","url":"https://reddit.com/r/LocalLLaMA/comments/1hq3x2"}',
  work: [READ_NOTES, 'Read the post and its 14 comments', 'Added it to reports/2026-12-19.md', 'Rewrote its notes'],
  reply:
    'Someone asks whether Ouijit’s sessions survive a reboot, and two replies guess wrong. Worth a reply: they do, and the terminal reopens on its last command. Added to today’s report.',
};
TRANSCRIPTS.p1012 = {
  wake: 'Called at its URL, id evt_1QhT8aKx',
  payload: '{"id":"evt_1QhT8aKx","type":"invoice.payment_failed","data":{"object":{"customer":"cus_R2v9TxP","amount_due":12000,"currency":"eur"}}}',
  work: [READ_NOTES, 'Looked up the customer: Ortiz Studio', 'Drafted an email in Mail', 'Rewrote its notes'],
  reply:
    'Ortiz Studio’s €120 renewal failed: card declined, their second failure this month. The email is in Mail’s drafts, asking them to update the card and mentioning the 7-day grace. Send it when it reads right.',
};
TRANSCRIPTS.h0952 = {
  wake: 'T-677 “Fast resume with many tasks” moved to In review',
  work: [READ_NOTES, 'Read T-677’s description', 'Ran git diff main...HEAD in its worktree', 'Rewrote its notes'],
  reply:
    'Start with resume.ts: it now resumes tasks in parallel, capped at 8. The description asks for 200 tasks to resume in under a second, and nothing tests that. The rest is renames.',
};
TRANSCRIPTS.q1044 = {
  wake: 'T-38 asked to run npm test',
  work: [READ_NOTES, 'Read the request: npm test, in T-38’s worktree', 'Approved it'],
  reply: 'npm test only runs the suite inside T-38’s worktree, so I approved it.',
};
TRANSCRIPTS.q1029 = {
  wake: 'T-41 asked to run git push',
  work: [READ_NOTES, 'Read the request: git push origin t-41'],
  reply: 'T-41 wants to push its branch. Pushing is yours to decide, so I left the request waiting for you.',
};
TRANSCRIPTS.k0958 = {
  wake: 'The start hook failed on T-681',
  work: [READ_NOTES, 'Read the hook’s output', 'Compared package-lock.json with main'],
  reply: 'npm ci stopped: package-lock.json is out of date with package.json since main moved. Run npm install in T-681’s worktree and start it again.',
};
TRANSCRIPTS.v1038 = {
  wake: 'alexk reviewed #418 · changes requested',
  work: [READ_NOTES, 'Read the review: 3 comments', 'Found #418’s task: T-44', 'Sent T-44’s chat the 3 comments'],
  reply: 'alexk asked for changes on #418: a default for the new column, the backfill out of the request path, and a test for an empty draft. Sent all three to T-44, which is working on them.',
};
TRANSCRIPTS.r1047 = TRANSCRIPTS.r1052;
TRANSCRIPTS.r1042 = TRANSCRIPTS.r1052;

const fallback = (run: Run): Said => ({
  wake: run.wokeId ? `${run.woke === 'URL' ? 'Called at its URL' : 'Called from the CLI'}, id ${run.wokeId}` : run.woke,
  work: [READ_NOTES, LIST_PRS, 'Ran ouijit task list'],
  reply: run.outcome === 'nothing' ? 'No reviews wait on you, and every task in progress moved today. Nothing to report.' : `${run.summary}.`,
});

export function runOf(a: Automation): Run | undefined {
  return a.runs.find((r) => r.id === RUN);
}

/** A run opens read-only, as a chat's transcript: what woke it, the work folded to lines, then its reply. */
TRANSCRIPTS.c1015 = {
  wake: 'Schedule · every 5 minutes',
  work: [READ_NOTES, 'Ran gh run view 4471 --log-failed', 'Ran git log 9e07b1 -1 --stat', 'Ran ouijit task create', 'Rewrote its notes'],
  reply:
    'Made T-702: resume.test.ts fails since 9e07b1, “Resume tasks in parallel”. It expects tasks back in board order, and they now come back in the order they finish.',
};

/** What the command printed, as a terminal would: the command, its output's tail, how it exited. */
function CommandOutput({ a, run }: { a: Automation; run: Run }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="rounded-[10px] bg-ink/[0.04] px-3 py-2 font-mono text-[12px] leading-relaxed">
        <div className="text-text-tertiary break-all">$ {a.command}</div>
        {run.output!.map((line, i) => (
          <div key={i} className="text-text-primary break-all">
            {line}
          </div>
        ))}
      </div>
      <div className="text-[12px] text-text-tertiary">
        {run.exit === 0 ? 'Exited 0' : `Exited ${run.exit}`} in {took(run)}
        {run.kind === 'check' && ', with no output: nothing for the agent to do'}
        {!run.kind && ', and its output went to the agent'}
      </div>
    </div>
  );
}

export function RunTranscript({ run }: { run: Run }) {
  const a = AUTOMATIONS.find((x) => x.runs.includes(run));
  if (a?.command && run.output) {
    const agentSaid = !run.kind ? (TRANSCRIPTS[run.id] ?? fallback(run)) : null;
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-[52rem] min-w-0 px-6 pt-10 pb-12 flex flex-col gap-3">
          <div className="text-[13px] text-text-tertiary">{agentSaid?.wake ?? run.woke}</div>
          <CommandOutput a={a} run={run} />
          {agentSaid && (
            <>
              <WorkLines lines={agentSaid.work} />
              <p className="text-sm leading-relaxed text-text-primary">{agentSaid.reply}</p>
            </>
          )}
        </div>
      </div>
    );
  }
  const said = TRANSCRIPTS[run.id] ?? fallback(run);
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[52rem] min-w-0 px-6 pt-10 pb-12 flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <div className="text-[13px] text-text-tertiary">{said.wake}</div>
          {said.payload && <div className="font-mono text-[11px] text-text-tertiary truncate">{said.payload}</div>}
        </div>
        <WorkLines lines={said.work} />
        <p className="text-sm leading-relaxed text-text-primary">{said.reply}</p>
      </div>
    </div>
  );
}

/** Folded work, as the chat transcript shows it: one tertiary line each behind a caret. */
export function WorkLines({ lines }: { lines: string[] }) {
  return (
    <div className="flex flex-col">
      {lines.map((line) => (
        <div key={line} className="min-h-[22px] flex items-center gap-2 text-[13px] text-text-tertiary">
          <Icon name="caret-right" className="w-3 h-3 shrink-0" />
          <FadeLine className="flex-1">{line}</FadeLine>
        </div>
      ))}
    </div>
  );
}

export const automationById = (id: string) => AUTOMATIONS.find((a) => a.id === id);
