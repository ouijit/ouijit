import { iconMap } from '../../utils/icons';
import { readToken } from '../../theme/themeManager';
import { along, curve, curveLength, trace, type Curve, type Point } from './curve';
import { radius, reach } from './reach';
import { resolve, waiting, wordsAbove, type GNode, type Tree } from './graph';
import { PAD, type BigTray, type Layout, type Tray } from './layout';
import { PACKET_LIFE, type Packet } from '../../stores/orchestrationStore';

export interface Colors {
  ground: string;
  edge: string;
  text: string;
  text2: string;
  text3: string;
  thinking: string;
  unread: string;
  error: string;
  /** The theme's surface, faint, for the plate behind the chat a panel belongs to. */
  here: string;
  font: string;
}

export interface Hit {
  x: number;
  y: number;
  w: number;
  h: number;
  node?: GNode;
  /** The node's own mark and words, as opposed to a name in a tray. */
  own?: boolean;
}

export interface Frame {
  ctx: CanvasRenderingContext2D;
  tree: Tree;
  layout: Layout;
  place: Map<string, Point>;
  colors: Colors;
  /** `performance.now()`, for motion. */
  t: number;
  /** `Date.now()`, against a node's `activeAt`. */
  now: number;
  view: { x: number; y: number; w: number; h: number };
  packets: Packet[];
  still: boolean;
  mouse: Point | null;
  unreachable: ReadonlySet<string>;
  /** The node drawn for the chat this panel belongs to, or the folded group holding it. */
  here?: string | null;
}

export { radius };
export const MARK_SCALE = 1.625;
const PACKET_RUN = 1300;
const CULL = 160;

/** Turns any CSS color into one a canvas reports back, so its alpha can be swapped. */
function canonical(ctx: CanvasRenderingContext2D | null, color: string, fallback: string): string {
  if (!ctx || !color) return color || fallback;
  ctx.fillStyle = fallback;
  ctx.fillStyle = color;
  return String(ctx.fillStyle);
}

export function readColors(ground: HTMLElement, ctx: CanvasRenderingContext2D | null): Colors {
  const token = (name: string, fallback: string) => canonical(ctx, readToken(name), fallback);
  return {
    ground: canonical(ctx, getComputedStyle(ground).backgroundColor, '#111111'),
    edge: token('--color-border-hover', 'rgba(255,255,255,0.15)'),
    text: token('--color-text-primary', '#f5f5f7'),
    text2: token('--color-text-secondary', '#98989d'),
    text3: token('--color-text-tertiary', '#636366'),
    thinking: token('--color-status-thinking', '#da77f2'),
    unread: token('--color-status-unread', '#0a84ff'),
    error: token('--color-error', '#ff453a'),
    here: clear(token('--color-surface', '#2c2c2e'), HERE_ALPHA),
    font: (readToken('--font-family') || 'system-ui, -apple-system, sans-serif').replace(/\s+/g, ' '),
  };
}

const HERE_ALPHA = 0.35;

