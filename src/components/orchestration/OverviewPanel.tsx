import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useAppStore } from '../../stores/appStore';
import {
  DEFAULT_VIEW,
  holdLease,
  onOverviewZoom,
  PACKET_LIFE,
  releaseLease,
  useOrchestrationStore,
  viewOf,
  type PanelView,
} from '../../stores/orchestrationStore';
import { readToken, subscribeTheme } from '../../theme/themeManager';
import type { OrchestrationSnapshot } from '../../orchestration/types';
import { buildTree, type GNode, type Tree } from './graph';
import { layout as computeLayout, type Layout } from './layout';
import {
  animates,
  blindContext,
  drawFrame,
  MARK_SCALE,
  readColors,
  type Colors,
  type Hit,
  type PathCache,
} from './draw';
import { BackgroundDots } from '../chat/ChatBackground';
import type { Point } from './curve';
import { addDrawer, wake } from './ticker';
import { newMotion, step, type Motion } from './motion';
import { NodeMark } from './NodeMark';
import { OverviewCard, type CardAt } from './OverviewCard';
import { hasCard } from './cards/NodeCard';
import { openNode } from './cards/open';

const REST = 500;
const REST_AGAIN = 150;
const AGAIN_WITHIN = 400;
const PRESS_HOLD = 600;
const LEAVE_GRACE = 250;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;
const ZOOM_STEP = 1.2;

let measurer: CanvasRenderingContext2D | null | undefined;
const wordWidths = new Map<string, number>();

/** Words as the canvas draws them; without a canvas (jsdom), about 7 px a character. */
function measureWords(text: string, weight: 400 | 600): number {
  measurer ??= document.createElement('canvas').getContext('2d');
  if (!measurer) return text.length * 7;
  const family = (readToken('--font-family') || 'system-ui, -apple-system, sans-serif').replace(/\s+/g, ' ');
  const font = `${weight} 13px ${family}`;
  const key = `${font}\n${text}`;
  let w = wordWidths.get(key);
  if (w == null) {
    if (wordWidths.size > 20_000) wordWidths.clear();
    measurer.font = font;
    w = measurer.measureText(text).width;
    wordWidths.set(key, w);
  }
  return w;
}

function useBoxSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let pending = 0;
    const read = () => {
      pending = 0;
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!pending) pending = requestAnimationFrame(read);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (pending) cancelAnimationFrame(pending);
    };
  }, [ref]);
  return size;
}

/** Mounted, on screen, and in a window that is not hidden. */
function useShowing(ref: RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(false);
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) setInView(last.isIntersecting);
    });
    observer.observe(el);
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ref]);
  return inView && visible;
}

function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function describe(n: GNode): string {
  const parts = [n.label, n.status];
  if (n.folded) {
    const needs = n.items.filter((g) => g.needs).length;
    const failing = n.items.filter((g) => g.failing && !g.needs).length;
    const working = n.items.filter((g) => g.working && !g.needs && g.kind !== 'pr').length;
    parts.push(`${n.kind === 'group' ? n.inside.length : n.items.length} folded in`);
    if (working) parts.push(`${working} working`);
    if (needs) parts.push(`${needs} need${needs === 1 ? 's' : ''} you`);
    if (failing) parts.push(`${failing} failing`);
  }
  return parts.filter(Boolean).join(', ');
}

const markTransform = (p: Point, view: Point, zoom: number) =>
  `translate(${((p.x - view.x) * zoom - 8).toFixed(2)}px, ${((p.y - view.y) * zoom - 8).toFixed(2)}px) scale(${MARK_SCALE * zoom})`;

type Box = Pick<Hit, 'x' | 'y' | 'w' | 'h'>;

const within = (b: Box, p: Point) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

interface Scene extends Motion {
  tree: Tree | null;
  layout: Layout | null;
  dirty: boolean;
  hits: Hit[];
  cache: PathCache | null;
  colors: Colors | null;
  mouse: Point | null;
  unreachable: Set<string>;
  marks: Map<string, HTMLElement>;
  zoom: number;
  ctx: CanvasRenderingContext2D | null | undefined;
}

