import { useEffect, useState } from 'react';
import { Icon } from '../terminal/Icon';
import { ChatView } from '../chat/ChatView';
import { useAutomationStore } from '../../stores/automationStore';
import { useProjectStore } from '../../stores/projectStore';
import type { RunView } from '../../automations/types';

function toast(error: unknown): void {
  useProjectStore.getState().addToast(error instanceof Error ? error.message : String(error), 'error');
}

function RunHeader({ folder, run, project }: { folder: string; run: RunView; project: string | null }) {
  return (
    <div className="flex flex-col gap-1.5 pb-2">
      <div className="text-[13px] text-text-tertiary">
        {run.woke}
        {run.wokeKey && <span className="font-mono text-[11px]"> {run.wokeKey}</span>}
        {run.more > 0 && <span> +{run.more}</span>}
        {run.trial && <span> · Trial run</span>}
      </div>
      <div className="flex items-center gap-3 text-xs text-text-tertiary">
        {run.reportPath && (
          <button
            type="button"
            className="flex items-center gap-1 hover:text-text-primary"
            onClick={() => void window.api.openFileInEditor(project ?? folder, folder, run.reportPath!)}
          >
            <Icon name="file-text" className="w-3 h-3" />
            Open its report
          </button>
        )}
        {run.outcome !== 'running' && !run.trial && (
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
    </div>
  );
}

/** A run's transcript, as a chat's: read-only, though a request it waits on is answered here. */
export function AutomationRun({ folder, runId }: { folder: string; runId: string }) {
  const changed = useAutomationStore((s) => s.automations);
  const [run, setRun] = useState<RunView | null>(null);
  const [project, setProject] = useState<string | null>(null);
  useEffect(() => {
    void Promise.all([window.api.automations.runs(folder, 200), window.api.automations.get(folder)])
      .then(([runs, view]) => {
        setRun(runs.find((r) => r.id === runId) ?? null);
        setProject(view.project);
      })
      .catch(() => setRun(null));
  }, [folder, runId, changed]);
  if (!run) return null;
  const header = <RunHeader folder={folder} run={run} project={project} />;
  if (!run.sessionId) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto max-w-[52rem] px-6 pt-14 flex flex-col gap-3">
          {header}
          <p className="text-sm text-text-secondary">{run.summary}</p>
          <p className="text-xs text-text-tertiary">Its transcript is no longer kept.</p>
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
