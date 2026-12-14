import type { CSSProperties, ReactNode } from 'react';

interface SlabProps {
  /** Thickness in px, drawn as the slab's side. */
  depth?: number;
  /** Which way the side shows, in the slab's own plane: [x, y] per px of depth. */
  side?: [number, number];
  radius?: number | string;
  /** The shadow cast on the backdrop: [x, y, blur] in px. */
  cast?: [number, number, number];
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/**
 * A thick object: a lit face, a rim on the edges facing the key light, its
 * side stacked under it a pixel at a time, and the shadow it throws. The
 * plate's camera, not this, decides how much of the side the eye sees.
 */
export function Slab({
  depth = 8,
  side = [0, 1],
  radius = 18,
  cast = [0, 36, 60],
  className = '',
  style,
  children,
}: SlabProps) {
  const [sx, sy] = side;
  const edges = Array.from({ length: depth }, (_, i) => {
    const d = i + 1;
    const shade = Math.round(58 - (d / depth) * 26);
    return `${(sx * d).toFixed(2)}px ${(sy * d).toFixed(2)}px 0 color-mix(in oklab, var(--ct-slab-side) calc(${shade}% + var(--ct-side-lift)), black)`;
  });
  const contact = `${(sx * depth).toFixed(1)}px ${(sy * depth + 2).toFixed(1)}px ${Math.max(4, depth * 0.6)}px var(--ct-contact)`;
  const thrown = `${cast[0]}px ${cast[1]}px ${cast[2]}px var(--ct-cast)`;
  const far = `${cast[0] * 2.2}px ${cast[1] * 2.2}px ${cast[2] * 2.4}px var(--ct-cast-far)`;
  return (
    <div
      className={`ct-slab ${className}`}
      style={{ borderRadius: radius, boxShadow: [...edges, contact, thrown, far].join(', '), ...style }}
    >
      {children}
      <span className="ct-sheen" style={{ borderRadius: radius }} aria-hidden="true" />
    </div>
  );
}
