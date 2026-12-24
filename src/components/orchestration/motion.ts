import type { Point } from './curve';
import type { Tree } from './graph';
import type { Layout } from './layout';

export interface Motion {
  place: Map<string, Point>;
  columns: number[];
  inner: number | null;
  booted: boolean;
}

export const newMotion = (): Motion => ({ place: new Map(), columns: [], inner: null, booted: false });

const RATE = 0.14;

const glide = (from: number, to: number): [number, boolean] =>
  Math.abs(to - from) < 0.3 ? [to, false] : [from + (to - from) * RATE, true];

/**
 * One frame toward `ly`, returning the layout to draw it with. Lines are shaped by where the columns are, so the
 * columns glide with the nodes: a frame drawn against the target columns while the nodes are still on their way bends
 * a line inside the wrong gap.
 */
export function step(m: Motion, tree: Tree, ly: Layout): { moving: boolean; layout: Layout } {
  let moving = false;
  for (const [id, target] of ly.spots) {
    const p = m.place.get(id);
    if (!p) {
      const parent = m.booted ? m.place.get(tree.nodes.get(id)?.parent ?? '') : undefined;
      m.place.set(id, { x: parent ? parent.x : target.x, y: parent ? parent.y : target.y });
      if (parent) moving = true;
      continue;
    }
    const [x, mx] = glide(p.x, target.x);
    const [y, my] = glide(p.y, target.y);
    p.x = x;
    p.y = y;
    if (mx || my) moving = true;
  }
  for (const id of [...m.place.keys()]) if (!ly.spots.has(id)) m.place.delete(id);
  m.columns = ly.columns.map((to, i) => {
    if (!m.booted || m.columns[i] == null) return to;
    const [x, mx] = glide(m.columns[i], to);
    if (mx) moving = true;
    return x;
  });
  const [inner, mi] = m.booted && m.inner != null ? glide(m.inner, ly.inner) : [ly.inner, false];
  if (mi) moving = true;
  m.inner = inner;
  m.booted = true;
  return { moving, layout: moving ? { ...ly, columns: m.columns, inner } : ly };
}
