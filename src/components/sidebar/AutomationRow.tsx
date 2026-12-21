import { useState, type CSSProperties } from 'react';
import { Icon } from '../terminal/Icon';
import { ProjectAvatar } from '../ProjectAvatar';
import { ContextMenu, type ContextMenuEntry } from '../ui/ContextMenu';
import { useAppStore } from '../../stores/appStore';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { useMachineStore } from '../../stores/machineStore';
import { isFailing, isStopped, waitsOnYou } from '../../stores/automationStore';
import { machineNameOf } from '../machines/machineState';
import { automationPin } from '../../chat/preferences';
import type { AutomationSummary } from '../../automations/types';
import { attempt, openAutomation } from '../automations/automationActions';
import { openAutomationSheet } from '../automations/AutomationSheet';
import { timeLine, timeWords } from '../automations/automationWords';
import { DIM, FailedMark, SidebarRow, ThinkingMark, useNow } from './SidebarRows';

export function AutomationMark({ stopped }: { stopped: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="w-4 h-4 flex items-center justify-center shrink-0"
      style={{ color: stopped ? 'var(--color-text-tertiary)' : DIM }}
    >
      <Icon name="lightning" className="w-3.5 h-3.5" />
    </span>
  );
}

function AutomationTile({ a }: { a: AutomationSummary }) {
  const project = useAppStore((s) => s.projects.find((p) => p.path === a.project));
  if (!project) return <AutomationMark stopped={isStopped(a)} />;
  return (
    <span className="w-4 h-4 flex items-center justify-center shrink-0">
      <ProjectAvatar project={project} />
    </span>
  );
}

function menuOf(a: AutomationSummary, pinned: boolean | null): ContextMenuEntry[] {
  const folder = a.folder;
  const pin: ContextMenuEntry[] =
    pinned === null
      ? []
      : [
          pinned
            ? { label: 'Unpin', icon: 'x', onClick: () => void window.api.homeChat.unpin(automationPin(folder)) }
            : {
                label: 'Pin to top',
                icon: 'arrow-up',
                onClick: () => void window.api.homeChat.pin(automationPin(folder)),
              },
          { separator: true },
        ];
  const dismiss: ContextMenuEntry[] = a.failingUnseen
    ? [
        {
          label: 'Dismiss',
          icon: 'check',
          onClick: () => void attempt(() => window.api.automations.seen(folder)),
        },
        { separator: true },
      ]
    : [];
  return [
    ...dismiss,
    ...pin,
    ...(a.state === 'running'
      ? []
      : [{ label: 'Run now', icon: 'play', onClick: () => void attempt(() => window.api.automations.run(folder)) }]),
    isStopped(a)
      ? { label: 'Resume', icon: 'play', onClick: () => void attempt(() => window.api.automations.resume(folder)) }
      : { label: 'Pause', icon: 'pause', onClick: () => void attempt(() => window.api.automations.pause(folder)) },
    {
      label: 'Edit',
      icon: 'pencil-simple',
      onClick: () => void attempt(async () => openAutomationSheet({ edit: await window.api.automations.get(folder) })),
    },
    { separator: true },
    {
      label: 'Delete',
      icon: 'trash',
      danger: true,
      onClick: () => void attempt(() => window.api.automations.delete(folder)),
    },
  ];
}

export function AutomationRow({
  a,
  tiled,
  pinned = false,
  rowProps,
  style,
}: {
  a: AutomationSummary;
  tiled: boolean;
  pinned?: boolean;
  rowProps?: Record<string, unknown>;
  style?: CSSProperties;
}) {
  const now = useNow();
  const selected = useAppStore((s) => s.selection.kind === 'automation' && s.selection.folder === a.folder);
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const machines = useMachineStore((s) => s.machines);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const standalone = a.project === null;
  const time = timeLine(a, now);
  const tooltip = [
    a.name,
    standalone ? machineNameOf(a.folder, machines) : null,
    timeWords(a, now),
    a.waitingOn ? 'Answer the waiting run to clear this.' : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <>
      <SidebarRow
        lead={tiled ? <AutomationTile a={a} /> : <AutomationMark stopped={isStopped(a)} />}
        title={a.name}
        tooltip={tooltip}
        bright={selected || waitsOnYou(a)}
        faint={isStopped(a)}
        unread={waitsOnYou(a)}
        spoken={waitsOnYou(a) ? ', waiting on you' : undefined}
        selected={selected}
        trailing={
          (time || isFailing(a) || a.state === 'running') && (
            <span className="flex items-center gap-1.5">
              {time && (
                <span className="shrink-0 text-[12px] tabular-nums" style={{ color: DIM }}>
                  {time}
                </span>
              )}
              {isFailing(a) && <FailedMark />}
              {a.state === 'running' && <ThinkingMark />}
            </span>
          )
        }
        rowProps={{ ...rowProps, 'data-automation': a.folder, 'data-pinned': pinned || undefined }}
        style={style}
        onClick={() => openAutomation(a.folder)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuOf(a, standalone && chatEnabled ? pinned : null)}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
