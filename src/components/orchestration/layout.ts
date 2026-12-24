import { columnOf, failing, resolve, ROW_H, waiting, wordsAbove, type GNode, type Tree } from './graph';
import type { Point } from './curve';

export const PAD = 16;
export const TOP_Y = 72;
export const TRAY_ROW = 22;
/** Each column but the last keeps this much past its words for its lines to fan in. */
export const FAN = 112;
const WORDS = { min: 70, max: 280, grown: 520 };
/** The narrowest a column is squeezed to, its fan included; past this the graph scrolls sideways. */
export const SQUEEZED = { column: 150, last: 120 };

/** How wide `text` is drawn at 13 px in this weight. */
export type Measure = (text: string, weight: 400 | 600) => number;

export interface Tray {
  width: number;
  cols: number;
  height: number;
  /** Set when the group holds more than its columns list in `TRAY_ROWS` rows. */
  big: BigTray | null;
}

/** A group too big to list: how it divides, the few that want the user, and what the working ones last did. */
export interface BigTray {
  waiting: number;
  failing: number;
  working: number;
  idle: number;
  calls: GNode[];
  /** Newest first. */
  feed: GNode[];
  /** Idle ones filling the rows left, most recently active first, any never active last. */
  quiet: GNode[];
}

const BIG_ROWS = 6;
const TRAY_ROWS = 12;

function bigTray(inside: GNode[]): BigTray {
  const busy = inside.filter((m) => m.working && !waiting(m) && !failing(m));
  const w = inside.filter(waiting).length;
  const f = inside.filter(failing).length;
  const big: BigTray = {
    waiting: w,
    failing: f,
    working: busy.length,
    idle: inside.length - w - f - busy.length,
    calls: inside.filter((m) => waiting(m) || failing(m)).slice(0, BIG_ROWS),
    feed: [...busy].sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0)).slice(0, BIG_ROWS),
    quiet: [],
  };
  const left = BIG_ROWS * 2 - big.calls.length - big.feed.length;
  big.quiet = inside
    .filter((m) => !waiting(m) && !failing(m) && !busy.includes(m))
    .sort((a, b) => (b.activeAt ?? -Infinity) - (a.activeAt ?? -Infinity))
    .slice(0, left);
  return big;
}

export interface Layout {
  spots: Map<string, Point>;
  col: Map<string, number>;
  trays: Map<string, Tray>;
  maxDepth: number;
  /** Each column's x, by column number from 1. */
  columns: number[];
  /** The widest column, fan included. */
  widest: number;
  inner: number;
  width: number;
  height: number;
}

/**
 * Columns as wide as their widest node's words, each but the last with room for its lines to fan in. Too wide for
 * `W`, every column gives up a share; with room to spare, names that were capped get it first, then every gap a
 * little, and the rest is margin either side.
 */
export function columnWidths(t: Tree, colOf: (n: GNode) => number, deepest: number, W: number, measure: Measure) {
  const want = Array<number>(deepest + 1).fill(0);
  for (const n of t.nodes.values()) {
    if (n.kind === 'you') continue;
    const c = colOf(n);
    const words = Math.max(measure(n.label, 600), Math.min(200, measure(n.status, 400)));
    want[c] = Math.max(want[c], n.tray ? 240 : wordsAbove(n) ? words - 13 : words + 38 + (n.folded ? 44 : 0));
  }
  const fan = (c: number) => (c < deepest ? FAN : 0);
  const width = want.map((w, c) => (c ? Math.max(WORDS.min, Math.min(w, WORDS.max)) + fan(c) : 0));
  const total = () => width.reduce((a, b) => a + b, 0);
  const room = W - 70;
  if (total() > room) {
    const k = room / total();
    for (let c = 1; c <= deepest; c++) width[c] = Math.max(c < deepest ? SQUEEZED.column : SQUEEZED.last, width[c] * k);
  } else {
    let spare = room - total();
    const capped = want.map((w, c) => (c ? Math.max(0, Math.min(w, WORDS.grown) - WORDS.max) : 0));
    const asked = capped.reduce((a, b) => a + b, 0);
    if (asked > 0) {
      const k = Math.min(1, spare / asked);
      for (let c = 1; c <= deepest; c++) width[c] += capped[c] * k;
      spare -= asked * k;
    }
    const ease = Math.min(70, spare / Math.max(1, deepest - 1));
    for (let c = 1; c < deepest; c++) width[c] += ease;
  }
  const xs = [0, Math.max(40, (W - total()) / 2 + 13)];
  for (let c = 1; c < deepest; c++) xs[c + 1] = xs[c] + width[c];
  return { xs, width };
}

const isSubagents = (n: GNode) => n.kind === 'sub' || (n.kind === 'group' && n.as === 'sub');

