import { along, curve, type Curve, type Point } from './curve';
import { resolve, wordsAbove, type GNode, type Tree } from './graph';

export const radius = (n: GNode) => (n.kind === 'sub' ? 5 : 13);

/**
 * The bracket from a pull request down its column to the one it is built on, while nothing outside their stack sits
 * between them there. Where their tasks keep them apart there is none, and the card says what it is built on.
 */
export function bracket(tree: Tree, place: ReadonlyMap<string, Point>, m: GNode): Curve | null {
  const a = m.stackOn ? place.get(m.stackOn) : undefined;
  const b = place.get(m.id);
  if (!a || !b) return null;
  const stack = new Set([m.id]);
  for (const id of stack) {
    const on = tree.nodes.get(id)?.stackOn;
    if (on) stack.add(on);
    for (const k of tree.nodes.values()) if (k.stackOn === id) stack.add(k.id);
  }
  const [top, bottom] = a.y < b.y ? [a.y, b.y] : [b.y, a.y];
  for (const [id, q] of place)
    if (!stack.has(id) && Math.abs(q.x - b.x) < 1 && q.y > top + 1 && q.y < bottom - 1) return null;
  // A fork's branches each take a lane: one further out for every sibling sitting between this one and their base.
  let lane = 0;
  for (const k of tree.nodes.values()) {
    const q = k !== m && k.stackOn === m.stackOn ? place.get(k.id) : undefined;
    if (q && Math.abs(q.y - a.y) < Math.abs(b.y - a.y) && Math.sign(q.y - a.y) === Math.sign(b.y - a.y)) lane++;
  }
  const r = radius(m) + 5;
  const out = 30 + 14 * lane;
  return { c: [b.x - r, a.y, b.x - r - out, a.y, b.x - r - out, b.y, b.x - r, b.y], from: null, to: null };
}

/** Halfway along a bracket, by length, and the way along it to the end it is built on. */
export function stackMark(q: Curve): { x: number; y: number; dx: number; dy: number } {
  const N = 64;
  const pts = Array.from({ length: N + 1 }, (_, i) => along(q, i / N));
  const len = [0];
  for (let i = 1; i <= N; i++) len[i] = len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let k = 1;
  while (k < N - 1 && len[k] < len[N] / 2) k++;
  const dx = pts[k - 1][0] - pts[k + 1][0];
  const dy = pts[k - 1][1] - pts[k + 1][1];
  const d = Math.hypot(dx, dy) || 1;
  return { x: pts[k][0], y: pts[k][1], dx: dx / d, dy: dy / d };
}

/**
 * How far words starting at `x`, in the band `y0`–`y1`, can run: to the nearest thing actually in their way to the
 * right (a node, the words above a node with children, or a line crossing the band), else to `edge`.
 */
export function reach(
  tree: Tree,
  place: ReadonlyMap<string, Point>,
  n: GNode,
  x: number,
  y0: number,
  y1: number,
  edge: number,
  columns: readonly number[] = [],
  tall: ReadonlyMap<string, { height: number }> = new Map(),
): number {
  let limit = edge;
  const hit = (v: number) => {
    if (v > x && v < limit) limit = v;
  };
  const spans = (a: number, b: number) => Math.min(a, b) - 4 < y1 && Math.max(a, b) + 4 > y0;
  const cross = (q: Curve) => {
    for (let u = 0; u <= 1.001; u += 0.04) {
      const [lx, ly] = along(q, Math.min(1, u));
      if (ly > y0 - 5 && ly < y1 + 5) hit(lx - 4);
    }
  };
  for (const m of tree.nodes.values()) {
    const b = place.get(m.id);
    if (!b || m.kind === 'you') continue;
    if (m !== n) {
      const below = Math.max(14, tall.get(m.id)?.height ?? 0);
      if (b.y - (wordsAbove(m) ? radius(m) + 34 : 14) < y1 && b.y + below > y0) hit(b.x - radius(m) - 8);
    }
    const q = bracket(tree, place, m);
    if (q && spans(q.c[1], b.y)) cross(q);
    if (m === n) continue;
    const parent = m.parent ? tree.nodes.get(m.parent) : undefined;
    const from = [parent, ...(m.also ?? []).map((id) => resolve(tree, id))];
    for (const src of from) {
      if (!src || src.kind === 'you' || src.kind === 'group' || src === n) continue;
      const a = place.get(src.id);
      if (a && spans(a.y, b.y)) cross(curve(a, b, radius(src) + 5, radius(m) + 5, columns));
    }
  }
  return Math.max(60, limit - x - 6);
}
