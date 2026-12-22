export interface Point {
  x: number;
  y: number;
}

/**
 * A cubic from `c[0..1]` to `c[6..7]`, led by a straight trunk from `from` along `c[1]` when `from` is set, and
 * followed by a level run along `c[7]` to `to` when `to` is set.
 */
export interface Curve {
  c: [number, number, number, number, number, number, number, number];
  from: number | null;
  to: number | null;
}

const TRUNK = 0.55;

/**
 * Out of `a`'s right side into `b`'s left: a straight trunk for most of the gap, shared by
 * every sibling, then the turn. Within one column it is a bracket down the left side.
 *
 * A line reaching past the next of `columns` turns inside the first gap and runs level along `b`'s row, which the
 * layout keeps clear in the columns between.
 */
export function curve(a: Point, b: Point, ra: number, rb: number, columns: readonly number[] = []): Curve {
  if (Math.abs(b.x - a.x) < 1)
    return { c: [a.x - ra, a.y, a.x - ra - 30, a.y, b.x - rb - 30, b.y, b.x - rb, b.y], from: null, to: null };
  const next = columns.find((x) => x > a.x + 40);
  const far = next != null && b.x > next + 40;
  const x1 = a.x + ra;
  const x2 = (far ? next : b.x) - rb;
  const xt = x1 + (x2 - x1) * TRUNK;
  const xs = xt + (x2 - xt) * 0.5;
  return { c: [xt, a.y, xs, a.y, xs, b.y, x2, b.y], from: x1, to: far ? b.x - rb : null };
}

export function along(q: Curve, u: number): [number, number] {
  const c = q.c;
  const trunk = q.from != null ? c[0] - q.from : 0;
  const tail = q.to != null ? q.to - c[6] : 0;
  if (trunk || tail) {
    const all = trunk + Math.hypot(c[6] - c[0], c[7] - c[1]) * 1.1 + tail;
    const f = trunk / all;
    const g = tail / all;
    if (trunk && u <= f) return [(q.from as number) + trunk * (u / f), c[1]];
    if (tail && u >= 1 - g) return [c[6] + tail * ((u - (1 - g)) / g), c[7]];
    u = (u - f) / (1 - f - g);
  }
  const m = 1 - u;
  return [
    m * m * m * c[0] + 3 * m * m * u * c[2] + 3 * m * u * u * c[4] + u * u * u * c[6],
    m * m * m * c[1] + 3 * m * m * u * c[3] + 3 * m * u * u * c[5] + u * u * u * c[7],
  ];
}

export function curveLength(q: Curve): number {
  return Math.hypot((q.to ?? q.c[6]) - (q.from ?? q.c[0]), q.c[7] - q.c[1]) * 1.15;
}

export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number): void;
}

export function trace(sink: PathSink, q: Curve): void {
  const c = q.c;
  if (q.from != null) {
    sink.moveTo(q.from, c[1]);
    sink.lineTo(c[0], c[1]);
  } else sink.moveTo(c[0], c[1]);
  sink.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]);
  if (q.to != null) sink.lineTo(q.to, c[7]);
}
