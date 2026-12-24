import { useState, type CSSProperties, type ReactNode, type SyntheticEvent } from 'react';
import { projectIconColor } from '../../../src/utils/projectIcon';
import './tints.css';

/** Round 3: refinements of the tint direction. */
export type TintId = 't1' | 't2' | 't3' | 't4' | 't5' | 't6' | 'final' | 'd1' | 'd2' | 'd3' | 'd4';

export const TINTS: { id: TintId; label: string }[] = [
  { id: 't1', label: 'R3 · T1 Harmonized tint' },
  { id: 't2', label: 'R3 · T2 Gray letter on tint' },
  { id: 't3', label: 'R3 · T3 Squircle' },
  { id: 't4', label: 'R3 · T4 Small capital' },
  { id: 't5', label: 'R3 · T5 Hairline edge' },
  { id: 't6', label: 'R3 · T6 Tonal, opaque' },
  { id: 'final', label: 'R4 · Chosen: colored small capital' },
  { id: 'd1', label: 'R5 · Depth 1' },
  { id: 'd2', label: 'R5 · Depth 2' },
  { id: 'd3', label: 'R5 · Depth 3' },
  { id: 'd4', label: 'R5 · Depth 4' },
];

/** hex → OKLCH hue and chroma, so every project can share one lightness and chroma. */
function hueChroma(hex: string): { h: number; c: number } {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360, c: Math.hypot(A, B) };
}

/**
 * One color per project at a shared lightness and chroma, set per theme in mock.css
 * (--av-*). A gray project stays gray instead of being forced into a hue.
 */
function tone(hex: string, role: 'ink' | 'fill' | 'deep', alpha = 1) {
  const { h, c } = hueChroma(hex);
  const neutral = c < 0.04;
  const L = `var(--av-${role}-l)`;
  const C = neutral ? '0.008' : `var(--av-${role}-c)`;
  return `oklch(${L} ${C} ${h.toFixed(1)} / ${alpha})`;
}

const letterOf = (name: string) => (name.match(/[a-z0-9]/i)?.[0] ?? '·').toLowerCase();

const SQUIRCLE =
  'path("M16.00 8.00 L15.98 11.16 L15.94 12.16 L15.86 12.88 L15.75 13.45 L15.61 13.92 L15.43 14.32 L15.22 14.67 L14.96 14.96 L14.67 15.22 L14.32 15.43 L13.92 15.61 L13.45 15.75 L12.88 15.86 L12.16 15.94 L11.16 15.98 L8.00 16.00 L4.84 15.98 L3.84 15.94 L3.12 15.86 L2.55 15.75 L2.08 15.61 L1.68 15.43 L1.33 15.22 L1.04 14.96 L0.78 14.67 L0.57 14.32 L0.39 13.92 L0.25 13.45 L0.14 12.88 L0.06 12.16 L0.02 11.16 L0.00 8.00 L0.02 4.84 L0.06 3.84 L0.14 3.12 L0.25 2.55 L0.39 2.08 L0.57 1.68 L0.78 1.33 L1.04 1.04 L1.33 0.78 L1.68 0.57 L2.08 0.39 L2.55 0.25 L3.12 0.14 L3.84 0.06 L4.84 0.02 L8.00 0.00 L11.16 0.02 L12.16 0.06 L12.88 0.14 L13.45 0.25 L13.92 0.39 L14.32 0.57 L14.67 0.78 L14.96 1.04 L15.22 1.33 L15.43 1.68 L15.61 2.08 L15.75 2.55 L15.86 3.12 L15.94 3.84 L15.98 4.84Z")';

interface Spec {
  size: number;
  radius?: number;
  squircle?: boolean;
  fill: (c: string) => string;
  ink: (c: string) => string;
  border?: (c: string) => string;
  font: number;
  weight: number;
  upper?: boolean;
  depth?: 1 | 2 | 3 | 4;
}

const SPECS: Record<TintId, Spec> = {
  t1: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 10.5, weight: 600 },
  t2: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.2), ink: () => 'var(--color-text-secondary)', font: 10.5, weight: 500 },
  t3: { size: 16, squircle: true, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 10.5, weight: 600 },
  t4: { size: 14, radius: 4, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 8, weight: 650, upper: true },
  t5: {
    size: 16,
    radius: 4.5,
    fill: (c) => tone(c, 'fill', 0.1),
    ink: (c) => tone(c, 'ink'),
    border: (c) => tone(c, 'fill', 0.28),
    font: 10.5,
    weight: 600,
  },
  final: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 9, weight: 650, upper: true },
  d1: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 9, weight: 650, upper: true, depth: 1 },
  d2: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 9, weight: 650, upper: true, depth: 2 },
  d3: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.16), ink: (c) => tone(c, 'ink'), font: 9, weight: 650, upper: true, depth: 3 },
  d4: { size: 16, radius: 4.5, fill: (c) => tone(c, 'fill', 0.18), ink: (c) => tone(c, 'ink'), font: 9, weight: 650, upper: true, depth: 4 },
  t6: { size: 16, radius: 4.5, fill: (c) => tone(c, 'deep'), ink: (c) => tone(c, 'ink'), font: 10.5, weight: 600 },
};

