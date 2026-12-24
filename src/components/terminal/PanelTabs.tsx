import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useTerminalStore } from '../../stores/terminalStore';
import { Icon } from './Icon';
import { RunnerDot } from './StatusDot';
import { PANEL_HEADER_BUTTON } from './FullWidthToggle';
import { LabelTip, PanelTip, PanelTipGroup, TabTip } from './PanelTips';
import { panelIcon, panelLabel, type RunnerStatus, type TerminalPanel } from './panelTypes';
import { SANDBOX_LABELS, placementProvider } from '../../types';
import { useTerminalPanels } from './useTerminalPanels';
import { terminalInstances } from './terminalRegistry';
import { NewTabField } from './NewTabPanel';
import { SoftBlur } from '../ui/SoftBlur';
import { MenuDivider, MenuItem, MenuPopover } from '../ui/Menu';

const EMPTY: TerminalPanel[] = [];

function usePanels(ptyId: string) {
  return useTerminalStore(
    useShallow((s) => {
      const d = s.displayStates[ptyId];
      return {
        panels: d?.panels ?? EMPTY,
        activePanelId: d?.activePanelId ?? null,
        panelFullWidth: d?.panelFullWidth ?? false,
        diffPanelOpen: d?.diffPanelOpen ?? false,
      };
    }),
  );
}

/** A tab in a pane's header: quiet, the open one lifted, its close on hover. */
const TITLE_FADE = 'linear-gradient(to right, black calc(100% - 16px), transparent)';

function PaneTab({
  icon,
  label,
  active,
  onClick,
  onClose,
  ...rest
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  onClick?: () => void;
  onClose?: () => void;
} & Omit<React.ComponentProps<'button'>, 'onClick'>) {
  return (
    <button
      {...rest}
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      // Equal shares of the row, as browser tabs are: a tab's width never
      // depends on its title or on which one is open.
      className={`h-7 flex-[1_1_0] min-w-[112px] max-w-[200px] flex items-center gap-1.5 pl-2 ${onClose ? 'pr-1' : 'pr-2.5'} rounded-md border-none text-[13px] text-left transition-colors duration-150 ${
        active ? 'bg-ink/[0.1] text-ink/90' : 'bg-ink/[0.04] text-ink/55 hover:text-ink/80 hover:bg-ink/[0.07]'
      }`}
    >
      {icon}
      <span className="flex-1 min-w-0 overflow-hidden whitespace-nowrap" style={{ maskImage: TITLE_FADE }}>
        {label}
      </span>
      {onClose && (
        <span
          role="button"
          aria-label={`Close ${label}`}
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className={`w-5 h-5 shrink-0 flex items-center justify-center rounded-full hover:opacity-100 hover:bg-ink/10 [&>svg]:w-3 [&>svg]:h-3 ${
            active ? 'opacity-70' : 'opacity-40'
          }`}
        >
          <Icon name="x" />
        </span>
      )}
    </button>
  );
}

function tabLabel(panel: TerminalPanel): string {
  return panel.kind === 'runner' && panel.status === 'success' && !panel.shell ? 'Exited 0' : panelLabel(panel);
}

const RUNNER_LABELS: Record<RunnerStatus, string> = {
  running: 'Running',
  success: 'Exited',
  error: 'Failed',
  idle: 'Stopped',
};

function PanelMark({ panel, active }: { panel: TerminalPanel; active: boolean }) {
  if (panel.kind === 'runner')
    return <RunnerDot status={panel.status} sandboxProvider={placementProvider(panel.sandbox)} />;
  if (panel.kind === 'browser' && panel.favicon) return <Favicon src={panel.favicon} active={active} />;
  return <Icon name={panelIcon(panel)} className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-ink/70' : 'text-ink/40'}`} />;
}

/** The end of a folder's path, which names it, rather than its start, which says little. */
function tailOfPath(dir: string, keep = 40): string {
  if (dir.length <= keep) return dir;
  const parts = dir.split('/');
  let tail = parts.pop() ?? '';
  while (parts.length && tail.length + parts[parts.length - 1].length + 1 <= keep - 2) tail = `${parts.pop()}/${tail}`;
  return `…/${tail}`;
}

