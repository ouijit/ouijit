import { useCallback, type KeyboardEvent, type MouseEvent } from 'react';
import { dragColumns } from './columnDrag';

interface ResizeHandleProps {
  /** Current width of the pane to the left of this handle. */
  width: number;
  onWidth: (width: number) => void;
  min?: number;
  max?: number;
  /** Double-clicking the handle returns to this. Omitted, it does nothing. */
  defaultWidth?: number;
  label?: string;
  /** Told when a drag starts and ends. */
  onResizing?: (resizing: boolean) => void;
}

const STEP = 16;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * The seam between a sidebar and what it opens, dragged to set the width.
 *
 * The seam is one pixel; the grab target is not. An invisible strip either
 * side takes the drag, and the pixel is what lights up.
 *
 * The strip alone is lifted, not the seam. A pane laid flush against the seam
 * is positioned and comes later in the document, so at the same level it takes
 * the half of the strip that overlaps it and the drag works from one side
 * only. Lifting the seam too would raise its catch over that pane as well,
 * which is paint, not target.
 */
export function ResizeHandle({
  width,
  onWidth,
  min = 120,
  max = 500,
  defaultWidth,
  label = 'Resize',
  onResizing,
}: ResizeHandleProps) {
  const onMouseDown = useCallback(
    (event: MouseEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = width;
      onResizing?.(true);
      dragColumns(
        (x) => onWidth(clamp(startWidth + x - startX, min, max)),
        () => onResizing?.(false),
      );
    },
    [width, onWidth, onResizing, min, max],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') onWidth(clamp(width - STEP, min, max));
      else if (event.key === 'ArrowRight') onWidth(clamp(width + STEP, min, max));
      else if (event.key === 'Home') onWidth(min);
      else if (event.key === 'End') onWidth(max);
      else return;
      event.preventDefault();
    },
    [width, onWidth, min, max],
  );

  return (
    <div className="pane-seam relative w-px shrink-0">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={Math.round(width)}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        title={defaultWidth != null ? `${label} — double-click to reset` : label}
        className="absolute inset-y-0 -left-1 -right-1 z-[1] focus:outline-none"
        style={{ cursor: 'col-resize' }}
        onMouseDown={onMouseDown}
        onKeyDown={onKeyDown}
        onDoubleClick={defaultWidth != null ? () => onWidth(defaultWidth) : undefined}
      />
    </div>
  );
}
