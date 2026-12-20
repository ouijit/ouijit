import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { FadeLine } from '../ui/FadeLine';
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
import { clock, sentence, took } from './automationWords';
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

function useAutomation(folder: string) {
  const changed = useAutomationStore((s) => s.automations);
  const [data, setData] = useState<{ view: AutomationView; runs: RunView[]; deliveries: DeliveryView[] } | null>(null);
  const [gone, setGone] = useState(false);
  const load = useCallback(async () => {
    try {
      const [view, runs, deliveries] = await Promise.all([
        window.api.automations.get(folder),
        window.api.automations.runs(folder),
        window.api.automations.deliveries(folder),
      ]);
      setData({ view, runs, deliveries });
      setGone(false);
    } catch {
      setGone(true);
    }
  }, [folder]);
  useEffect(() => {
    void load();
  }, [load, changed]);
  return { data, gone, load };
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
      <span className="w-12 shrink-0 tabular-nums text-text-secondary">{clock(run.startedAt)}</span>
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

function Deliveries({ a, deliveries }: { a: AutomationView; deliveries: DeliveryView[] }) {
  return (
    <Part title="Deliveries" description={`Duplicates, and events past ${a.cap} an hour, start nothing.`}>
      <div className={PANEL}>
        {deliveries.length === 0 && <p className="px-4 py-3 text-sm text-text-tertiary">Nothing has called it yet.</p>}
        {deliveries.map((d) => (
          <button
            key={d.id}
            type="button"
            disabled={!d.runId}
            onClick={() =>
              d.runId && useAppStore.getState().select({ kind: 'automation', folder: a.folder, run: d.runId })
            }
            className="group/run w-full h-9 flex items-center gap-3 px-4 text-left text-[13px] hover:bg-ink/[0.04] transition-colors duration-100"
          >
            <span className="w-12 shrink-0 tabular-nums text-text-secondary">{clock(d.at)}</span>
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
    </div>
  );
}

export function AutomationPage({ folder }: { folder: string }) {
  const { data, gone } = useAutomation(folder);
  const machines = useMachineStore((s) => s.machines);
  const projects = useAppStore((s) => s.projects);
  useEffect(() => {
    void window.api.automations.seen(folder).catch(() => {});
  }, [folder]);
  if (gone) return <div className="h-full flex items-center justify-center text-sm text-text-tertiary">It’s gone.</div>;
  if (!data) return null;
  const { view: a, runs, deliveries } = data;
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
            {runs.length === 0 && <p className="px-4 py-3 text-sm text-text-tertiary">No runs yet.</p>}
            {runs.map((r) => (
              <RunRow key={r.id} run={r} a={a} />
            ))}
          </div>
        </Part>
        {a.triggers.some((t) => t.kind !== 'schedule') && <Deliveries a={a} deliveries={deliveries} />}
        {a.command && (
          <Part
            title="Command"
            description={a.instructions ? 'Runs first. The agent wakes only when it prints something.' : undefined}
          >
            <div className={PANEL}>
              <p className="px-4 py-3 font-mono text-[12px] leading-relaxed text-text-primary whitespace-pre-wrap break-all">
                {a.command}
              </p>
            </div>
          </Part>
        )}
        {a.instructions && (
          <Part title="Instructions">
            <div className={PANEL}>
              <p className="px-4 py-3 text-sm leading-relaxed text-text-primary whitespace-pre-wrap">
                {a.instructions}
              </p>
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