/** Where a tab points, under its title in its tip. */
function panelDetail(panel: TerminalPanel): string | undefined {
  if (panel.kind === 'newTab' || panel.kind === 'overview') return undefined;
  if (panel.kind === 'browser') return panel.url?.replace(/^https?:\/\//, '') ?? undefined;
  if (panel.kind === 'plan') return tailOfPath(panel.planPath.replace(/\/[^/]+$/, '').replace(/^\/Users\/[^/]+/, '~'));
  const sandbox = placementProvider(panel.sandbox);
  const where = [RUNNER_LABELS[panel.status], sandbox && SANDBOX_LABELS[sandbox]];
  return [panel.command || panel.scriptCommand, ...where].filter(Boolean).join(' · ');
}

function PanelTabTip({ panel, children }: { panel: TerminalPanel; children: React.ReactElement }) {
  return (
    <PanelTip
      tip={<TabTip icon={<PanelMark panel={panel} active />} title={panelLabel(panel)} detail={panelDetail(panel)} />}
    >
      {children}
    </PanelTip>
  );
}

function Favicon({ src, active }: { src: string; active: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (broken === src)
    return <Icon name="globe-simple" className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-ink/70' : 'text-ink/40'}`} />;
  return (
    <img
      src={src}
      alt=""
      className="w-3.5 h-3.5 shrink-0 rounded-[3px] object-contain"
      onError={() => setBroken(src)}
    />
  );
}

function AddButton({ ptyId, label }: { ptyId: string; label: string }) {
  const ops = useTerminalPanels(ptyId);
  return (
    <PanelTip tip={<LabelTip text={label} />}>
      <button
        type="button"
        className={PANEL_HEADER_BUTTON}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          ops.addNewTab();
        }}
      >
        <Icon name="plus" />
      </button>
    </PanelTip>
  );
}

function BarButton({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: string;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <PanelTip tip={<LabelTip text={label} />} placement="bottom-end">
      <button
        type="button"
        className={danger ? `${PANEL_HEADER_BUTTON} hover:!bg-error/20 hover:!text-ansi-red` : PANEL_HEADER_BUTTON}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        <Icon name={icon} />
      </button>
    </PanelTip>
  );
}

const TAB_SPAN = 112 + 4;
const ADD_SPAN = 28 + 4;
const MORE_SPAN = 44 + 4;

function useTabRoom(count: number): [(el: HTMLDivElement | null) => void, number] {
  const [width, setWidth] = useState<number | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.current.observe(el);
    setWidth(el.clientWidth);
  }, []);
  if (width === null || count * TAB_SPAN + ADD_SPAN <= width) return [ref, count];
  return [ref, Math.max(1, Math.floor((width - ADD_SPAN - MORE_SPAN) / TAB_SPAN))];
}

type Group = 'Running' | 'Failed' | 'Finished' | 'Other';

function groupOf(panel: TerminalPanel): Group {
  if (panel.kind !== 'runner') return 'Other';
  if (panel.status === 'running') return 'Running';
  if (panel.status === 'error') return 'Failed';
  return 'Finished';
}

const GROUPS: Group[] = ['Running', 'Failed', 'Finished', 'Other'];

function MoreTabs({
  hidden,
  finished,
  onOpen,
  onCloseFinished,
}: {
  hidden: TerminalPanel[];
  finished: number;
  onOpen: (id: string) => void;
  onCloseFinished: () => void;
}) {
  const [open, setOpen] = useState(false);
  const groups = GROUPS.map((group) => [group, hidden.filter((p) => groupOf(p) === group)] as const).filter(
    ([, panels]) => panels.length > 0,
  );
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      className="w-64 max-h-[22rem]"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-label={`${hidden.length} more tabs`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`h-7 min-w-[44px] px-2 shrink-0 rounded-md border-none text-[13px] tabular-nums transition-colors duration-150 ${
            open ? 'bg-ink/[0.1] text-ink/90' : 'bg-ink/[0.04] text-ink/55 hover:text-ink/80 hover:bg-ink/[0.07]'
          }`}
        >
          +{hidden.length}
        </button>
      )}
    >
      {groups.map(([group, panels], index) => (
        <div key={group} role="group" aria-label={group}>
          {index > 0 && <MenuDivider />}
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] uppercase tracking-wide text-text-tertiary">{group}</div>
          {panels.map((panel) => (
            <MenuItem
              key={panel.id}
              icon={<PanelMark panel={panel} active />}
              label={tabLabel(panel)}
              onClick={() => {
                setOpen(false);
                onOpen(panel.id);
              }}
            />
          ))}
        </div>
      ))}
      {finished > 0 && (
        <>
          <MenuDivider />
          <MenuItem
            label="Close finished"
            onClick={() => {
              setOpen(false);
              onCloseFinished();
            }}
          />
        </>
      )}
    </MenuPopover>
  );
}

function inRow(panels: TerminalPanel[], room: number, activePanelId: string | null): Set<string> {
  const shown = panels.slice(0, room);
  const active = panels.find((p) => p.id === activePanelId);
  if (active && !shown.includes(active)) shown[shown.length - 1] = active;
  return new Set(shown.map((p) => p.id));
}