function clear(color: string, alpha = 0): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const v = parseInt(hex[1], 16);
    return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${alpha})`;
  }
  const rgb = /^rgba?\(([^,]+),([^,]+),([^,)]+)/.exec(color);
  return rgb ? `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${alpha})` : 'transparent';
}

const widths = new Map<string, number>();

function measure(ctx: CanvasRenderingContext2D, text: string): number {
  const key = `${ctx.font}\n${text}`;
  let w = widths.get(key);
  if (w == null) {
    if (widths.size > 20_000) widths.clear();
    w = ctx.measureText(text).width;
    widths.set(key, w);
  }
  return w;
}

/** Text with how much room it has; past that it fades to nothing rather than taking an ellipsis. */
interface Fit {
  text: string;
  max: number | null;
}

function fit(ctx: CanvasRenderingContext2D, text: string, w: number): Fit {
  if (w < 16) return { text: '', max: null };
  return { text, max: measure(ctx, text) <= w ? null : w };
}

const widthOf = (ctx: CanvasRenderingContext2D, f: Fit) => Math.min(measure(ctx, f.text), f.max ?? Infinity);

function fillFaded(ctx: CanvasRenderingContext2D, f: Fit, x: number, y: number): void {
  const ink = ctx.fillStyle;
  if (f.max == null || typeof ink !== 'string') {
    ctx.fillText(f.text, x, y);
    return;
  }
  const fade = Math.min(32, f.max * 0.5);
  const g = ctx.createLinearGradient(x + f.max - fade, 0, x + f.max, 0);
  g.addColorStop(0, ink);
  g.addColorStop(1, clear(ink));
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - 1, y - 14, f.max + 1, 28);
  ctx.clip();
  ctx.fillStyle = g;
  ctx.fillText(f.text, x, y);
  ctx.restore();
}

const glyphPaths = new Map<string, Path2D[]>();

function glyphAt(ctx: CanvasRenderingContext2D, name: string, color: string, x: number, y: number, size: number): void {
  if (typeof Path2D === 'undefined') return;
  let paths = glyphPaths.get(name);
  if (!paths) {
    paths = [...(iconMap[name] ?? '').matchAll(/ d="([^"]+)"/g)].map((m) => new Path2D(m[1]));
    glyphPaths.set(name, paths);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 256, size / 256);
  ctx.fillStyle = color;
  for (const path of paths) ctx.fill(path);
  ctx.restore();
}

/** Four squares with the unlit one travelling round, on the sidebar's 0.9 s orbit. */
function thinking(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number): void {
  const cell = 5;
  const gap = 1;
  const order = [0, 0.75, 0.25, 0.5];
  ctx.fillStyle = f.colors.thinking;
  for (let k = 0; k < 4; k++) {
    const ph = f.still ? (k === 0 ? 0 : 1) : (f.t / 900 + order[k]) % 1;
    ctx.globalAlpha = ph < 0.1 ? 0.15 : ph < 0.35 ? 0.15 + ((ph - 0.1) / 0.25) * 0.85 : 1;
    ctx.beginPath();
    ctx.roundRect(x + (k % 2 ? gap / 2 : -gap / 2 - cell), y + (k > 1 ? gap / 2 : -gap / 2 - cell), cell, cell, 1.5);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** `.background-dots` for where there is no DOM to hold `BackgroundDots`: two 4 px dots, one above the other, taking turns over 1.2 s. */
function backgroundDots(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number): void {
  ctx.fillStyle = f.colors.text2;
  for (let k = 0; k < 2; k++) {
    const u = f.still ? k * 0.5 : (f.t / 1200 + k * 0.5) % 1;
    ctx.globalAlpha = 0.6 + 0.4 * Math.cos(u * 2 * Math.PI);
    ctx.beginPath();
    ctx.roundRect(x - 2, y - 5.5 + k * 7, 4, 4, 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Waiting on the user: the app's unread dot. */
function waitDot(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number): void {
  ctx.fillStyle = f.colors.unread;
  ctx.beginPath();
  ctx.arc(x + 6, y - 0.5, 3, 0, 7);
  ctx.fill();
}

/** Failing: the crossed circle a failed check shows. */
function failMark(ctx: CanvasRenderingContext2D, f: Frame, x: number, y: number, size = 12): void {
  glyphAt(ctx, 'x-circle', f.colors.error, x, y - size / 2 - 0.5, size);
}

/** How many ticks a folded node's row draws at most; past this each one stands for several. */
const TICKS = 24;

function shimmer(ctx: CanvasRenderingContext2D, f: Frame, text: string, x: number, y: number, max: number): void {
  const full = measure(ctx, text);
  const w = Math.min(full, max);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y - 10, w, 20);
  ctx.clip();
  ctx.textAlign = 'left';
  let fill: string | CanvasGradient = f.colors.text2;
  if (!f.still) {
    const band = 90;
    const cx = x - band + ((f.t / 2600) % 1) * (Math.max(w, 160) + 2 * band);
    fill = ctx.createLinearGradient(cx - band, 0, cx + band, 0);
    fill.addColorStop(0, f.colors.text2);
    fill.addColorStop(0.5, f.colors.text);
    fill.addColorStop(1, f.colors.text2);
  }
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
  if (full > max) {
    const g = ctx.createLinearGradient(x + w - 44, 0, x + w, 0);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = g;
    ctx.fillRect(x + w - 44, y - 10, 44, 20);
  }
  ctx.restore();
}

const ease = (u: number) => (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);

function packetAlong(ctx: CanvasRenderingContext2D, f: Frame, q: Curve, e: number, forward: boolean): void {
  const len = Math.max(40, curveLength(q));
  const half = 7 / len;
  const mid = -half + (forward ? e : 1 - e) * (1 + 2 * half);
  const u0 = Math.max(0, mid - half);
  const u1 = Math.min(1, mid + half);
  if (u1 <= u0) return;
  ctx.strokeStyle = f.colors.text;
  ctx.lineWidth = 3;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let k = 0; k <= 6; k++) {
    const [x, y] = along(q, u0 + ((u1 - u0) * k) / 6);
    if (k) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.stroke();
}

export function groupRoute(
  f: Pick<Frame, 'place'>,
  parent: GNode,
  group: GNode,
  row: GNode,
): [number, number][] | null {
  const P = f.place.get(parent.id);
  const G = f.place.get(group.id);
  const Rw = f.place.get(row.id);
  if (!P || !G || !Rw) return null;
  const q = curve(P, G, radius(parent) + 5, radius(group) + 5);
  const pts: [number, number][] = [];
  for (let k = 0; k <= 20; k++) pts.push(along(q, k / 20));
  pts.push([G.x, G.y + 24], [G.x, Rw.y], [Rw.x - radius(row) - 5, Rw.y]);
  return pts;
}

function drawPackets(ctx: CanvasRenderingContext2D, f: Frame): boolean {
  const { tree } = f;
  let live = false;
  for (const d of f.packets) {
    const age = f.t - d.t0;
    if (age >= PACKET_LIFE || age < 0) continue;
    const from = resolve(tree, d.from);
    const to = resolve(tree, d.to);
    if (!from || !to || from === to || from.kind === 'you' || to.kind === 'you') continue;
    if (f.unreachable.has(from.host) || f.unreachable.has(to.host)) continue;
    const a = f.place.get(from.id);
    const b = f.place.get(to.id);
    if (!a || !b) continue;
    live = true;
    const u = age / PACKET_RUN;
    const e = ease(Math.min(1, u));
    const rowOf = (x: GNode, y: GNode) => {
      const g = x.parent ? tree.nodes.get(x.parent) : undefined;
      return g && g.kind === 'group' && g.parent === y.id ? g : null;
    };
    const via = rowOf(to, from) ?? rowOf(from, to);
    if (via) {
      if (u >= 1) continue;
      const forward = !!rowOf(to, from);
      const pts = groupRoute(f, forward ? from : to, via, forward ? to : from);
      if (!pts) continue;
      const cum = [0];
      for (let k = 1; k < pts.length; k++) {
        cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
      }
      const total = cum[cum.length - 1];
      const mid = -7 + (forward ? e : 1 - e) * (total + 14);
      if (mid > cum[20] - 4 && mid < cum[21] + 4) continue;
      const at = (dist: number): [number, number] => {
        const dd = Math.max(0, Math.min(total, dist));
        let k = 1;
        while (k < cum.length - 1 && cum[k] < dd) k++;
        const r = (dd - cum[k - 1]) / (cum[k] - cum[k - 1] || 1);
        return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * r, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * r];
      };
      ctx.strokeStyle = f.colors.text;
      ctx.lineWidth = 3;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let k = 0; k <= 6; k++) {
        const [x, y] = at(mid - 7 + (14 * k) / 6);
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
      continue;
    }
    const down = to.parent === from.id;
    const up = from.parent === to.id;
    if (down || up) {
      if (u >= 1) continue;
      const child = down ? to : from;
      const par = down ? from : to;
      packetAlong(
        ctx,
        f,
        curve(
          f.place.get(par.id) as Point,
          f.place.get(child.id) as Point,
          radius(par) + 5,
          radius(child) + 5,
          f.layout.columns,
        ),
        e,
        down,
      );
      continue;
    }
    const forward = a.x <= b.x;
    const q = curve(
      forward ? a : b,
      forward ? b : a,
      radius(forward ? from : to) + 5,
      radius(forward ? to : from) + 5,
      f.layout.columns,
    );
    const life = age / PACKET_LIFE;
    ctx.strokeStyle = f.colors.edge;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = life < 0.05 ? life / 0.05 : 1 - (life - 0.05) / 0.95;
    ctx.lineCap = 'round';
    ctx.setLineDash([0.5, 5]);
    ctx.beginPath();
    trace(ctx, q);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    if (u < 1) packetAlong(ctx, f, q, e, forward);
  }
  return live;
}

type Ink = 'plain' | 'working' | 'dashed';

function connectors(f: Frame, sink: (q: Curve, ink: Ink) => void): void {
  for (const n of f.tree.nodes.values()) {
    const b = f.place.get(n.id);
    if (!b) continue;
    const parent = n.parent ? f.tree.nodes.get(n.parent) : undefined;
    const a = parent && parent.kind !== 'you' && parent.kind !== 'group' ? f.place.get(parent.id) : undefined;
    if (parent && a) {
      const q = curve(a, b, radius(parent) + 5, radius(n) + 5, f.layout.columns);
      // The trunk is shared with the task's solid lines, so a dashed one draws only its own turn.
      if (n.dashed && !n.working) sink({ ...q, from: null }, 'dashed');
      else sink(q, n.working ? 'working' : 'plain');
    }
    for (const id of n.also ?? []) {
      const other = resolve(f.tree, id);
      const o = other && other.id !== parent?.id ? f.place.get(other.id) : undefined;
      if (other && o) sink(curve(o, b, radius(other) + 5, radius(n) + 5, f.layout.columns), 'plain');
    }
  }
}

export interface PathCache {
  key: unknown;
  plain: Path2D;
  working: Path2D;
  dashed: Path2D;
}

function buildCache(f: Frame, key: unknown): PathCache | null {
  if (typeof Path2D === 'undefined') return null;
  const cache = { key, plain: new Path2D(), working: new Path2D(), dashed: new Path2D() };
  connectors(f, (q, ink) => trace(cache[ink], q));
  stacks(f, (q) => trace(cache.dashed, q));
  return cache;
}

function stacks(f: Frame, sink: (q: Curve) => void): void {
  for (const n of f.tree.nodes.values()) {
    if (!n.stackOn) continue;
    const a = f.place.get(n.stackOn);
    const b = f.place.get(n.id);
    if (!a || !b) continue;
    sink(curve({ x: b.x, y: a.y }, b, radius(n) + 5, radius(n) + 5));
  }
}

/**
 * A call back to something earlier in its own chain: out of the caller's underside, level along a lane the layout
 * keeps clear 40 px beneath everything the earlier one leads to, and up into it with a small head, since this is the
 * one line that runs right to left. Where something sits under the caller in its own column, it steps into the gap
 * beside the column on its way down.
 */
function strokeRails(ctx: CanvasRenderingContext2D, f: Frame): void {
  for (const n of f.tree.nodes.values()) {
    const target = n.loops ? resolve(f.tree, n.loops) : undefined;
    const a = f.place.get(n.id);
    const b = target ? f.place.get(target.id) : undefined;
    if (!target || !a || !b || target === n) continue;
    let low = b.y;
    const walk = (m: GNode) => {
      const q = f.place.get(m.id);
      if (q) low = Math.max(low, q.y);
      m.children.forEach(walk);
    };
    walk(target);
    const lane = low + 40;
    const turn = 12;
    const ya = a.y + radius(n) + 6;
    const yb = b.y + radius(target) + 6;
    let blocked = false;
    for (const [id, q] of f.place)
      if (id !== n.id && Math.abs(q.x - a.x) < 22 && q.y > a.y + 4 && q.y < lane + 4) blocked = true;
    const dx = blocked ? a.x - 30 : a.x;
    ctx.beginPath();
    ctx.moveTo(a.x, ya);
    if (blocked) ctx.bezierCurveTo(a.x, ya + 16, dx, ya + 4, dx, ya + 22);
    ctx.lineTo(dx, lane - turn);
    ctx.quadraticCurveTo(dx, lane, dx - turn, lane);
    ctx.lineTo(b.x + turn, lane);
    ctx.quadraticCurveTo(b.x, lane, b.x, lane - turn);
    ctx.lineTo(b.x, yb);
    ctx.strokeStyle = n.working ? f.colors.thinking : f.colors.edge;
    ctx.globalAlpha = n.working ? 0.45 : 1;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(b.x - 4, yb + 6);
    ctx.lineTo(b.x, yb + 1);
    ctx.lineTo(b.x + 4, yb + 6);
    ctx.stroke();
  }
}

function strokeLines(ctx: CanvasRenderingContext2D, f: Frame, cache: PathCache | null): void {
  const stroke = (ink: Ink) => {
    if (cache) ctx.stroke(cache[ink]);
    else {
      ctx.beginPath();
      connectors(f, (q, of) => of === ink && trace(ctx, q));
      if (ink === 'dashed') stacks(f, (q) => trace(ctx, q));
      ctx.stroke();
    }
  };
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.strokeStyle = f.colors.edge;
  stroke('plain');
  ctx.globalAlpha = 0.45;
  ctx.strokeStyle = f.colors.thinking;
  stroke('working');
  ctx.globalAlpha = 1;
  ctx.strokeStyle = f.colors.edge;
  ctx.setLineDash([3, 5]);
  stroke('dashed');
  ctx.setLineDash([]);
}

const font = (f: Frame, weight: number, size: number) => `${weight} ${size}px ${f.colors.font}`;

function inView(f: Frame, y: number, h = 0): boolean {
  return y + h > f.view.y - CULL && y < f.view.y + f.view.h + CULL;
}

const FEED_IN = 350;

function drawBigTray(
  ctx: CanvasRenderingContext2D,
  f: Frame,
  n: GNode,
  tray: Tray,
  big: BigTray,
  p: Point,
  hits: Hit[],
): void {
  const { colors: c } = f;
  const x0 = p.x + 7;
  const rowW = tray.width - 40;
  const over = (y: number) =>
    !!f.mouse && f.mouse.x >= x0 && f.mouse.x < x0 + rowW && f.mouse.y >= y - 11 && f.mouse.y < y + 11;

  const parts = (
    [
      [big.waiting, c.unread, 1],
      [big.failing, c.error, 1],
      [big.working, c.thinking, 0.9],
      [big.idle, c.text3, 0.35],
    ] as const
  ).filter(([count]) => count > 0);
  const gap = 2;
  const unit = (Math.min(tray.width - 60, 420) - gap * (parts.length - 1)) / n.inside.length;
  let x = x0;
  const rows = big.calls.length + big.feed.length + big.quiet.length;
  for (const [count, color, alpha] of rows ? parts : []) {
    const w = Math.max(3, count * unit);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, p.y + 30, w, 3, 1.5);
    ctx.fill();
    x += w + gap;
  }
  ctx.globalAlpha = 1;

  let y = p.y + 52;
  big.calls.forEach((m, i) => {
    const ty = y + i * 22;
    const need = waiting(m);
    if (need) {
      ctx.fillStyle = c.unread;
      ctx.beginPath();
      ctx.arc(x0 + 6, ty - 0.5, 3, 0, 2 * Math.PI);
      ctx.fill();
    } else glyphAt(ctx, 'x-circle', c.error, x0, ty - 6.5, 12);
    ctx.font = font(f, 500, 12);
    ctx.fillStyle = over(ty) ? c.text : need ? c.unread : c.error;
    fillFaded(ctx, fit(ctx, m.label, tray.width - 70), x0 + 18, ty);
    hits.push({ x: x0, y: ty - 11, w: rowW, h: 22, node: m });
  });
  if (big.calls.length) y += big.calls.length * 22 + 6;

  const at = big.feed[0]?.activeAt;
  const age = at == null || f.still ? FEED_IN : f.now - at;
  const newest = age < 0 ? 1 : Math.min(1, age / FEED_IN);
  big.feed.forEach((m, i) => {
    const ty = i === 0 ? y : y + (i - 1 + newest) * 22;
    const alpha = (i === 0 ? newest : 1) * Math.max(0.35, 1 - i * 0.13);
    ctx.globalAlpha = alpha;
    if (m.kind === 'sub') backgroundDots(ctx, f, x0 + 6, ty - 0.5);
    else {
      ctx.save();
      ctx.translate(x0 + 6, ty - 0.5);
      ctx.scale(0.72, 0.72);
      thinking(ctx, f, 0, 0);
      ctx.restore();
    }
    ctx.globalAlpha = alpha;
    ctx.font = font(f, 500, 12);
    ctx.fillStyle = c.text;
    const name = fit(ctx, m.label, 220);
    const nameW = widthOf(ctx, name);
    fillFaded(ctx, name, x0 + 18, ty);
    ctx.font = font(f, 400, 12);
    ctx.fillStyle = over(ty) ? c.text : c.text3;
    fillFaded(ctx, fit(ctx, m.status, tray.width - 60 - nameW - 30), x0 + 18 + nameW + 12, ty);
    hits.push({ x: x0, y: ty - 11, w: rowW, h: 22, node: m });
  });
  ctx.globalAlpha = 1;
  y += big.feed.length * 22;
  big.quiet.forEach((m, i) => {
    const ty = y + i * 22;
    if (m.all.some((g) => g.kind === 'pr')) glyphAt(ctx, 'git-pull-request', c.text3, x0, ty - 6.5, 12);
    ctx.font = font(f, 400, 12);
    ctx.fillStyle = over(ty) ? c.text : c.text2;
    const name = fit(ctx, m.label, 220);
    const nameW = widthOf(ctx, name);
    fillFaded(ctx, name, x0 + 18, ty);
    ctx.fillStyle = over(ty) ? c.text : c.text3;
    fillFaded(ctx, fit(ctx, m.status, tray.width - 60 - nameW - 30), x0 + 18 + nameW + 12, ty);
    hits.push({ x: x0, y: ty - 11, w: rowW, h: 22, node: m });
  });
}

function drawTray(ctx: CanvasRenderingContext2D, f: Frame, n: GNode, p: Point, hits: Hit[]): void {
  const tray = f.layout.trays.get(n.id);
  if (!tray) return;
  const { colors: c } = f;
  ctx.fillStyle = c.edge;
  ctx.fillRect(p.x - 0.5, p.y + 24, 1, tray.height - 34);
  if (tray.big) {
    drawBigTray(ctx, f, n, tray, tray.big, p, hits);
    return;
  }
  const cw = (tray.width - 28) / tray.cols;
  const over = (x: number, y: number) =>
    !!f.mouse && f.mouse.x >= x && f.mouse.x < x + cw && f.mouse.y >= y - 11 && f.mouse.y < y + 11;
  const cell = (i: number) => [p.x + 7 + (i % tray.cols) * cw, p.y + 34 + Math.floor(i / tray.cols) * 22];
  ctx.font = font(f, 400, 12);
  n.inside.forEach((m, i) => {
    const [tx, ty] = cell(i);
    const pr = m.all.some((g) => g.kind === 'pr');
    const needs = m.needs || m.all.some((g) => g.needs);
    const bad = m.failing || m.all.some((g) => g.failing);
    if (needs) waitDot(ctx, f, tx, ty);
    else if (bad) failMark(ctx, f, tx, ty);
    else if (m.kind === 'sub') backgroundDots(ctx, f, tx + 6, ty - 0.5);
    else if (m.working) {
      ctx.save();
      ctx.translate(tx + 6, ty - 0.5);
      ctx.scale(0.72, 0.72);
      thinking(ctx, f, 0, 0);
      ctx.restore();
    } else if (pr) glyphAt(ctx, 'git-pull-request', c.text3, tx, ty - 6.5, 12);
    ctx.font = font(f, 400, 12);
    ctx.fillStyle = over(tx, ty) || m.working ? c.text : needs ? c.unread : c.text2;
    fillFaded(ctx, fit(ctx, m.label, cw - 34), tx + 18, ty);
    hits.push({ x: tx, y: ty - 11, w: cw - 8, h: 22, node: m });
  });
}

const edgeOf = (layout: Layout) => layout.inner + PAD - 10;

function drawNode(ctx: CanvasRenderingContext2D, f: Frame, n: GNode, hits: Hit[]): void {
  const p = f.place.get(n.id);
  if (!p) return;
  const { colors: c, layout } = f;
  const tray = layout.trays.get(n.id);
  const lastChild =
    n.kind === 'group'
      ? n.children.reduce<Point | null>((low, k) => {
          const q = f.place.get(k.id);
          return q && (!low || q.y > low.y) ? q : low;
        }, null)
      : null;
  const bottom = tray ? tray.height : lastChild ? lastChild.y - p.y : 0;
  if (!inView(f, p.y - 50, bottom + 70)) return;
  const r = radius(n);
  const busy = n.working && !n.needs && n.kind !== 'group';
  const second = n.status;
  const hue = n.needs ? c.unread : n.failing ? c.error : c.text3;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  let box: Omit<Hit, 'node'> | null = null;
  const here = f.here === n.id;
  const plate = (x: number, y: number, w: number, h: number, round: number) => {
    if (!here) return;
    ctx.fillStyle = c.here;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, round);
    ctx.fill();
  };

  if (wordsAbove(n)) {
    const left = p.x - r;
    const room = Math.min(
      520,
      reach(f.tree, f.place, n, left, p.y - r - 30, p.y - r - 2, edgeOf(layout), layout.columns, layout.trays),
    );
    ctx.font = font(f, 600, 13);
    const name = fit(ctx, n.label, room);
    const nameW = widthOf(ctx, name);
    ctx.font = font(f, 400, 13);
    const limit = room - (busy ? 18 : 0);
    const words = busy ? { text: second, max: null } : fit(ctx, second, limit);
    const patch = (w: number, y: number) => {
      ctx.fillStyle = c.ground;
      ctx.beginPath();
      ctx.roundRect(left - 5, y - 9, w + 10, 18, 5);
      ctx.fill();
      plate(left - 5, y - 9, w + 10, 18, 5);
    };
    const wordsW = words.text ? Math.min(measure(ctx, words.text), limit) : 0;
    const ny = p.y - r - (words.text ? 27 : 11);
    const plateRight = Math.max(left + Math.max(nameW, wordsW + (busy ? 18 : 0)) + 8, p.x + r + 8);
    plate(left - 8, ny - 13, plateRight - (left - 8), p.y + r + 8 - (ny - 13), 9);
    patch(nameW, ny);
    ctx.font = font(f, 600, 13);
    ctx.fillStyle = n.working || n.needs ? c.text : c.text2;
    fillFaded(ctx, name, left, ny);
    box = {
      x: left - 5,
      y: ny - 10,
      w: Math.max(nameW, words.text ? wordsW + (busy ? 18 : 0) : 0) + 10,
      h: p.y - r - ny + 10,
    };
    if (words.text) {
      const wy = p.y - r - 10;
      ctx.font = font(f, 400, 13);
      patch(wordsW + (busy ? 18 : 0), wy);
      if (busy) {
        shimmer(ctx, f, words.text, left + 18, wy, limit);
        thinking(ctx, f, left + 6, wy - 0.5);
      } else {
        ctx.fillStyle = hue;
        fillFaded(ctx, words, left, wy);
      }
    }
  } else {
    if (lastChild) {
      ctx.fillStyle = c.edge;
      ctx.fillRect(p.x - 0.5, p.y + 24, 1, lastChild.y - p.y - 8);
    }
    if (tray) drawTray(ctx, f, n, p, hits);
    const left = p.x + r + 12;
    const room = tray
      ? tray.width - 60
      : Math.min(
          560,
          reach(f.tree, f.place, n, left, p.y - 16, p.y + 16, edgeOf(layout), layout.columns, layout.trays),
        );
    let ticks: { total: string; parts: [number, string][] } | null = null;
    if (n.folded) {
      const count = (fn: (g: GNode) => boolean) => n.items.filter(fn).length;
      const busyN = count((g) => g.working && !g.needs && g.kind !== 'pr');
      const needN = count((g) => g.needs);
      const badN = count((g) => g.failing && !g.needs);
      const total = n.kind === 'group' ? n.inside.length : n.items.length;
      const parts: [number, string][] = [
        [needN, c.unread],
        [badN, c.error],
        [busyN, c.thinking],
        [Math.max(0, total - needN - badN - busyN), c.text3],
      ];
      ticks = { total: String(total), parts: parts.filter(([k]) => k > 0) };
    }
    ctx.font = font(f, 500, 10.5);
    const segsW = () => (ticks ? measure(ctx, ticks.total) + Math.min(TICKS, Number(ticks.total)) * 4 + 32 : 0);
    ctx.font = font(f, 600, 13);
    const want = Math.min(measure(ctx, n.label), 130);
    ctx.font = font(f, 500, 10.5);
    if (room - 20 - segsW() < Math.min(want, 70)) ticks = null;
    const segW = segsW();
    ctx.font = font(f, 600, 13);
    const name = fit(ctx, n.label, Math.min(room - 20 - segW, n.kind === 'sub' ? 320 : 400));
    const nameW = widthOf(ctx, name);
    if ((layout.col.get(n.id) ?? 0) < layout.maxDepth && !tray) {
      ctx.font = font(f, 400, 13);
      const sw = Math.min(measure(ctx, second) + 18, room);
      ctx.fillStyle = c.ground;
      ctx.beginPath();
      ctx.roundRect(left - 5, p.y - 18, Math.max(nameW, sw) + 10, 37, 6);
      ctx.fill();
      ctx.font = font(f, 600, 13);
    }
    const lead = busy && n.kind !== 'sub' ? 18 : 0;
    ctx.font = font(f, 400, 13);
    const secondW = second ? lead + Math.min(measure(ctx, second), busy ? Math.min(room - lead, 420) : room - lead) : 0;
    ctx.font = font(f, 600, 13);
    box = { x: left - 4, y: p.y - 18, w: Math.max(nameW + segW, secondW) + 12, h: 36 };
    plate(p.x - r - 8, p.y - 21, left - (p.x - r - 8) + Math.max(nameW + segW, secondW) + 10, 42, 9);
    const lineY = second ? p.y - 8 : p.y;
    ctx.fillStyle = n.working || n.needs ? c.text : c.text2;
    fillFaded(ctx, name, left, lineY);
    if (ticks) {
      const y = lineY + 0.5;
      const sum = ticks.parts.reduce((a, [k]) => a + k, 0);
      const per = Math.max(1, sum / TICKS);
      let x = left + nameW + 10;
      for (const [k, color] of ticks.parts) {
        ctx.globalAlpha = color === c.text3 ? 0.4 : 0.95;
        ctx.fillStyle = color;
        for (let i = Math.max(1, Math.round(k / per)); i > 0; i--) {
          ctx.beginPath();
          ctx.roundRect(x, y - 4, 2.5, 8, 1.25);
          ctx.fill();
          x += 4;
        }
        x += 1.5;
      }
      ctx.font = font(f, 500, 10.5);
      ctx.globalAlpha = 0.8;
      ctx.fillStyle = c.text3;
      ctx.fillText(ticks.total, x + 4.5, y + 0.5);
      ctx.globalAlpha = 1;
    }
    if (lead) thinking(ctx, f, left + 6, p.y + 8.5);
    ctx.font = font(f, 400, 13);
    if (busy) shimmer(ctx, f, second, left + lead, p.y + 9, Math.min(room - lead, 420));
    else {
      ctx.fillStyle = hue;
      fillFaded(ctx, fit(ctx, second, room - lead), left + lead, p.y + 9);
    }
  }
  hits.push({ x: p.x - r - 6, y: p.y - r - 6, w: 2 * r + 12, h: 2 * r + 12, node: n, own: true });
  if (box) hits.push({ ...box, node: n, own: true });
}

export function animates(f: Pick<Frame, 'tree' | 'place' | 'view'>): boolean {
  for (const n of f.tree.nodes.values()) {
    if (!n.working || n.needs) continue;
    const p = f.place.get(n.id);
    if (p && p.y > f.view.y - CULL && p.y < f.view.y + f.view.h + CULL) return true;
    if (n.folded && n.items.some((g) => g.working)) return true;
  }
  return false;
}

export function drawFrame(
  f: Frame,
  cache: PathCache | null,
  cacheKey: unknown,
  settled: boolean,
): { hits: Hit[]; cache: PathCache | null; packets: boolean } {
  const { ctx } = f;
  ctx.clearRect(0, 0, f.view.w, f.view.h);
  ctx.save();
  ctx.translate(-f.view.x, -f.view.y);
  const kept = settled ? (cache && cache.key === cacheKey ? cache : buildCache(f, cacheKey)) : null;
  strokeLines(ctx, f, kept);
  strokeRails(ctx, f);
  const packets = drawPackets(ctx, f);
  const hits: Hit[] = [];
  for (const n of f.tree.nodes.values()) if (n.kind !== 'you') drawNode(ctx, f, n, hits);
  ctx.restore();
  return { hits, cache: kept, packets };
}

/** A context that draws nothing and guesses text widths, for when there is no canvas to draw on. */
export function blindContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => undefined };
  let currentFont = '13px sans-serif';
  const target: Record<string, unknown> = {
    measureText: (text: string) => ({
      width: text.length * (parseFloat(/(\d+(?:\.\d+)?)px/.exec(currentFont)?.[1] ?? '13') * 0.55),
    }),
    createLinearGradient: () => gradient,
  };
  return new Proxy(target, {
    get: (obj, key: string) => (key === 'font' ? currentFont : key in obj ? obj[key] : () => undefined),
    set: (obj, key: string, value) => {
      if (key === 'font') currentFont = value;
      else obj[key] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}
