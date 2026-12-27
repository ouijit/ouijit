import { create } from 'zustand';
import { applyPatch } from '../orchestration/patch';
import type { OrchestrationMessage, OrchestrationSnapshot } from '../orchestration/types';
import { onResync } from '../services/serverResync';
import { isFrozenForCapture } from '../capture/frozen';
import type { ViewState } from '../components/orchestration/graph';
import type { ZoomDirection } from '../types';

export interface Packet {
  id: string;
  from: string;
  to: string;
  /** On the `performance.now()` clock. */
  t0: number;
}

export interface PanelView extends ViewState {
  scroll: { x: number; y: number };
  /** The panel's own zoom, apart from the window's. */
  zoom: number;
}

export const PACKET_LIFE = 6000;
const RENEW_EVERY = 10_000;

export const DEFAULT_VIEW: PanelView = {
  folds: {},
  spreads: [],
  scroll: { x: 0, y: 0 },
  zoom: 1,
};

/** Where the background server stands, for a panel with nothing to draw yet. */
export type OverviewServer = 'waiting' | 'older' | 'live';

interface OrchestrationState {
  snapshot: OrchestrationSnapshot | null;
  server: OverviewServer;
  packets: Packet[];
  /** Each Overview panel's own folds, spreads, scroll and zoom, by panel id. Never saved. */
  views: Record<string, PanelView>;
  setView: (panelId: string, change: Partial<PanelView>) => void;
}

export const useOrchestrationStore = create<OrchestrationState>()((set) => ({
  snapshot: null,
  server: 'waiting',
  packets: [],
  views: {},
  setView: (panelId, change) =>
    set((s) => ({ views: { ...s.views, [panelId]: { ...(s.views[panelId] ?? DEFAULT_VIEW), ...change } } })),
}));

export function viewOf(panelId: string): PanelView {
  return useOrchestrationStore.getState().views[panelId] ?? DEFAULT_VIEW;
}

const zoomers = new Map<string, (direction: ZoomDirection) => void>();

/** How an Overview panel takes the View menu's zoom while it has focus. */
export function onOverviewZoom(panelId: string, zoom: (direction: ZoomDirection) => void): () => void {
  zoomers.set(panelId, zoom);
  return () => {
    if (zoomers.get(panelId) === zoom) zoomers.delete(panelId);
  };
}

/** Zooms the Overview panel `el` sits in, if it sits in one; false when it does not. */
export function zoomOverviewAt(el: Element | null, direction: ZoomDirection): boolean {
  const panelId = el?.closest<HTMLElement>('[data-overview-panel]')?.dataset.overviewPanel;
  const zoom = panelId ? zoomers.get(panelId) : undefined;
  zoom?.(direction);
  return !!zoom;
}

const leases = new Map<string, ReturnType<typeof setInterval>>();
let listening = false;

async function watch(lease: string): Promise<void> {
  if (isFrozenForCapture()) return;
  try {
    const snapshot = await window.api.orchestration.watch(lease);
    if (!leases.has(lease)) return;
    if (snapshot) useOrchestrationStore.setState({ snapshot, server: 'live' });
    else useOrchestrationStore.setState({ server: 'older' });
  } catch {
    // ouid is away; its resync watches again.
  }
}

function watchAgain(): void {
  const [lease] = leases.keys();
  if (lease) void watch(lease);
}

function addPacket(message: OrchestrationMessage): void {
  const now = performance.now();
  useOrchestrationStore.setState((s) => ({
    packets: [
      ...s.packets.filter((p) => now - p.t0 < PACKET_LIFE && p.id !== message.id).slice(-99),
      { id: message.id, from: message.from, to: message.to, t0: now },
    ],
  }));
}

function listen(): void {
  if (listening) return;
  listening = true;
  window.api.orchestration.onPatch((patch) => {
    if (isFrozenForCapture()) return;
    const { snapshot } = useOrchestrationStore.getState();
    if (!snapshot) return;
    const next = applyPatch(snapshot, patch);
    if (next) useOrchestrationStore.setState({ snapshot: next });
    else watchAgain();
  });
  window.api.orchestration.onMessage(addPacket);
  onResync(() => Promise.all([...leases.keys()].map(watch)));
}

export function holdLease(lease: string): void {
  if (leases.has(lease)) return;
  listen();
  const timer = setInterval(() => {
    void window.api.orchestration
      .renew(lease)
      .catch(() => true)
      .then((held) => {
        if (!held && leases.has(lease)) void watch(lease);
      });
  }, RENEW_EVERY);
  leases.set(lease, timer);
  void watch(lease);
}

export function releaseLease(lease: string): void {
  const timer = leases.get(lease);
  if (!timer) return;
  clearInterval(timer);
  leases.delete(lease);
  void window.api.orchestration.unwatch(lease).catch(() => undefined);
}