function unreachableHosts(snapshot: OrchestrationSnapshot | null): Set<string> {
  return new Set((snapshot?.parts ?? []).filter((p) => p.state === 'unreachable').map((p) => p.host));
}

export function OverviewPanel({ panelId }: { panelId: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useBoxSize(outer);
  const showing = useShowing(outer);
  const clock = useMinuteClock();
  const snapshot = useOrchestrationStore((s) => s.snapshot);
  const server = useOrchestrationStore((s) => s.server);
  const view: PanelView = useOrchestrationStore((s) => s.views[panelId] ?? DEFAULT_VIEW);
  const setView = useOrchestrationStore((s) => s.setView);
  const projects = useAppStore((s) => s.projects);
  const [card, setCard] = useState<CardAt | null>(null);
  const [cursor, setCursor] = useState(false);

  useEffect(() => {
    if (!showing) return;
    holdLease(panelId);
    return () => releaseLease(panelId);
  }, [showing, panelId]);

  const names = useCallback(
    (path: string) => projects.find((p) => p.path === path)?.name ?? path.split('/').filter(Boolean).pop() ?? 'Project',
    [projects],
  );
  const projectName = useCallback(
    (path: string | null) => (path ? (projects.find((p) => p.path === path)?.name ?? null) : null),
    [projects],
  );
  const where = useCallback(
    (host: string) => (host === 'local' ? 'This Mac' : (snapshot?.parts.find((p) => p.host === host)?.name ?? host)),
    [snapshot],
  );

  const troubled = snapshot?.parts.find((part) => part.prTrouble);
  const { folds, spreads } = view;
  const tree = useMemo(
    () => (snapshot && size.h ? buildTree(snapshot, { folds, spreads }, size.h * 0.75, clock, names) : null),
    [snapshot, folds, spreads, size.h, names, clock],
  );
  const lay = useMemo(() => (tree ? computeLayout(tree, size.w, size.h, measureWords) : null), [tree, size.w, size.h]);

  const sceneRef = useRef<Scene>({
    tree: null,
    layout: null,
    ...newMotion(),
    dirty: true,
    hits: [],
    cache: null,
    colors: null,
    mouse: null,
    unreachable: new Set(),
    marks: new Map(),
    zoom: 1,
    ctx: undefined,
  });
  const scene = sceneRef.current;
  scene.tree = tree;
  scene.layout = lay;
  scene.zoom = view.zoom;
  scene.unreachable = unreachableHosts(snapshot);

  useLayoutEffect(() => {
    scene.dirty = true;
    wake();
  }, [scene, lay, size, view.zoom]);

  const draw = useCallback((t: number): boolean => {
    const s = sceneRef.current;
    const { tree: tr, layout: ly } = s;
    const el = canvas.current;
    const box = scroller.current;
    if (!tr || !ly || !el || !box || !ground.current) return false;
    const { moving, layout: frameLayout } = step(s, tr, ly);
    const z = s.zoom;
    const frameView = { x: box.scrollLeft / z, y: box.scrollTop / z, w: box.clientWidth / z, h: box.clientHeight / z };
    for (const [id, mark] of s.marks) {
      const p = s.place.get(id);
      if (p) mark.style.transform = markTransform(p, frameView, z);
    }
    const packets = useOrchestrationStore.getState().packets;
    const live = animates({ tree: tr, place: s.place, view: frameView });
    const flying = packets.some((p) => t - p.t0 < PACKET_LIFE);
    if (!s.dirty && !moving && !live && !flying) return false;
    s.dirty = false;
    if (s.ctx === undefined) s.ctx = el.getContext('2d');
    const ctx = s.ctx ?? blindContext();
    if (!s.colors) s.colors = readColors(ground.current, s.ctx);
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(box.clientWidth * dpr);
    const ch = Math.round(box.clientHeight * dpr);
    if (el.width !== cw || el.height !== ch) {
      el.width = cw;
      el.height = ch;
    }
    const sticky = viewport.current;
    if (sticky && sticky.style.width !== `${box.clientWidth}px`) sticky.style.width = `${box.clientWidth}px`;
    if (sticky && sticky.style.height !== `${box.clientHeight}px`) sticky.style.height = `${box.clientHeight}px`;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, 0, 0);
    const result = drawFrame(
      {
        ctx,
        tree: tr,
        layout: frameLayout,
        place: s.place,
        colors: s.colors,
        t,
        now: Date.now(),
        view: frameView,
        packets,
        still: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
        mouse: s.mouse,
        unreachable: s.unreachable,
      },
      s.cache,
      ly,
      !moving,
    );
    s.hits = result.hits;
    s.cache = result.cache;
    return moving || live || result.packets;
  }, []);

  useEffect(() => {
    if (!showing) return;
    const stop = addDrawer(draw);
    const quiet = useOrchestrationStore.subscribe((s, before) => {
      if (s.packets !== before.packets) wake();
    });
    const themed = subscribeTheme(() => {
      sceneRef.current.colors = null;
      sceneRef.current.dirty = true;
      wake();
    });
    return () => {
      stop();
      quiet();
      themed();
    };
  }, [showing, draw]);

  const laidOut = lay != null;
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || !laidOut) return;
    const saved = viewOf(panelId).scroll;
    box.scrollLeft = saved.x;
    box.scrollTop = saved.y;
  }, [panelId, laidOut]);

  const anchor = useRef<{ world: Point; at: Point } | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current;
    const held = anchor.current;
    if (!box || !held) return;
    anchor.current = null;
    box.scrollLeft = held.world.x * view.zoom - held.at.x;
    box.scrollTop = held.world.y * view.zoom - held.at.y;
  }, [view.zoom]);

  const hover = useRef({
    on: null as string | null,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    seen: -Infinity,
    leave: 0 as ReturnType<typeof setTimeout> | 0,
    /**
     * Where the open card's node was when the pointer came to it, in window coordinates. Working agents reorder a
     * group's rows, resize words and move columns under a resting pointer, so leaving the node means leaving this.
     */
    held: null as Box | null,
  });

  /** To `next`, keeping what is under `at`, a point in the panel, where it is. */
  const zoomTo = useCallback(
    (next: number, at?: Point) => {
      const box = scroller.current;
      const was = viewOf(panelId).zoom;
      const z = clampZoom(next);
      if (!box || z === was) return;
      hover.current.held = null;
      const point = at ?? { x: box.clientWidth / 2, y: box.clientHeight / 2 };
      anchor.current = {
        world: { x: (box.scrollLeft + point.x) / was, y: (box.scrollTop + point.y) / was },
        at: point,
      };
      setView(panelId, { zoom: z });
    },
    [panelId, setView],
  );

  useEffect(
    () =>
      onOverviewZoom(panelId, (direction) => {
        const z = viewOf(panelId).zoom;
        zoomTo(direction === 'reset' ? 1 : direction === 'in' ? z * ZOOM_STEP : z / ZOOM_STEP);
      }),
    [panelId, zoomTo],
  );

  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    // A trackpad pinch arrives as a wheel with Control held, so it and Command or Control with the wheel are one gesture.
    const onWheel = (e: WheelEvent) => {
      hover.current.held = null;
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = box.getBoundingClientRect();
      const step = Math.max(-25, Math.min(25, e.deltaY));
      zoomTo(viewOf(panelId).zoom * Math.exp(-step * 0.01), { x: e.clientX - r.left, y: e.clientY - r.top });
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [panelId, zoomTo]);

  const onScroll = () => {
    const box = scroller.current;
    if (!box) return;
    useOrchestrationStore.getState().setView(panelId, { scroll: { x: box.scrollLeft, y: box.scrollTop } });
    scene.dirty = true;
    wake();
  };

  const marked = useMemo(() => (tree ? [...tree.nodes.values()].filter((n) => n.kind !== 'you') : []), [tree]);

  const clientBox = (hit: Box) => {
    const box = scroller.current?.getBoundingClientRect();
    const sx = scroller.current?.scrollLeft ?? 0;
    const sy = scroller.current?.scrollTop ?? 0;
    const z = scene.zoom;
    return { x: (box?.left ?? 0) + hit.x * z - sx, y: (box?.top ?? 0) + hit.y * z - sy, w: hit.w * z, h: hit.h * z };
  };

  const ownBox = (n: GNode): Box => {
    const own = scene.hits.filter((h) => h.own && h.node === n);
    const p = scene.place.get(n.id) ?? lay?.spots.get(n.id) ?? { x: 0, y: 0 };
    if (!own.length) return { x: p.x - 19, y: p.y - 19, w: 38, h: 38 };
    const x = Math.min(...own.map((h) => h.x));
    const y = Math.min(...own.map((h) => h.y));
    return { x, y, w: Math.max(...own.map((h) => h.x + h.w)) - x, h: Math.max(...own.map((h) => h.y + h.h)) - y };
  };

  const hideCard = useCallback(() => {
    clearTimeout(hover.current.timer);
    clearTimeout(hover.current.leave);
    hover.current.held = null;
    setCard((c) => {
      if (c) hover.current.seen = performance.now();
      return null;
    });
  }, []);

  const stay = (id: string) => {
    hover.current.on = id;
    clearTimeout(hover.current.timer);
    clearTimeout(hover.current.leave);
  };

  const rest = (key: string | null, node: GNode | null, at: Hit | null, extra = 0) => {
    const h = hover.current;
    const area = node && at && (at.own ? ownBox(node) : at);
    if (area && !extra && card?.node.id === key) {
      h.held = clientBox(area);
      stay(card.node.id);
      return;
    }
    if (key === h.on && !extra) return;
    h.on = key;
    clearTimeout(h.timer);
    clearTimeout(h.leave);
    if (!node || !at || !area) {
      h.leave = setTimeout(hideCard, LEAVE_GRACE);
      return;
    }
    const again = card != null || performance.now() - h.seen < AGAIN_WITHIN;
    if (card && card.node.id !== key) {
      h.held = null;
      setCard(null);
    }
    h.timer = setTimeout(
      () => {
        h.held = clientBox(area);
        setCard({ node, anchor: clientBox(at), clearance: node.children.length ? 44 : 6 });
      },
      (again ? REST_AGAIN : REST) + extra,
    );
  };

  const onHeld = (e: React.PointerEvent) =>
    hover.current.held != null && within(hover.current.held, { x: e.clientX, y: e.clientY });

  const pointAt = (clientX: number, clientY: number): Point | null => {
    const box = scroller.current;
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { x: (clientX - r.left + box.scrollLeft) / scene.zoom, y: (clientY - r.top + box.scrollTop) / scene.zoom };
  };

  const hitAt = (target: EventTarget | null, m: Point | null): Hit | null => {
    const mark = target instanceof Element ? target.closest<HTMLElement>('[data-node]') : null;
    const id = mark?.dataset.node;
    if (id && tree?.nodes.has(id)) {
      const n = tree.nodes.get(id) as GNode;
      return { ...ownBox(n), node: n, own: true };
    }
    if (!m) return null;
    for (let i = scene.hits.length - 1; i >= 0; i--) {
      const h = scene.hits[i];
      if (within(h, m)) return h;
    }
    return null;
  };

  const foldable = (hit: Hit | null) =>
    !!hit?.own && !!hit.node && !!tree?.nodes.has(hit.node.id) && (hit.node.folded > 0 || hit.node.children.length > 0);

  const onPointerMove = (e: React.PointerEvent) => {
    const m = pointAt(e.clientX, e.clientY);
    scene.mouse = m;
    scene.dirty = true;
    wake();
    const hit = hitAt(e.target, m);
    setCursor(foldable(hit));
    if (card && onHeld(e)) {
      stay(card.node.id);
      return;
    }
    const node = hit?.node && hasCard(hit.node) ? hit.node : null;
    rest(node?.id ?? null, node, hit);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    hideCard();
    const hit = hitAt(e.target, pointAt(e.clientX, e.clientY));
    const node = hit?.node && hasCard(hit.node) ? hit.node : null;
    hover.current.on = null;
    rest(node?.id ?? null, node, hit, PRESS_HOLD);
  };

  const spread = useCallback(
    (group: GNode) => {
      const now = viewOf(panelId).spreads;
      setView(panelId, { spreads: now.includes(group.id) ? now.filter((id) => id !== group.id) : [...now, group.id] });
    },
    [panelId, setView],
  );

  const onClick = (e: React.MouseEvent) => {
    const hit = hitAt(e.target, pointAt(e.clientX, e.clientY));
    if (!hit) return;
    if (!foldable(hit) || !hit.node) return;
    const n = hit.node;
    hideCard();
    if (n.kind === 'group') spread(n);
    else setView(panelId, { folds: { ...viewOf(panelId).folds, [n.id]: !n.folded } });
  };

  const onPointerLeave = () => {
    scene.mouse = null;
    scene.dirty = true;
    wake();
    rest(null, null, null);
  };

  useEffect(() => hideCard, [hideCard]);

  return (
    <div ref={outer} className="relative h-full w-full overflow-hidden" data-overview-panel={panelId}>
      <div
        ref={scroller}
        tabIndex={-1}
        className="absolute inset-0 overflow-auto outline-none"
        onScroll={onScroll}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerDown}
        onPointerLeave={onPointerLeave}
        onClick={onClick}
        style={{ cursor: cursor ? 'pointer' : undefined }}
      >
        <div
          ref={ground}
          className="overview-ground relative"
          style={{
            width: lay ? lay.width * view.zoom : '100%',
            height: lay ? lay.height * view.zoom : '100%',
            minWidth: '100%',
            minHeight: '100%',
          }}
        >
          <div ref={viewport} className="sticky left-0 top-0 overflow-hidden">
            <canvas ref={canvas} className="absolute inset-0 block w-full h-full" />
            <div className="absolute inset-0 pointer-events-none">
              {marked.map((n) => (
                <span
                  key={n.id}
                  data-node={n.id}
                  role="button"
                  aria-label={describe(n)}
                  className="absolute left-0 top-0 w-4 h-4 flex items-center justify-center pointer-events-auto"
                  style={{ transformOrigin: '8px 8px' }}
                  ref={(el) => {
                    if (!el) {
                      scene.marks.delete(n.id);
                      return;
                    }
                    scene.marks.set(n.id, el);
                    const p = scene.place.get(n.id) ?? lay?.spots.get(n.id);
                    const box = scroller.current;
                    const z = scene.zoom;
                    if (p)
                      el.style.transform = markTransform(
                        p,
                        { x: (box?.scrollLeft ?? 0) / z, y: (box?.scrollTop ?? 0) / z },
                        z,
                      );
                  }}
                >
                  {n.kind === 'sub' ? (
                    <span className="flex" style={{ transform: `scale(${1 / MARK_SCALE})` }}>
                      <BackgroundDots stacked />
                    </span>
                  ) : (
                    <NodeMark node={n} />
                  )}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
      {troubled && (
        <div className="absolute left-3 right-3 bottom-2 truncate text-[12px] text-text-tertiary pointer-events-none">
          {troubled.host === 'local' ? troubled.prTrouble : `${troubled.prTrouble} on ${troubled.name}`}
        </div>
      )}
      {!snapshot && (
        <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-[13px] text-text-tertiary pointer-events-none">
          {server === 'older'
            ? 'The background server has no Overview yet. It shows here once the server updates.'
            : 'Waiting for the background server'}
        </div>
      )}
      {card && tree && (
        <OverviewCard
          at={card}
          ctx={{
            tree,
            now: Date.now(),
            projectName,
            where,
            onOpen: () => {
              hideCard();
              openNode(card.node, tree, spread);
            },
          }}
          onEnter={() => clearTimeout(hover.current.leave)}
          onLeave={(e) => {
            // The card can grow over a resting pointer and move off it again as its details load.
            if (onHeld(e)) {
              stay(card.node.id);
              return;
            }
            hover.current.on = null;
            hover.current.leave = setTimeout(hideCard, LEAVE_GRACE);
          }}
        />
      )}
    </div>
  );
}
