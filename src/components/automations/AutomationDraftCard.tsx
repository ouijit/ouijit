import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../terminal/Icon';
import { DecisionCard } from '../chat/ChatRequest';
import { AutomationMark } from '../sidebar/AutomationRow';
import { useAppStore } from '../../stores/appStore';
import { useAutomationStore } from '../../stores/automationStore';
import { useMachineStore } from '../../stores/machineStore';
import { machineNameOf, tildePath } from '../machines/machineState';
import { CHAT_AGENT_LABELS } from '../../chat/preferences';
import { SANDBOX_LABELS } from '../../types';
import type { AutomationView } from '../../automations/types';
import { openAutomationSheet, Trial } from './AutomationSheet';
import { attempt, openAutomation } from './automationActions';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="w-[5.5rem] shrink-0 text-text-tertiary">{label}</span>
      <span className="flex-1 min-w-0 text-text-secondary">{children}</span>
    </div>
  );
}

function useWhere(a: AutomationView): string {
  const project = useAppStore((s) => s.projects.find((p) => p.path === a.project));
  const machines = useMachineStore((s) => s.machines);
  const place = project ? project.name : tildePath(a.startIn, machines);
  const sandbox = `${SANDBOX_LABELS[a.runsIn]}${a.sandbox === 'default' ? ' (the default)' : ''}`;
  const agent = a.instructions ? `, with ${CHAT_AGENT_LABELS[a.agent]}` : '';
  return `${place} on ${machineNameOf(a.folder, machines)}${agent}, in ${sandbox}`;
}

export function AutomationDraftCard({ folder }: { folder: string }) {
  const changed = useAutomationStore((s) => s.automations);
  const [view, setView] = useState<AutomationView | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    window.api.automations.get(folder).then(
      (got) => current && setView(got),
      () => current && setView(null),
    );
    return () => {
      current = false;
    };
  }, [folder, changed]);
  if (!view) return null;
  if (view.state !== 'draft') {
    return (
      <button
        type="button"
        data-automation-created={folder}
        className="self-start min-h-[22px] flex items-center gap-2 text-[13px] text-text-tertiary hover:text-text-primary"
        onClick={() => openAutomation(folder)}
      >
        <Icon name="arrow-square-out" className="w-3 h-3 shrink-0" />
        Created {view.name}
      </button>
    );
  }
  return <Draft view={view} />;
}

function Draft({ view }: { view: AutomationView }) {
  const where = useWhere(view);
  return (
    <DecisionCard
      data-automation-draft={view.folder}
      title={view.name}
      mark={<AutomationMark stopped={false} />}
      actions={
        <>
          <button
            type="button"
            className="btn-secondary btn-compact"
            onClick={() => openAutomationSheet({ edit: view })}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn-primary btn-compact"
            onClick={() => void attempt(() => window.api.automations.confirm(view.folder))}
          >
            Create
          </button>
        </>
      }
    >
      {view.command && (
        <Row label="Command">
          <span className="font-mono text-[12px] whitespace-pre-wrap break-all">{view.command}</span>
        </Row>
      )}
      {view.instructions && (
        <Row label="Instructions">
          <span className="whitespace-pre-wrap break-words">{view.instructions}</span>
        </Row>
      )}
      <Row label="Triggers">{view.triggers.map((t) => t.words).join(', ') || 'Run now only'}</Row>
      <Row label="Where">{where}</Row>
      <Row label="Trial run">
        <Trial draft={view} />
      </Row>
    </DecisionCard>
  );
}
