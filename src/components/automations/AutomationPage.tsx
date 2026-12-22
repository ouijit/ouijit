import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { FadeLine } from '../ui/FadeLine';
import { FoldBody } from '../ui/FoldBody';
import { ShowMore } from '../issues/rows';
import { StatusGlyph } from '../terminal/StatusDot';
import { PANEL, Part } from '../settings/ProjectSettingsSections';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useAutomationStore } from '../../stores/automationStore';
import { useMachineStore } from '../../stores/machineStore';
import { machineNameOf, tildePath } from '../machines/machineState';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { SANDBOX_LABELS } from '../../types';
import type { Trigger } from '../../automations/definition';
import type { AutomationView, DeliveryStatus, DeliveryView, RunOutcome, RunView } from '../../automations/types';
import { AutomationTriggers } from './AutomationTriggers';
import { openAutomationSheet } from './AutomationSheet';
import { sentence, stamp, took } from './automationWords';
import { openRun } from './automationActions';

const TONE: Record<RunOutcome, string> = {
  done: 'text-text-secondary',
  failed: 'text-text-secondary',
  running: 'text-text-secondary',
  interrupted: 'text-text-tertiary',
};

const DELIVERED: Record<DeliveryStatus, string> = {
  accepted: 'Accepted',
  duplicate: 'Duplicate',
  capped: 'Over the hourly cap',
  refused: 'Refused, too many waiting',
  paused: 'Paused',
  skipped: 'Skipped',
};

const SOURCE_WORDS: Record<DeliveryView['source'], string> = {
  schedule: 'Schedule',
  event: 'Ouijit event',
  cli: 'CLI',
  url: 'URL',
  manual: 'Run now',
};

function toast(error: unknown): void {
  useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
}

/** About seven lines of instructions, notes or command before the rest folds away. */
const FOLDED_PX = 160;
const FOLD_MORE = 'px-4 pb-3';

const RUNS_FIRST = 10;
const DELIVERIES_FIRST = 5;
const PAGE = 25;

interface Paged<T> {
  items: T[];
  more: boolean;
}

/** A page of `limit`, asking one past it to learn whether there are more. */
function page<T>(rows: T[], limit: number): Paged<T> {
  return { items: rows.slice(0, limit), more: rows.length > limit };
}

