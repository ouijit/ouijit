import { NewTabPage } from './NewTabPanel';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTerminalStore } from '../../stores/terminalStore';
import { clampPanelSplit, PANEL_SPLIT_DEFAULT, useUIStore } from '../../stores/uiStore';
import { useShallow } from 'zustand/react/shallow';
import { XTermContainer } from './XTermContainer';
import { ChatView } from '../chat/ChatView';
import { RunnerPanel } from './RunnerPanel';
import { DiffPanel } from '../diff/DiffPanel';
import { PlanPanel } from '../plan/PlanPanel';
import { OverviewPanel } from '../orchestration/OverviewPanel';
import { BrowserPanel } from '../browser/BrowserPanel';
import { dragColumns } from '../common/columnDrag';
import { WaitingDialog } from '../waiting/WaitingDialog';
import { AskRunStrip } from '../waiting/AskView';
import { useTerminalPanels } from './useTerminalPanels';
import { MainPaneCorner, PanelBar } from './PanelTabs';
import { terminalInstances } from './terminalRegistry';
import { useUnavailable } from '../machines/machineState';
import { MachineBar } from '../machines/MachineBar';
import type { TerminalPanel } from './panelTypes';

interface TerminalBodyProps {
  ptyId: string;
  projectPath: string;
  /**
   * The main chat's page rather than a card: no frame around the two sides, so
   * the side is a card of its own docked beside the transcript, and the title
   * bar names the conversation in place of a pane header.
   */
  page?: boolean;
}

const MIN_SIDE_WIDTH = 200;
/** A click can carry a pixel or two of movement. */
const DRAG_THRESHOLD = 3;

/** In CSS, so a narrow row bends what is drawn and never the saved split. */
function sideWidth(share: number): string {
  const min = `min(${MIN_SIDE_WIDTH}px, 50%)`;
  return `clamp(${min}, ${share * 100}%, 100% - ${min})`;
}

const EMPTY_PANELS: TerminalPanel[] = [];

const XTERM_CLASS =
  'terminal-xterm-container flex-1 min-h-0 min-w-0 rounded-none border-none pt-4 pl-4 pr-2 pb-2 overflow-hidden';