/** The side pane's header: its tabs, then the pane's own controls, the same whichever tab is open. */
export function PanelBar({ ptyId }: { ptyId: string }) {
  const { panels, activePanelId, panelFullWidth } = usePanels(ptyId);
  const ops = useTerminalPanels(ptyId);
  const [measure, room] = useTabRoom(panels.length);
  const shown = inRow(panels, room, activePanelId);
  const hidden = panels.filter((p) => !shown.has(p.id));
  const finished = panels.filter((p) => groupOf(p) === 'Finished');
  const activePanel = panels.find((p) => p.id === activePanelId);
  return (
    <PanelTipGroup>
      <div className="h-10 flex items-center gap-0.5 px-2 shrink-0">
        <div
          ref={measure}
          role="tablist"
          aria-label="Panels"
          className="flex items-center gap-1 min-w-0 flex-1 overflow-hidden"
        >
          {panels
            .filter((p) => shown.has(p.id))
            .map((panel) => {
              const active = panel.id === activePanelId;
              if (active && panel.kind === 'newTab')
                return (
                  <NewTabField
                    key={panel.id}
                    ptyId={ptyId}
                    panelId={panel.id}
                    onClose={() => ops.closePanel(panel.id)}
                  />
                );
              return (
                <PanelTabTip key={panel.id} panel={panel}>
                  <PaneTab
                    icon={<PanelMark panel={panel} active={active} />}
                    label={tabLabel(panel)}
                    active={active}
                    onClick={() => ops.activatePanel(panel.id)}
                    onClose={() => ops.closePanel(panel.id)}
                  />
                </PanelTabTip>
              );
            })}
          {hidden.length > 0 && (
            <MoreTabs
              hidden={hidden}
              finished={finished.length}
              onOpen={ops.activatePanel}
              onCloseFinished={() => finished.forEach((p) => ops.closePanel(p.id))}
            />
          )}
          <AddButton ptyId={ptyId} label="New tab" />
        </div>
        {activePanel?.kind === 'runner' && <RunnerButtons ptyId={ptyId} panel={activePanel} />}
        <BarButton
          icon={panelFullWidth ? 'square-split-horizontal' : 'arrows-out-line-horizontal'}
          label={panelFullWidth ? 'Split view' : 'Full width'}
          onClick={() => ops.setPanelFullWidth(!panelFullWidth)}
        />
        <BarButton icon="minus" label="Hide" onClick={ops.minimizePanel} />
      </div>
    </PanelTipGroup>
  );
}

function RunnerButtons({ ptyId, panel }: { ptyId: string; panel: TerminalPanel & { kind: 'runner' } }) {
  const ops = useTerminalPanels(ptyId);
  const alive = !!terminalInstances.get(ptyId)?.runnerChildren.get(panel.id);
  return (
    <>
      {!panel.shell && (
        <BarButton icon="arrow-counter-clockwise" label="Restart" onClick={() => ops.restartRunner(panel.id)} />
      )}
      {alive && <BarButton icon="prohibit" label="Kill" danger onClick={() => ops.killRunner(panel.id)} />}
      <div className="w-px h-4 mx-1 bg-ink/10 shrink-0" />
    </>
  );
}

/** What is hidden beside the main pane, each tab's icon opening it, and a new tab. */
export function PanelsAway({ ptyId }: { ptyId: string }) {
  const { panels, activePanelId, diffPanelOpen } = usePanels(ptyId);
  const ops = useTerminalPanels(ptyId);
  if (activePanelId || diffPanelOpen) return null;
  return (
    <PanelTipGroup>
      <div className="h-7 flex items-center gap-0.5">
        {panels.map((panel) => (
          <PanelTabTip key={panel.id} panel={panel}>
            <button
              type="button"
              aria-label={panelLabel(panel)}
              onClick={() => ops.activatePanel(panel.id)}
              className="w-7 h-7 flex items-center justify-center rounded-md border-none bg-transparent hover:bg-ink/10 transition-colors duration-150"
            >
              <PanelMark panel={panel} active />
            </button>
          </PanelTabTip>
        ))}
        <AddButton ptyId={ptyId} label="New tab" />
      </div>
    </PanelTipGroup>
  );
}

/**
 * Controls set in a pane's top right corner over what is under it, on a
 * blur that fades out to the left and below so it has no edge.
 */
export function PaneCorner({ children }: { children: ReactNode }) {
  return (
    <div className="absolute top-0 right-0 z-10 pl-10 pr-2 pt-1.5 pb-5 pointer-events-none [&>*]:pointer-events-auto">
      <SoftBlur fades={{ left: 40, bottom: 30 }} color="--color-terminal-bg" className="inset-0 !pointer-events-none" />
      <PanelTipGroup>
        <div className="relative flex items-center">{children}</div>
      </PanelTipGroup>
    </div>
  );
}

/** While nothing is open beside the main pane, what is hidden there sits in its corner. */
export function MainPaneCorner({ ptyId }: { ptyId: string }) {
  const { activePanelId, diffPanelOpen } = usePanels(ptyId);
  if (activePanelId || diffPanelOpen) return null;
  return (
    <PaneCorner>
      <PanelsAway ptyId={ptyId} />
    </PaneCorner>
  );
}
