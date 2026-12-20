import { useEffect, useState } from 'react';
import { Icon } from '../terminal/Icon';
import { ChatView } from '../chat/ChatView';
import { useAutomationStore } from '../../stores/automationStore';
import { useProjectStore } from '../../stores/projectStore';
import type { AutomationView, RunView } from '../../automations/types';
import { took } from './automationWords';

function toast(error: unknown): void {
  useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
}

/** What the command printed, as a terminal shows it: the command, its output's tail, how it exited. */
function CommandOutput({ a, run }: { a: AutomationView; run: RunView }) {
  const nothing = run.sessionId === null && !!a.instructions && run.exitCode === 0 && !run.output?.trim();
  return (
    <div className="flex flex-col gap-1.5" data-command-output>
      <div className="rounded-[10px] bg-ink/[0.04] px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-all">
        <div className="text-text-tertiary">$ {a.command}</div>
        {run.output && <div className="text-text-primary">{run.output.trimEnd()}</div>}
      </div>
      <div className="text-[12px] text-text-tertiary">
        Exited {run.exitCode} in {took(run)}
        {nothing && ', with no output: nothing for the agent to do'}
        {run.sessionId !== null && ', and its output went to the agent'}
      </div>
    </div>
  );
}

function RunHeader({ folder, run, a }: { folder: string; run: RunView; a: AutomationView | null }) {
  return (
    <div className="flex flex-col gap-1.5 pb-2">
      <div className="text-[13px] text-text-tertiary">
        {run.woke}
        {run.wokeKey && <span className="font-mono text-[11px]"> {run.wokeKey}</span>}
        {run.more > 0 && <span> +{run.more}</span>}
        {run.trial && <span> · Trial run</span>}
      </div>
      <div className="flex items-center gap-3 text-xs text-text-tertiary">
        {run.outcome !== 'running' && !run.trial && !!a?.instructions && (
          <button
            type="button"
            className="flex items-center gap-1 hover:text-text-primary"
            onClick={() =>
              void window.api.automations
                .restoreNotes(folder, run.id)
                .then(() => useProjectStore.getState().addToast('Notes restored', 'info'))
                .catch(toast)
            }
          >
            <Icon name="arrow-counter-clockwise" className="w-3 h-3" />
            Restore notes from before this run
          </button>
        )}
      </div>
      {a?.command && run.exitCode !== null && <CommandOutput a={a} run={run} />}
    </div>
  );
}

/** A run's transcript, as a chat's: read-only, though a request it waits on is answered here. */
export function AutomationRun({ folder, runId }: { folder: string; runId: string }) {
  const changed = useAutomationStore((s) => s.automations);
  const [run, setRun] = useState<RunView | null>(null);
  const [a, setA] = useState<AutomationView | null>(null);
  useEffect(() => {
    void window.api.automations
      .runs(folder, 200)
      .then((runs) => setRun(runs.find((r) => r.id === runId) ?? null))
      .catch(() => setRun(null));
    void window.api.automations
      .get(folder)
      .then(setA)
      .catch(() => setA(null));
  }, [folder, runId, changed]);
  if (!run) return null;
  const header = <RunHeader folder={folder} run={run} a={a} />;
  if (!run.sessionId) {
    const commandOnly = run.exitCode !== null && !a?.instructions;
    const pruned = run.exitCode === null || (!!run.output?.trim() && run.outcome === 'done');
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-[52rem] px-6 pt-14 flex flex-col gap-3">
          {header}
          {!commandOnly && <p className="text-sm text-text-secondary">{run.summary}</p>}
          {!commandOnly && pruned && <p className="text-xs text-text-tertiary">Its transcript is no longer kept.</p>}
        </div>
      </div>
    );
  }
  return (
    <div className="h-full flex flex-col">
      <ChatView key={run.sessionId} cardId={run.sessionId} surface="page" readOnly header={header} />
    </div>
  );
}