export function TerminalBody({ ptyId, projectPath, page }: TerminalBodyProps) {
  const { panels, activePanelId, panelFullWidth, diffPanelOpen, surface } = useTerminalStore(
    useShallow((s) => {
      const d = s.displayStates[ptyId];
      return {
        surface: d?.surface ?? 'terminal',
        panels: d?.panels ?? EMPTY_PANELS,
        activePanelId: d?.activePanelId ?? null,
        panelFullWidth: d?.panelFullWidth ?? false,
        diffPanelOpen: d?.diffPanelOpen ?? false,
      };
    }),
  );

  const ops = useTerminalPanels(ptyId);
  const away = useUnavailable(projectPath);

  const activePanel = panels.find((p) => p.id === activePanelId) ?? null;
  // The diff takes the panel slot while it is open rather than covering the
  // body, so it can be dragged narrower to watch the terminal alongside it. It
  // borrows the slot instead of joining the tabs, so the tab underneath
  // survives it closing.
  //
  // Keyed on the resolved panel rather than the id: an id pointing at a panel
  // that has gone counts as an empty slot.
  const slotKey = diffPanelOpen ? 'diff' : (activePanel?.id ?? null);
  const slotOpen = slotKey !== null;
  // A page loaded in a browser tab is kept while its tab is in the background or
  // the side is hidden: a <webview> taken out of the document drops its page,
  // and one moved to another parent reloads it.
  const browsers = panels.filter((p) => p.kind === 'browser');
  const slotMounted = slotOpen || browsers.length > 0;
  const split = slotOpen && !panelFullWidth;

  const instance = terminalInstances.get(ptyId);
  const panelRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const panelSplit = useUIStore((s) => s.panelSplit);
  const [dragging, setDragging] = useState(false);

  // Only animate the width when the SAME panel toggles between full-width and
  // split. Opening, switching, or closing a panel changes what is in the slot
  // and should snap instantly — otherwise the panel appears to grow from the
  // right. The diff is one more thing the slot can hold, so it counts here.
  const prevSlotKey = useRef(slotKey);
  const animate = prevSlotKey.current === slotKey;
  useEffect(() => {
    prevSlotKey.current = slotKey;
  });

  // Before the layout changes, so no resize lands while the panel covers it.
  useLayoutEffect(() => {
    const inst = terminalInstances.get(ptyId);
    if (inst) inst.covered = slotOpen && !split;
  }, [ptyId, slotOpen, split]);

  // Keep the panel area in sync with the current layout, and refit both
  // terminals after the layout settles.
  useEffect(() => {
    const inst = terminalInstances.get(ptyId);
    requestAnimationFrame(() => {
      inst?.fit();
      const active = inst?.getActivePanel();
      if (active?.kind === 'runner') inst?.runnerChildren.get(active.id)?.fit();
    });
  }, [ptyId, activePanelId, diffPanelOpen, panelFullWidth, split]);

  useEffect(() => {
    if (!split) return;
    const handle = handleRef.current;
    const row = rowRef.current;
    const panel = panelRef.current;
    if (!handle || !row || !panel || !instance) return;

    const main = row.querySelector<HTMLElement>('[data-card-main]');
    if (!main) return;
    let endDrag: (() => void) | null = null;
    let startX = 0;
    let dragged: number | null = null;

    const follow = (clientX: number) => {
      if (dragged === null && Math.abs(clientX - startX) < DRAG_THRESHOLD) return;
      const width = main.offsetWidth + handle.offsetWidth + panel.offsetWidth;
      // The canvas zooms its cards, which scales the rect but not the widths.
      const zoom = row.getBoundingClientRect().width / row.offsetWidth;
      const min = Math.min(MIN_SIDE_WIDTH / width, 0.5);
      const drawn = (share: number) => Math.max(min, Math.min(1 - min, clampPanelSplit(share)));
      const saved = useUIStore.getState().panelSplit;
      const start = drawn(saved);
      const next = drawn(start - (clientX - startX) / zoom / width);
      // Held at a narrow row's limit, the divider has not moved from the saved split.
      // Within two pixels, since the widths summed above are each rounded.
      dragged = Math.abs(next - start) * width < 2 ? saved : next;
      main.style.flexBasis = sideWidth(1 - dragged);
      panel.style.flexBasis = sideWidth(dragged);
    };
    const settle = () => {
      endDrag = null;
      setDragging(false);
      if (dragged !== null) useUIStore.getState().setPanelSplit(dragged);
      requestAnimationFrame(() => {
        instance.fit();
        const ap = instance.getActivePanel();
        if (ap?.kind === 'runner') instance.runnerChildren.get(ap.id)?.fit();
      });
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      startX = e.clientX;
      dragged = null;
      setDragging(true);
      endDrag = dragColumns(follow, settle);
    };

    handle.addEventListener('mousedown', onMouseDown);
    return () => {
      handle.removeEventListener('mousedown', onMouseDown);
      endDrag?.();
    };
  }, [split, instance]);

  // Width is driven by flex-basis with flex-grow held constant at 0, so toggling
  // between full-width and split animates ONLY the basis (the property that
  // reliably transitions). Swapping grow would make the panel collapse and grow
  // back from the right. flex-shrink lets basis:100% fit without margin overflow.
  // The xterm stays mounted at basis 0 when hidden so the toggle has a frame to
  // animate from. When there is no panel at all, the xterm grows to fill.
  const xtermBasis = !split ? '0%' : sideWidth(1 - panelSplit);
  const panelBasis = split ? sideWidth(panelSplit) : '100%';
  const transition = animate && !dragging ? 'flex-basis 0.25s ease' : 'none';

  return (
    <div className="relative flex flex-col flex-1 min-h-0 overflow-hidden">
      {!page && <MachineBar path={projectPath} className="shrink-0 mx-3 mt-3 mb-1" />}
      <div
        ref={rowRef}
        className={`relative flex-1 flex flex-row min-h-0 ${page && slotOpen ? `pr-4 pb-4 pt-1 ${split ? '' : 'pl-4'}` : 'overflow-hidden'}`}
      >
        <div
          data-card-main
          className="relative flex flex-col min-h-0 min-w-0 overflow-hidden"
          style={{
            flexGrow: slotOpen ? 0 : 1,
            flexShrink: 1,
            flexBasis: xtermBasis,
            transition,
            background: page ? undefined : 'var(--color-terminal-bg)',
          }}
        >
          {!page && <MainPaneCorner ptyId={ptyId} />}
          {page ? (
            <ChatView cardId={ptyId} surface="page" />
          ) : surface === 'chat' ? (
            <ChatView cardId={ptyId} />
          ) : (
            <XTermContainer
              ptyId={ptyId}
              className={`${XTERM_CLASS} ${away ? 'opacity-60' : ''}`}
              // Collapse padding too when hidden, so basis 0 means truly zero width.
              style={{ background: 'var(--color-terminal-bg)', ...(slotOpen && !split ? { padding: 0 } : {}) }}
            />
          )}
          {!page && surface === 'terminal' && <AskRunStrip ptyId={ptyId} />}
        </div>
        {/* One pixel of cut, with a grab target either side of it — see
            `.pane-seam`. The target is lifted but the cut is not: the panel
            is flush and positioned, so it would otherwise take the half of
            the target that overlaps it. */}
        {split && (
          <div
            ref={handleRef}
            className={
              page
                ? 'w-3 shrink-0'
                : "pane-seam relative w-px shrink-0 after:content-[''] after:absolute after:z-[1] after:top-0 after:bottom-0 after:-left-2 after:-right-2"
            }
            style={{ cursor: 'col-resize' }}
            title="Resize the panel — double-click to reset"
            onDoubleClick={(event) => {
              // The canvas zooms to a card that is double-clicked.
              event.stopPropagation();
              useUIStore.getState().setPanelSplit(PANEL_SPLIT_DEFAULT);
            }}
          />
        )}
        {slotMounted && (
          // Flush to the card it opens in: the card's own rounding clips the
          // outer corners.
          <div
            ref={panelRef}
            className={`relative flex flex-col min-h-0 overflow-hidden ${
              page ? 'glass-bevel rounded-[14px] border border-bezel-panel' : ''
            }`}
            style={{
              flexGrow: 0,
              flexShrink: 1,
              flexBasis: panelBasis,
              transition,
              background: 'var(--color-terminal-bg)',
              ...(page && { boxShadow: 'var(--shadow-panel)' }),
              ...(dragging ? { pointerEvents: 'none' } : {}),
              ...(!slotOpen && { ...HIDDEN_SLOT, width: sideWidth(panelSplit) }),
            }}
          >
            {diffPanelOpen ? (
              <DiffPanel
                ptyId={ptyId}
                projectPath={projectPath}
                fullWidth={panelFullWidth}
                onToggleFullWidth={() => ops.setPanelFullWidth(!panelFullWidth)}
                onClose={() => terminalInstances.get(ptyId)?.setDiffPanelOpen(false)}
              />
            ) : (
              activePanel && <PanelBar ptyId={ptyId} />
            )}
            {!diffPanelOpen && activePanel && activePanel.kind !== 'browser' && (
              <ActivePanel ptyId={ptyId} panel={activePanel} ops={ops} />
            )}
            {browsers.map((panel) => (
              <div
                key={panel.id}
                className="flex flex-col flex-1 min-h-0"
                style={!diffPanelOpen && panel.id === activePanel?.id ? undefined : HIDDEN_PREVIEW}
              >
                <BrowserPanel
                  ptyId={ptyId}
                  panelId={panel.id}
                  url={panel.url ?? ''}
                  onChangeUrl={(url) => ops.changeBrowserUrl(panel.id, url)}
                  onPageInfo={(info) => terminalInstances.get(ptyId)?.updatePanel(panel.id, info)}
                />
              </div>
            ))}
          </div>
        )}
      </div>
      {surface === 'terminal' && <WaitingDialog ptyId={ptyId} />}
    </div>
  );
}

