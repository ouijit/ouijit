import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useAppStore } from '../../stores/appStore';
import {
  DEFAULT_VIEW,
  holdLease,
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
import { NodeMark } from './NodeMark';
import { OverviewCard, type CardAt } from './OverviewCard';
import { hasCard } from './cards/NodeCard';
import { openNode } from './cards/open';

const REST = 500;
const REST_AGAIN = 150;
const AGAIN_WITHIN = 400;
const PRESS_HOLD = 600;
const LEAVE_GRACE = 250;
const CULL = 160;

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

const markTransform = (p: Point) =>
  `translate(${(p.x - 8).toFixed(2)}px, ${(p.y - 8).toFixed(2)}px) scale(${MARK_SCALE})`;

interface Scene {
  tree: Tree | null;
  layout: Layout | null;
  place: Map<string, Point>;
  booted: boolean;
  dirty: boolean;
  hits: Hit[];
  cache: PathCache | null;
  colors: Colors | null;
  mouse: Point | null;
  unreachable: Set<string>;
  marks: Map<string, HTMLElement>;
  ctx: CanvasRenderingContext2D | null | undefined;
}

function unreachableHosts(snapshot: OrchestrationSnapshot | null): Set<string> {
  return new Set((snapshot?.parts ?? []).filter((p) => p.state === 'unreachable').map((p) => p.host));
}

export function OverviewPanel({ panelId }: { panelId: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useBoxSize(outer);
  const showing = useShowing(outer);
  const clock = useMinuteClock();
  const snapshot = useOrchestrationStore((s) => s.snapshot);
  const server = useOrchestrationStore((s) => s.server);
  const view: PanelView = useOrchestrationStore((s) => s.views[panelId] ?? DEFAULT_VIEW);
  const setView = useOrchestrationStore((s) => s.setView);
  const projects = useAppStore((s) => s.projects);
  const [scroll, setScroll] = useState(() => viewOf(panelId).scroll);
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

  const { folds, spreads, trayFull } = view;
  const tree = useMemo(
    () => (snapshot && size.h ? buildTree(snapshot, { folds, spreads, trayFull }, size.h * 0.75, clock, names) : null),
    [snapshot, folds, spreads, trayFull, size.h, names, clock],
  );
  const lay = useMemo(
    () => (tree ? computeLayout(tree, size.w, size.h, new Set(trayFull), measureWords) : null),
    [tree, size.w, size.h, trayFull],
  );

  const sceneRef = useRef<Scene>({
    tree: null,
    layout: null,
    place: new Map(),
    booted: false,
    dirty: true,
    hits: [],
    cache: null,
    colors: null,
    mouse: null,
    unreachable: new Set(),
    marks: new Map(),
    ctx: undefined,
  });
  const scene = sceneRef.current;
  scene.tree = tree;
  scene.layout = lay;
  scene.unreachable = unreachableHosts(snapshot);

  useLayoutEffect(() => {
    scene.dirty = true;
    wake();
  }, [scene, lay, size]);

  const draw = useCallback((t: number): boolean => {
    const s = sceneRef.current;
    const { tree: tr, layout: ly } = s;
    const el = canvas.current;
    const box = scroller.current;
    if (!tr || !ly || !el || !box || !ground.current) return false;
    let moving = false;
    for (const [id, target] of ly.spots) {
      const p = s.place.get(id);
      if (!p) {
        const parent = s.booted ? s.place.get(tr.nodes.get(id)?.parent ?? '') : undefined;
        s.place.set(id, { x: parent ? parent.x : target.x, y: parent ? parent.y : target.y });
        if (parent) moving = true;
        continue;
      }
      const dx = target.x - p.x;
      const dy = target.y - p.y;
      if (Math.abs(dx) < 0.3 && Math.abs(dy) < 0.3) {
        p.x = target.x;
        p.y = target.y;
      } else {
        p.x += dx * 0.14;
        p.y += dy * 0.14;
        moving = true;
      }
    }
    for (const id of [...s.place.keys()]) if (!ly.spots.has(id)) s.place.delete(id);
    s.booted = true;
    const frameView = { x: box.scrollLeft, y: box.scrollTop, w: box.clientWidth, h: box.clientHeight };
    const packets = useOrchestrationStore.getState().packets;
    const live = animates({ tree: tr, place: s.place, view: frameView });
    const flying = packets.some((p) => t - p.t0 < PACKET_LIFE);
    if (!s.dirty && !moving && !live && !flying) return false;
    s.dirty = false;
    if (s.ctx === undefined) s.ctx = el.getContext('2d');
    const ctx = s.ctx ?? blindContext();
    if (!s.colors) s.colors = readColors(ground.current, s.ctx);
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(frameView.w * dpr);
    const ch = Math.round(frameView.h * dpr);
    if (el.width !== cw || el.height !== ch) {
      el.width = cw;
      el.height = ch;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const result = drawFrame(
      {
        ctx,
        tree: tr,
        layout: ly,
        place: s.place,
        colors: s.colors,
        t,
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
    for (const [id, mark] of s.marks) {
      const p = s.place.get(id);
      if (p) mark.style.transform = markTransform(p);
    }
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

  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const saved = viewOf(panelId).scroll;
    box.scrollLeft = saved.x;
    box.scrollTop = saved.y;
  }, [panelId]);

  const onScroll = () => {
    const box = scroller.current;
    if (!box) return;
    const next = { x: box.scrollLeft, y: box.scrollTop };
    setScroll(next);
    useOrchestrationStore.getState().setView(panelId, { scroll: next });
    scene.dirty = true;
    wake();
  };

  const visible = useMemo(() => {
    if (!tree || !lay) return [];
    const out: GNode[] = [];
    for (const n of tree.nodes.values()) {
      if (n.kind === 'you') continue;
      const p = lay.spots.get(n.id);
      const tall = lay.trays.get(n.id)?.height ?? 0;
      if (!p || p.y + tall < scroll.y - CULL || p.y > scroll.y + size.h + CULL) continue;
      if (p.x < scroll.x - lay.widest - CULL || p.x > scroll.x + size.w + CULL) continue;
      out.push(n);
    }
    return out;
  }, [tree, lay, scroll, size]);

  const hover = useRef({
    on: null as string | null,
    timer: 0 as ReturnType<typeof setTimeout> | 0,
    seen: -Infinity,
    leave: 0 as ReturnType<typeof setTimeout> | 0,
  });

  const clientBox = (hit: Pick<Hit, 'x' | 'y' | 'w' | 'h'>) => {
    const box = scroller.current?.getBoundingClientRect();
    const sx = scroller.current?.scrollLeft ?? 0;
    const sy = scroller.current?.scrollTop ?? 0;
    return { x: (box?.left ?? 0) + hit.x - sx, y: (box?.top ?? 0) + hit.y - sy, w: hit.w, h: hit.h };
  };

  const ownBox = (n: GNode): Pick<Hit, 'x' | 'y' | 'w' | 'h'> => {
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
    setCard((c) => {
      if (c) hover.current.seen = performance.now();
      return null;
    });
  }, []);

  const rest = (key: string | null, node: GNode | null, at: Pick<Hit, 'x' | 'y' | 'w' | 'h'> | null, extra = 0) => {
    const h = hover.current;
    if (key === h.on && !extra) {
      if (key) clearTimeout(h.leave);
      return;
    }
    h.on = key;
    clearTimeout(h.timer);
    if (!key || !node || !at) {
      clearTimeout(h.leave);
      h.leave = setTimeout(hideCard, LEAVE_GRACE);
      return;
    }
    clearTimeout(h.leave);
    const again = card != null || performance.now() - h.seen < AGAIN_WITHIN;
    if (card && card.node.id !== key) setCard(null);
    h.timer = setTimeout(
      () => {
        const box = clientBox(at);
        setCard({ node, anchor: box, clearance: node.children.length ? 44 : 6 });
      },
      (again ? REST_AGAIN : REST) + extra,
    );
  };

  const pointAt = (clientX: number, clientY: number): Point | null => {
    const box = scroller.current;
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { x: clientX - r.left + box.scrollLeft, y: clientY - r.top + box.scrollTop };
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
      if (m.x >= h.x && m.x <= h.x + h.w && m.y >= h.y && m.y <= h.y + h.h) return h;
    }
    return null;
  };

  const foldable = (hit: Hit | null) =>
    !!hit?.own && !!hit.node && tree?.nodes.has(hit.node.id) && (hit.node.folded > 0 || hit.node.children.length > 0);

  const onPointerMove = (e: React.PointerEvent) => {
    const m = pointAt(e.clientX, e.clientY);
    scene.mouse = m;
    scene.dirty = true;
    wake();
    const hit = hitAt(e.target, m);
    setCursor(foldable(hit) || !!hit?.more);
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
    if (hit.more) {
      setView(panelId, { trayFull: [...viewOf(panelId).trayFull, hit.more] });
      return;
    }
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
        className="absolute inset-0 overflow-auto"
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
          style={{ width: lay?.width ?? '100%', height: lay?.height ?? '100%' }}
        >
          <canvas ref={canvas} className="sticky left-0 top-0 block" style={{ width: size.w, height: size.h }} />
          <div className="absolute inset-0 overflow-hidden pointer-events-none">
            {visible.map((n) => (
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
                  if (p && !el.style.transform) el.style.transform = markTransform(p);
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
          onLeave={() => {
            hover.current.on = null;
            hover.current.leave = setTimeout(hideCard, LEAVE_GRACE);
          }}
        />
      )}
    </div>
  );
}