export function layout(t: Tree, panelWidth: number, panelHeight: number, measure: Measure): Layout {
  const memo = new Map<string, number>();
  const colOf = (n: GNode) => columnOf(t, n, memo);
  const deepest = Math.max(1, ...[...t.nodes.values()].filter((n) => n.kind !== 'you').map(colOf));
  const fits = Math.max(0, panelWidth - 2 * PAD);
  const { xs, width } = columnWidths(t, colOf, deepest, fits, measure);
  const W = Math.max(fits, Math.ceil(xs[deepest] + width[deepest] + 30));
  const spot = new Map<string, number>();
  const trays = new Map<string, Tray>();
  const rank: Partial<Record<GNode['kind'], number>> = { main: 0, machine: 0, auto: 1, project: 0, task: 0 };
  const roots = t.root.children
    .map((n, i) => [n, i] as const)
    .sort((a, b) => colOf(a[0]) - colOf(b[0]) || (rank[a[0].kind] ?? 9) - (rank[b[0].kind] ?? 9) || a[1] - b[1])
    .map((x) => x[0]);
  const floor: number[] = [];
  const height = (n: GNode) => trays.get(n.id)?.height ?? 0;
  const crosses = new Map<string, number[]>();
  const take = (n: GNode, y: number) => {
    spot.set(n.id, y);
    const c = colOf(n);
    floor[c] = Math.max(floor[c] ?? -Infinity, y + height(n));
    for (const j of crosses.get(n.id) ?? []) floor[j] = Math.max(floor[j] ?? -Infinity, y);
  };
  for (const n of t.nodes.values()) {
    if (!n.tray) continue;
    const tx = xs[colOf(n)];
    const width = Math.max(220, Math.min(640, W - tx + 8));
    const cols = Math.max(1, Math.floor((width - 28) / 200));
    const big = n.inside.length > cols * TRAY_ROWS ? bigTray(n.inside) : null;
    const rows = big
      ? 16 + (big.calls.length + big.feed.length + big.quiet.length) * TRAY_ROW + (big.calls.length ? 6 : 0)
      : Math.ceil(n.inside.length / cols) * TRAY_ROW;
    trays.set(n.id, { width, cols, big, height: 26 + rows + 4 });
  }

  const next = (c: number) => (floor[c] == null ? TOP_Y : floor[c] + ROW_H);
  const railTo = new Set([...t.nodes.values()].flatMap((m) => (m.loops ? [m.loops] : [])));
  // A stack among a node's rows is one block, its pull requests by distance from main, nearest at the bottom, and a row
  // standing for its pull request whether that is shown or folded inside it. Each pull request's own branch keeps
  // together, the shortest next to its base. Blocks go stacks first, then single pull requests, then rows with none,
  // then subagents, which stay below their owner's row; one built on something already placed above goes first, and one
  // built on or built on by something still to come below goes last, so the bracket between them has nothing of this
  // node's to cross.
  const stacked = (rows: GNode[]): GNode[] => {
    const own = (list: GNode[]) =>
      list.find((g) => g.kind === 'pr' && g.ref.kind === 'pr' && g.ref.owned) ?? list.find((g) => g.kind === 'pr');
    const prOf = (k: GNode) => (k.kind === 'pr' ? k : (own(k.children) ?? (k.folded ? own(k.inside) : undefined)));
    const rowOf = new Map<string, GNode>();
    for (const k of rows) {
      const pr = prOf(k);
      if (pr && !rowOf.has(pr.id)) rowOf.set(pr.id, k);
    }
    const under = (k: GNode) => {
      const on = prOf(k)?.stackOn;
      const row = on ? rowOf.get(on) : undefined;
      return row && row !== k ? row : undefined;
    };
    /** -1 when something placed above builds on the row's pull request, 1 when something still to come does. */
    const toward = (k: GNode) => {
      const pr = prOf(k);
      if (!pr) return 0;
      const inside = (o: GNode): boolean => {
        for (let at = o.parent; at; at = t.nodes.get(at)?.parent ?? null) if (at === k.id) return true;
        return false;
      };
      const builders = [...t.nodes.values()].filter((o) => o.stackOn === pr.id && !rowOf.has(o.id) && !inside(o));
      return builders.some((o) => spot.has(o.id)) ? -1 : builders.length ? 1 : 0;
    };
    const blocks = new Map<string, GNode[]>();
    for (const k of rows) {
      let root = k;
      for (let i = 0; i < rows.length && under(root); i++) root = under(root) as GNode;
      blocks.set(root.id, [...(blocks.get(root.id) ?? []), k]);
    }
    const side = (block: GNode[]) => {
      const prs = block.map(prOf).filter((k) => k != null);
      if (prs.some((k) => k.stackOn && !rowOf.has(k.stackOn) && spot.has(k.stackOn))) return -1;
      if (prs.some((k) => k.stackOn && !rowOf.has(k.stackOn) && t.nodes.has(k.stackOn))) return 1;
      return Math.max(0, ...block.map(toward));
    };
    const kind = (block: GNode[]) => (block.length > 1 ? 0 : prOf(block[0]) ? 1 : isSubagents(block[0]) ? 3 : 2);
    // A group is as tall as all it holds, so a block with one goes after the rest, ahead of any other order: the rows
    // below are not pushed past it in the next column.
    const tall = (k: GNode): boolean => (k.kind === 'group' && !k.tray) || k.children.some(tall);
    const ordered = (block: GNode[]) => {
      const kids = (k: GNode) => block.filter((o) => under(o) === k);
      const height = (k: GNode): number => 1 + Math.max(0, ...kids(k).map(height));
      const seq: GNode[] = [];
      const visit = (k: GNode) => {
        seq.push(k);
        for (const o of kids(k).sort((a, b) => height(a) - height(b) || block.indexOf(a) - block.indexOf(b))) visit(o);
      };
      for (const k of block) if (!under(k)) visit(k);
      return [...seq.reverse(), ...block.filter((k) => !seq.includes(k))];
    };
    return [...blocks.values()]
      .map((block) => ({ block, side: side(block), kind: kind(block), tall: block.some(tall) }))
      .sort(
        (a, b) =>
          a.side - b.side || Number(a.tall) - Number(b.tall) || a.kind - b.kind || b.block.length - a.block.length,
      )
      .flatMap(({ block }) => ordered(block));
  };
  const placeAll = (n: GNode): string[] => {
    if (n.tray) {
      let y = TOP_Y;
      for (let k = colOf(n); k <= deepest; k++) y = Math.max(y, next(k) + 12);
      spot.set(n.id, y);
      for (let k = colOf(n); k <= deepest; k++) floor[k] = Math.max(floor[k] ?? -Infinity, y + height(n) + 10);
      return [n.id];
    }
    const c = colOf(n);
    const right = stacked(n.children.filter((k) => colOf(k) > c));
    const same = stacked(n.children.filter((k) => colOf(k) <= c));
    const mine: string[] = [];
    for (const k of right) mine.push(...placeAll(k));
    // A line from further back than the last column runs level through the columns between, so the node sits below
    // what they hold and keeps that row clear in them.
    const between = new Set<number>();
    for (const src of [n.parent, ...(n.also ?? [])].map((id) => id && resolve(t, id))) {
      if (src && src.kind !== 'you') for (let j = colOf(src) + 1; j < c; j++) between.add(j);
    }
    let least = next(c) + (wordsAbove(n) && floor[c] != null ? 30 : 0);
    for (const j of between) least = Math.max(least, next(j));
    crosses.set(n.id, [...between]);
    let y = least;
    const level = right.filter((k) => !crosses.get(k.id)?.includes(c));
    if (level.length) {
      // Level with its own pull request, so that line runs straight however its stack is ordered; else in the middle of
      // its children, though never below a subagent.
      const at = (k: GNode) => spot.get(k.id) ?? 0;
      const own = level.find((k) => k.kind === 'pr' && k.ref.kind === 'pr' && k.ref.owned);
      const middle = level.reduce((sum, k) => sum + at(k), 0) / level.length;
      const row = own ? at(own) : Math.min(middle, ...level.filter(isSubagents).map(at));
      if (row >= least) y = row;
      else for (const id of mine) take(t.nodes.get(id) as GNode, (spot.get(id) ?? 0) + (least - row));
    }
    take(n, y);
    if (railTo.has(n.id)) {
      // Something further along calls back to this one: the lane under all it leads to is kept for that line.
      const low = Math.max(y, ...mine.map((id) => spot.get(id) ?? y));
      for (let j = c; j <= deepest; j++) {
        if (j === c || mine.some((id) => colOf(t.nodes.get(id) as GNode) === j))
          floor[j] = Math.max(floor[j] ?? -Infinity, low + 22);
      }
    }
    const all = [n.id, ...mine];
    for (const k of same) all.push(...placeAll(k));
    return all;
  };
  roots.forEach(placeAll);

  for (const n of t.nodes.values()) {
    if (n.kind !== 'sub' || !n.parent || !spot.has(n.parent) || t.nodes.get(n.parent)?.kind === 'group') continue;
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
      for (const y of [par + (k * ROW_H) / 4]) {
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
  const indent = (n: GNode): number => {
    const parent = t.nodes.get(n.parent ?? '');
    if (!parent || parent.kind === 'you') return 0;
    if (parent.kind === 'group') return 30;
    return colOf(parent) === colOf(n) ? indent(parent) : 0;
  };
  for (const n of t.nodes.values()) {
    if (n.kind === 'you') continue;
    const c = colOf(n);
    col.set(n.id, c);
    spots.set(n.id, { x: PAD + xs[c] + indent(n), y: (spot.get(n.id) ?? TOP_Y) + shift });
  }
  return {
    spots,
    col,
    trays,
    maxDepth: deepest,
    columns: xs.map((x, c) => (c ? PAD + x : 0)),
    widest: Math.max(...width),
    inner: W,
    width: W + 2 * PAD,
    height: Math.max(panelHeight, drawn + shift + 20),
  };
}
