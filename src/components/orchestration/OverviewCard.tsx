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
/** About how much taller a task's card gets once its commit and counts load. */
const GIT_DETAILS = 90;

export function OverviewCard({
  at,
  ctx,
  onEnter,
  onLeave,
}: {
  at: CardAt;
  ctx: CardContext;
  onEnter: () => void;
  onLeave: (e: React.PointerEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const [shown, setShown] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { x, y, h: ah } = at.anchor;
    const below = y + ah + 14;
    const above = y - at.clearance;
    const floor = innerHeight - MARGIN;
    const fitsBelow = (h: number) => below + h < floor;
    const fitsAbove = (h: number) => above - h >= MARGIN;
    const full = el.offsetHeight + (at.node.kind === 'task' ? GIT_DETAILS : 0);
    const goesBelow =
      fitsBelow(full) || (!fitsAbove(full) && (fitsBelow(el.offsetHeight) || !fitsAbove(el.offsetHeight)));
    // The side is settled once: a card that changed sides as it filled in would jump, and leave a pointer on it behind.
    const fit = () => {
      const h = el.offsetHeight;
      const left = Math.max(MARGIN, Math.min(x, innerWidth - el.offsetWidth - MARGIN));
      if (goesBelow) setPlace({ left, top: Math.max(MARGIN, Math.min(below, floor - h)) });
      else setPlace({ left, bottom: innerHeight - Math.min(floor, Math.max(above, MARGIN + h)) });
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
      style={{ left: -9999, ...place, opacity: shown && place ? 1 : 0 }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <NodeCard node={at.node} ctx={ctx} />
    </div>,
    document.body,
  );
}