/** True when any edge pixel is see-through, i.e. the image is a shape on transparency, not a full-bleed square. */
function hasTransparentEdge(img: HTMLImageElement): boolean {
  const n = 32;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  g.drawImage(img, 0, 0, n, n);
  const a = g.getImageData(0, 0, n, n).data;
  for (let i = 0; i < n; i++)
    for (const [x, y] of [[i, 0], [i, n - 1], [0, i], [n - 1, i]]) if (a[(y * n + x) * 4 + 3] < 250) return true;
  return false;
}

/**
 * A custom image on the tile. Transparent ones are inset on the app's raised surface, like a
 * macOS app icon on its plate; opaque ones stay full-bleed.
 */
function ImageTile({ url, box, outer, overlay }: { url: string; box: CSSProperties; outer?: CSSProperties; overlay: ReactNode }) {
  const [inset, setInset] = useState(false);
  const onLoad = (e: SyntheticEvent<HTMLImageElement>) => setInset(hasTransparentEdge(e.currentTarget));
  return (
    <span
      aria-hidden="true"
      className="shrink-0 overflow-hidden flex items-center justify-center relative"
      style={{ ...box, ...outer, background: 'var(--color-surface)' }}
    >
      <img
        src={url}
        alt=""
        onLoad={onLoad}
        className="block object-contain"
        style={inset ? { width: '75%', height: '75%' } : { width: '100%', height: '100%', objectFit: 'cover' }}
        draggable={false}
      />
      {overlay}
    </span>
  );
}

/**
 * Depth, in increasing strength: (1) a lit top edge and shaded bottom edge, (2) plus a soft
 * top-lit gradient and a hairline drop shadow, (3) plus an edge ring in the hue,
 * (4) everything a notch stronger. Theme values live in tints.css (--av-hi/lo/drop/sheen).
 */
function depthLayers(depth: number, ring?: string): { outer: CSSProperties; overlay: CSSProperties } {
  const k = depth === 4 ? 1.6 : 1;
  const insets = [
    `inset 0 ${depth === 4 ? 1 : 0.5}px 0 rgb(255 255 255 / calc(var(--av-hi) * ${k}))`,
    `inset 0 -${depth === 4 ? 1 : 0.5}px 0 rgb(0 0 0 / calc(var(--av-lo) * ${k}))`,
  ];
  if (depth >= 3 && ring) insets.push(`inset 0 0 0 0.5px ${ring}`);
  return {
    overlay: {
      boxShadow: insets.join(', '),
      backgroundImage:
        depth >= 2 ? `linear-gradient(to bottom, rgb(255 255 255 / calc(var(--av-sheen) * ${k})), transparent 70%)` : undefined,
    },
    outer: depth >= 2 ? { boxShadow: `0 ${depth === 4 ? 1 : 0.5}px ${depth === 4 ? 1.5 : 1}px rgb(0 0 0 / calc(var(--av-drop) * ${k}))` } : {},
  };
}

export function Tint({ project, id }: { project: { name: string; iconColor?: string; iconUrl?: string }; id: TintId }) {
  const s = SPECS[id];
  const shape: CSSProperties = s.squircle ? { clipPath: SQUIRCLE } : { borderRadius: s.radius };
  const box: CSSProperties = { width: s.size, height: s.size, ...shape };
  const color = projectIconColor(project);
  const d = s.depth ? depthLayers(s.depth, project.iconUrl ? 'rgb(0 0 0 / 0.12)' : tone(color, 'fill', 0.3)) : null;
  const overlay = d && <span className="absolute inset-0 pointer-events-none" style={{ ...d.overlay, borderRadius: s.radius }} />;
  if (project.iconUrl) return <ImageTile url={project.iconUrl} box={box} outer={d?.outer} overlay={overlay} />;
  const letter = letterOf(project.name);
  return (
    <span
      aria-hidden="true"
      className="shrink-0 flex items-center justify-center relative"
      style={{
        ...box,
        background: s.fill(color),
        boxShadow: [s.border ? `inset 0 0 0 0.5px ${s.border(color)}` : '', d?.outer.boxShadow ?? ''].filter(Boolean).join(', ') || undefined,
      }}
    >
      {overlay}
      <span
        style={{
          position: 'relative',
          fontSize: s.font,
          fontWeight: s.weight,
          lineHeight: 1,
          color: s.ink(color),
          letterSpacing: 0,
          // Center the x-height (or cap height) box, not the em box: optical centering.
          textBox: s.upper ? 'trim-both cap alphabetic' : 'trim-both ex alphabetic',
        } as CSSProperties}
      >
        {s.upper ? letter.toUpperCase() : letter}
      </span>
    </span>
  );
}