/** A list read a page at a time, newest first, kept to what has been shown as it changes. */
function usePaged<T>(first: number, read: (limit: number, after?: T) => Promise<T[]>, changed: unknown) {
  const [paged, setPaged] = useState<Paged<T> | null>(null);
  const [loading, setLoading] = useState(false);
  const count = useRef(first);
  useEffect(() => {
    count.current = first;
    setPaged(null);
  }, [first, read]);
  useEffect(() => {
    let live = true;
    void read(count.current + 1)
      .then((rows) => live && setPaged(page(rows, count.current)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [read, changed]);
  const more = async () => {
    const last = paged?.items.at(-1);
    if (!last) return;
    setLoading(true);
    try {
      const next = page(await read(PAGE + 1, last), PAGE);
      count.current += next.items.length;
      setPaged((p) => p && { items: [...p.items, ...next.items], more: next.more });
    } catch (error) {
      toast(error);
    } finally {
      setLoading(false);
    }
  };
  return { paged, more: { loading, onShow: () => void more() } };
}

function useAutomation(folder: string) {
  const changed = useAutomationStore((s) => s.automations);
  const [view, setView] = useState<AutomationView | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    window.api.automations.get(folder).then(
      (v) => {
        setView(v);
        setGone(false);
      },
      () => setGone(true),
    );
  }, [folder, changed]);
  const readRuns = useCallback(
    (limit: number, after?: RunView) => window.api.automations.runs(folder, limit, after?.id),
    [folder],
  );
  const readDeliveries = useCallback(
    (limit: number, after?: DeliveryView) => window.api.automations.deliveries(folder, limit, after?.id),
    [folder],
  );
  const runs = usePaged(RUNS_FIRST, readRuns, changed);
  const deliveries = usePaged(DELIVERIES_FIRST, readDeliveries, changed);
  return { view: view?.folder === folder ? view : null, gone, runs, deliveries };
}

function Woke({ run }: { run: RunView }) {
  return (
    <span className="w-[13rem] shrink-0 min-w-0 flex items-baseline gap-1.5 text-text-tertiary">
      {run.wokeKey ? (
        <>
          <span className="shrink-0">{run.woke}</span>
          <FadeLine className="flex-1 font-mono text-[11px]">{run.wokeKey}</FadeLine>
        </>
      ) : (
        <FadeLine className="flex-1">{run.woke}</FadeLine>
      )}
      {run.more > 0 && <span className="shrink-0 text-xs">+{run.more}</span>}
    </span>
  );
}

function runSummary(run: RunView): string {
  if (run.waiting) return 'Waiting on your answer';
  if (run.outcome === 'running') return 'Running';
  return run.summary ?? '';
}

/** A run no agent took part in: a command alone, its line its output's; or a check that found nothing. */
function agentless(run: RunView, a: AutomationView): 'alone' | 'nothing' | null {
  if (run.sessionId !== null || run.exitCode === null || run.outcome === 'running') return null;
  if (!a.instructions) return 'alone';
  return run.outcome === 'done' ? 'nothing' : null;
}

function RunRow({ run, a }: { run: RunView; a: AutomationView }) {
  const folder = a.folder;
  const unread = run.waiting;
  const kind = agentless(run, a);
  return (
    <button
      type="button"
      data-run={run.id}
      onClick={() => openRun(folder, run)}
      className="group/run w-full h-9 flex items-center gap-3 px-4 text-left text-[13px] hover:bg-ink/[0.04] transition-colors duration-100"
    >
      <span className="w-[4.5rem] shrink-0 tabular-nums text-text-secondary">{stamp(run.startedAt)}</span>
      <Woke run={run} />
      <span className="flex-1 min-w-0 flex items-center gap-1.5">
        {run.outcome === 'failed' && <Icon name="warning-circle" className="w-3.5 h-3.5 shrink-0 text-text-tertiary" />}
        <FadeLine
          className={`flex-1 ${run.waiting ? 'text-text-primary' : kind === 'nothing' ? 'text-text-tertiary' : TONE[run.outcome]} ${kind === 'alone' ? 'font-mono text-[12px]' : ''}`}
          style={unread ? { fontWeight: 600 } : undefined}
        >
          {runSummary(run)}
        </FadeLine>
      </span>
      {run.outcome === 'running' ? (
        <span className="w-3.5 flex items-center justify-center shrink-0">
          <StatusGlyph status="thinking" unread={run.waiting} />
        </span>
      ) : (
        <span className="w-14 shrink-0 text-right tabular-nums text-xs text-text-tertiary">{took(run)}</span>
      )}
      <Icon name="caret-right" className="w-3 h-3 shrink-0 text-text-tertiary opacity-0 group-hover/run:opacity-100" />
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

function Actions({ a }: { a: AutomationView }) {
  const stopped = a.state === 'paused' || a.state === 'failed';
  return (
    <div className="flex items-center gap-2 shrink-0">
      <button
        type="button"
        className="btn-secondary btn-compact"
        disabled={a.state === 'running'}
        onClick={() => void window.api.automations.run(a.folder).catch(toast)}
      >
        Run now
      </button>
      <button
        type="button"
        className="btn-secondary btn-compact"
        onClick={() =>
          void (stopped ? window.api.automations.resume(a.folder) : window.api.automations.pause(a.folder)).catch(toast)
        }
      >
        {stopped ? 'Resume' : 'Pause'}
      </button>
      <button type="button" className="btn-secondary btn-compact" onClick={() => openAutomationSheet({ edit: a })}>
        Edit
      </button>
    </div>
  );
}

function Deliveries({
  a,
  deliveries,
  more,
}: {
  a: AutomationView;
  deliveries: Paged<DeliveryView>;
  more: { loading: boolean; onShow: () => void };
}) {
  return (
    <Part title="Deliveries" description={`Duplicates, and events past ${a.cap} an hour, start nothing.`}>
      <div className={PANEL}>
        {deliveries.items.length === 0 && (
          <p className="px-4 py-3 text-sm text-text-tertiary">Nothing has called it yet.</p>
        )}
        {deliveries.items.map((d) => (
          <button
            key={d.id}
            type="button"
            disabled={!d.runId}
            onClick={() =>
              d.runId && useAppStore.getState().select({ kind: 'automation', folder: a.folder, run: d.runId })
            }
            className="group/run w-full h-9 flex items-center gap-3 px-4 text-left text-[13px] hover:bg-ink/[0.04] transition-colors duration-100"
          >
            <span className="w-[4.5rem] shrink-0 tabular-nums text-text-secondary">{stamp(d.at)}</span>
            <span className="w-[6.5rem] shrink-0 text-text-tertiary">{SOURCE_WORDS[d.source]}</span>
            <FadeLine className="flex-1 font-mono text-[11px] text-text-secondary">{d.key}</FadeLine>
            <span className={`shrink-0 ${d.status === 'accepted' ? 'text-text-secondary' : 'text-text-tertiary'}`}>
              {DELIVERED[d.status]}
            </span>
            <Icon
              name="caret-right"
              className={`w-3 h-3 shrink-0 text-text-tertiary opacity-0 ${d.runId ? 'group-hover/run:opacity-100' : ''}`}
            />
          </button>
        ))}
        {deliveries.more && <ShowMore {...more} />}
      </div>
    </Part>
  );
}

function Notes({ a }: { a: AutomationView }) {
  const [editing, setEditing] = useState<string | null>(null);
  if (editing !== null) {
    return (
      <div className={PANEL}>
        <div className="p-3 flex flex-col gap-2">
          <textarea
            className="field min-h-32 text-sm leading-relaxed"
            value={editing}
            autoFocus
            onChange={(e) => setEditing(e.target.value)}
          />
          <div className="flex items-center justify-end gap-2">
            <button type="button" className="btn-secondary btn-compact" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary btn-compact"
              onClick={() =>
                void window.api.automations
                  .setNotes(a.folder, editing)
                  .then(() => setEditing(null))
                  .catch(toast)
              }
            >
              Save
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={PANEL}>
      <FoldBody first={FOLDED_PX} moreClassName={FOLD_MORE}>
        <button
          type="button"
          className="w-full px-4 py-3 text-left text-sm leading-relaxed whitespace-pre-wrap hover:bg-ink/[0.02]"
          onClick={() => setEditing(a.notes)}
        >
          {a.notes.trim() ? (
            <span className="text-text-secondary">{a.notes}</span>
          ) : (
            <span className="text-text-tertiary">Nothing yet. A run writes here what the next one needs.</span>
          )}
        </button>
      </FoldBody>
    </div>
  );
}

export function AutomationPage({ folder }: { folder: string }) {
  const { view: a, gone, runs, deliveries } = useAutomation(folder);
  const machines = useMachineStore((s) => s.machines);
  const projects = useAppStore((s) => s.projects);
  useEffect(() => {
    void window.api.automations.seen(folder).catch(() => {});
  }, [folder]);
  if (gone) return <div className="h-full flex items-center justify-center text-sm text-text-tertiary">It’s gone.</div>;
  if (!a || !runs.paged || !deliveries.paged) return null;
  const projectName = a.project ? (projects.find((p) => p.path === a.project)?.name ?? a.project) : null;
  const saveTriggers = async (triggers: Trigger[]) => {
    try {
      return (await window.api.automations.edit(a.folder, { triggers })).secret;
    } catch (error) {
      toast(error);
      throw error;
    }
  };
  return (
    <div className="h-full overflow-y-auto settings-scrollable" data-automation-page>
      <div className="px-6 pt-4 pb-16 w-full max-w-[46rem] space-y-8">
        <div className="flex items-start gap-4">
          <p className="flex-1 min-w-0 pt-1 text-[13px] leading-snug text-text-secondary">{sentence(a)}</p>
          <Actions a={a} />
        </div>
        <Part title="Runs">
          <div className={PANEL}>
            {runs.paged.items.length === 0 && <p className="px-4 py-3 text-sm text-text-tertiary">No runs yet.</p>}
            {runs.paged.items.map((r) => (
              <RunRow key={r.id} run={r} a={a} />
            ))}
            {runs.paged.more && <ShowMore {...runs.more} />}
          </div>
        </Part>
        {a.triggers.some((t) => t.kind !== 'schedule') && (
          <Deliveries a={a} deliveries={deliveries.paged} more={deliveries.more} />
        )}
        {a.command && (
          <Part
            title="Command"
            description={a.instructions ? 'Runs first. The agent wakes only when it prints something.' : undefined}
          >
            <div className={PANEL}>
              <FoldBody first={FOLDED_PX} moreClassName={FOLD_MORE}>
                <p className="px-4 py-3 font-mono text-[12px] leading-relaxed text-text-primary whitespace-pre-wrap break-all">
                  {a.command}
                </p>
              </FoldBody>
            </div>
          </Part>
        )}
        {a.instructions && (
          <Part title="Instructions">
            <div className={PANEL}>
              <FoldBody first={FOLDED_PX} moreClassName={FOLD_MORE}>
                <p className="px-4 py-3 text-sm leading-relaxed text-text-primary whitespace-pre-wrap">
                  {a.instructions}
                </p>
              </FoldBody>
            </div>
          </Part>
        )}
        <Part title="Triggers">
          <AutomationTriggers
            triggers={a.triggers}
            id={a.id}
            folder={a.folder}
            onMachine={a.folder}
            panel={PANEL}
            onChange={saveTriggers}
          />
        </Part>
        <Part title="Where it runs">
          <div className={PANEL}>
            {projectName && <Field label="Project">{projectName}</Field>}
            <Field label="Machine">{machineNameOf(a.folder, machines)}</Field>
            {!a.project && <Field label="Starts in">{tildePath(a.startIn, machines)}</Field>}
            <Field label="Runs in">
              {SANDBOX_LABELS[a.runsIn]}
              {a.sandbox === 'default' && <span className="text-text-tertiary"> (the default)</span>}
            </Field>
            {a.instructions && <Field label="Agent">{CHAT_AGENT_LABELS[a.agent]}</Field>}
          </div>
        </Part>
        {a.instructions && (
          <Part title="Notes" description="Kept between runs.">
            <Notes a={a} />
          </Part>
        )}
      </div>
    </div>
  );
}
