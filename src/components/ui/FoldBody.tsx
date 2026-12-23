import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** How much more of a fold each Show more lets down. */
const FOLD_STEP_PX = 480;
const FOLD_FADE = 'linear-gradient(to bottom, black calc(100% - 64px), transparent)';

/**
 * Long content shown `first` pixels at a time: past its height it fades out,
 * and Show more lets the rest down a step at a time.
 */
export function FoldBody({
  children,
  first = FOLD_STEP_PX,
  className = '',
  moreClassName = 'mt-1',
}: {
  children: ReactNode;
  first?: number;
  className?: string;
  /** Where Show more sits under the faded content. */
  moreClassName?: string;
}) {
  const [limit, setLimit] = useState(first);
  const [height, setHeight] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    const measure = () => setHeight(element.scrollHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const clipped = height > limit;
  return (
    <div className={`flex flex-col ${className}`}>
      <div
        className="overflow-hidden transition-[max-height] duration-300 ease-out"
        style={{
          maxHeight: limit,
          ...(clipped && { maskImage: FOLD_FADE, WebkitMaskImage: FOLD_FADE }),
        }}
      >
        <div ref={content} className="flex flex-col gap-2">
          {children}
        </div>
      </div>
      {clipped && (
        <button
          type="button"
          className={`self-start text-[13px] text-text-tertiary hover:text-text-primary transition-colors duration-100 ${moreClassName}`}
          onClick={() => setLimit(limit + FOLD_STEP_PX)}
        >
          Show more
        </button>
      )}
    </div>
  );
}
