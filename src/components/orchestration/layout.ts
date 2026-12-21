import { columnOf, ROW_H, type GNode, type Tree } from './graph';
import type { Point } from './curve';

export const PAD = 16;
export const TOP_Y = 72;
/** The narrowest a column gets: past this the graph scrolls sideways rather than squeezing its words away. */
export const MIN_COLUMN = 160;
const LAST_SHARE = 0.34;
export const TRAY_ROW = 22;

export interface Tray {
  width: number;
  cols: number;
  shown: number;
  height: number;
}

export interface Layout {
  spots: Map<string, Point>;
  col: Map<string, number>;
  trays: Map<string, Tray>;
  roomOf: Map<string, number>;
  maxDepth: number;
  gapX: number;
  inner: number;
  width: number;
  height: number;
}

export function layout(t: Tree, panelWidth: number, panelHeight: number, trayFull: ReadonlySet<string>): Layout {
  const memo = new Map<string, number>();
  const colOf = (n: GNode) => columnOf(t, n, memo);
  const deepest = Math.max(1, ...[...t.nodes.values()].filter((n) => n.kind !== 'you').map(colOf));
  const W = Math.max(panelWidth - 2 * PAD, Math.ceil((40 + (deepest - 1) * MIN_COLUMN) / (1 - LAST_SHARE)));
  const spot = new Map<string, number>();
  const trays = new Map<string, Tray>();
  const rank: Partial<Record<GNode['kind'], number>> = { main: 0, machine: 0, auto: 1, project: 0, task: 0 };
  const roots = t.root.children
    .map((n, i) => [n, i] as const)
    .sort((a, b) => colOf(a[0]) - colOf(b[0]) || (rank[a[0].kind] ?? 9) - (rank[b[0].kind] ?? 9) || a[1] - b[1])
    .map((x) => x[0]);
  const floor: number[] = [];
  const height = (n: GNode) => trays.get(n.id)?.height ?? 0;
  const take = (n: GNode, y: number) => {
    spot.set(n.id, y);
    const c = colOf(n);
    floor[c] = Math.max(floor[c] ?? -Infinity, y + height(n));
  };
  const lastRoom = Math.min(300, W * LAST_SHARE);
  const gapX = Math.min(300, (W - 40 - lastRoom) / Math.max(1, deepest - 1));
  const x0 = Math.max(40, (W - ((deepest - 1) * gapX + lastRoom)) / 2 + 13);

  for (const n of t.nodes.values()) {
    if (!n.tray) continue;
    const tx = x0 + (colOf(n) - 1) * gapX;
    const width = Math.max(220, Math.min(640, W - tx + 8));
    const cols = Math.max(1, Math.floor((width - 28) / 200));
    const limit = trayFull.has(n.id) ? Infinity : cols * 5;
    const shown = n.inside.length > limit ? limit - 1 : n.inside.length;
    trays.set(n.id, {
      width,
      cols,
      shown,
      height: 26 + Math.ceil((shown + (shown < n.inside.length ? 1 : 0)) / cols) * TRAY_ROW + 4,
    });
  }

  const next = (c: number) => (floor[c] == null ? TOP_Y : floor[c] + ROW_H);
  const placeAll = (n: GNode): string[] => {
    if (n.tray) {
      let y = TOP_Y;
      for (let k = colOf(n); k <= deepest; k++) y = Math.max(y, next(k) + 12);
      spot.set(n.id, y);
      for (let k = colOf(n); k <= deepest; k++) floor[k] = Math.max(floor[k] ?? -Infinity, y + height(n) + 10);
      return [n.id];
    }
    const c = colOf(n);
    const right = n.children.filter((k) => colOf(k) > c);
    const same = n.children.filter((k) => colOf(k) <= c);
    const mine: string[] = [];
    for (const k of right) mine.push(...placeAll(k));
    const least = next(c) + (right.length && floor[c] != null ? 30 : 0);
    let y = least;
    if (right.length) {
      const mid = right.reduce((s, k) => s + (spot.get(k.id) ?? 0), 0) / right.length;
      if (mid >= least) y = mid;
      else for (const id of mine) take(t.nodes.get(id) as GNode, (spot.get(id) ?? 0) + (least - mid));
    }
    take(n, y);
    const all = [n.id, ...mine];
    for (const k of same) all.push(...placeAll(k));
    return all;
  };
  roots.forEach(placeAll);

  for (const n of t.nodes.values()) {
    if (n.kind !== 'sub' || !n.parent || !spot.has(n.parent)) continue;
    const par = spot.get(n.parent) as number;
    const c = colOf(n);
    const here = spot.get(n.id) as number;
    const others = [...t.nodes.values()]
      .filter((m) => m !== n && m.kind !== 'you' && spot.has(m.id) && colOf(m) === c)
      .map((m) => ({ y: spot.get(m.id) as number, up: m.children.length > 0 }));
    const free = (y: number) =>
      y >= TOP_Y && others.every((o) => (y < o.y ? o.y - y >= ROW_H + (o.up ? 30 : 0) : y - o.y >= ROW_H));
    let best: number | null = null;
    for (let k = 0; k < 60 && best == null; k++) {
      for (const y of [par - (k * ROW_H) / 4, par + (k * ROW_H) / 4]) {
        if (free(y)) {
          best = y;
          break;
        }
      }
    }
    if (best != null && Math.abs(best - par) < Math.abs(here - par)) {
      spot.set(n.id, best);
      floor[c] = Math.max(floor[c] ?? -Infinity, best);
    }
  }

  const bottom = Math.max(TOP_Y, ...floor.filter((v) => v != null));
  const drawn = bottom + ROW_H;
  const shift = Math.max(0, (Math.max(drawn, panelHeight - 10) - drawn) / 2 - 10);
  const spots = new Map<string, Point>();
  const col = new Map<string, number>();
  const roomOf = new Map<string, number>();
  for (const n of t.nodes.values()) {
    if (n.kind === 'you') continue;
    const c = colOf(n);
    col.set(n.id, c);
    const inGroup = t.nodes.get(n.parent ?? '')?.kind === 'group';
    spots.set(n.id, { x: PAD + x0 + (c - 1) * gapX + (inGroup ? 30 : 0), y: (spot.get(n.id) ?? TOP_Y) + shift });
    if (c < deepest) roomOf.set(n.id, gapX - 76);
  }
  return {
    spots,
    col,
    trays,
    roomOf,
    maxDepth: deepest,
    gapX,
    inner: W,
    width: W + 2 * PAD,
    height: Math.max(panelHeight, drawn + shift + 20),
  };
}