/** Hidden but laid out, so a page kept in it keeps its size for when it is shown again. */
const HIDDEN_SLOT = {
  position: 'absolute',
  top: 0,
  right: 0,
  bottom: 0,
  visibility: 'hidden',
  opacity: 0,
  pointerEvents: 'none',
} as const;
// Opacity as well as visibility, here and above: a child with `transition-all`
// animates the visibility it inherits, staying visible through its transition.
const HIDDEN_PREVIEW = {
  position: 'absolute',
  inset: 0,
  visibility: 'hidden',
  opacity: 0,
  pointerEvents: 'none',
} as const;

function ActivePanel({
  ptyId,
  panel,
  ops,
}: {
  ptyId: string;
  panel: TerminalPanel;
  ops: ReturnType<typeof useTerminalPanels>;
}) {
  switch (panel.kind) {
    case 'runner':
      return <RunnerPanel ptyId={ptyId} panelId={panel.id} onRestart={() => ops.restartRunner(panel.id)} />;
    case 'browser':
      return null;
    case 'plan':
      return <PlanPanel ptyId={ptyId} panelId={panel.id} planPath={panel.planPath} />;
    case 'overview':
      return (
        <div className="relative flex-1 min-h-0 min-w-0">
          <OverviewPanel panelId={panel.id} sessionId={ptyId} />
        </div>
      );
    case 'newTab':
      return <NewTabPage key={panel.id} ptyId={ptyId} panelId={panel.id} />;
  }
}
