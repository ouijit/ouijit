import { useLayoutEffect, useRef } from 'react';

const EASE = 'cubic-bezier(0.45, 0, 0.25, 1)';

/**
 * What a step adds to a chat grows into place instead of appearing: a new
 * message opens from no height, so the chat's own pinning scrolls everything
 * above it up smoothly, frame by frame. Returns the ref for the chat's box.
 */
export function useGrowIn(step: unknown, duration = 850, easing = EASE) {
  const root = useRef<HTMLDivElement>(null);
  const seen = useRef<WeakSet<Element> | null>(null);
  useLayoutEffect(() => {
    if (!root.current) return;
    const all = [...root.current.querySelectorAll('.chat-scrollable *')];
    const before = seen.current;
    seen.current = new WeakSet(all);
    if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const fresh = all.filter(
      (el) => !before.has(el) && el.parentElement && before.has(el.parentElement),
    ) as HTMLElement[];
    const heights = fresh.map((el) => el.offsetHeight);
    fresh.forEach((el, i) =>
      el.animate(
        [
          { height: '0px', marginTop: '-12px', opacity: 0, overflow: 'hidden' },
          { opacity: 0, offset: 0.4 },
          { height: `${heights[i]}px`, marginTop: '0px', opacity: 1, overflow: 'hidden' },
        ],
        { duration, easing },
      ),
    );
  }, [step, duration, easing]);
  return root;
}
