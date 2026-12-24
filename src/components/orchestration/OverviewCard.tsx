import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GNode } from './graph';
import { NodeCard } from './cards/NodeCard';
import type { CardContext } from './cards/parts';

export interface CardAt {
  node: GNode;
  /** The node and its words, in window coordinates. */
  anchor: { x: number; y: number; w: number; h: number };
  /** How far above the anchor the card ends when it goes above: clear of names drawn over a node. */
  clearance: number;
}

const MARGIN = 8;

export function OverviewCard({
  at,
  ctx,
  onEnter,
  onLeave,
}: {
  at: CardAt;
  ctx: CardContext;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const [shown, setShown] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const { x, y, h: ah } = at.anchor;
      const below = y + ah + 14;
      const above = y - at.clearance - h;
      const top =
        below + h < innerHeight - MARGIN || above < MARGIN ? Math.min(below, innerHeight - h - MARGIN) : above;
      setPlace({ left: Math.max(MARGIN, Math.min(x, innerWidth - w - MARGIN)), top: Math.max(MARGIN, top) });
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    // A task's card fills in its git details after it opens.
    const sized = new ResizeObserver(fit);
    sized.observe(el);
    return () => sized.disconnect();
  }, [at]);

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={at.node.label}
      className="overview-card fixed z-[10010]"
      style={{ left: place?.left ?? -9999, top: place?.top ?? -9999, opacity: shown && place ? 1 : 0 }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <NodeCard node={at.node} ctx={ctx} />
    </div>,
    document.body,
  );
}
