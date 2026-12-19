import { useId, type CSSProperties, type ReactNode } from 'react';
import { PROJECTS, type Row } from './data';

/**
 * A project's own chat (Planchette, Spectre) leads its project's rows and carries a chat mark:
 * the chat-circle glyph in the leading column, or, where a row leads with its project's icon
 * (Machines, Inbox, Tasks, Tags), a speech bubble over that icon's lower right.
 */

const projectIndex = (r: Row) => PROJECTS.findIndex((p) => p.name === r.project);

/** The rows in order: where a project's rows run together, its chat leads them. */
export function arrange(rows: Row[]): Row[] {
  return rows
    .map((row, i) => ({ row, i }))
    .sort(
      (a, b) =>
        projectIndex(a.row) - projectIndex(b.row) ||
        Number(b.row.kind === 'chat') - Number(a.row.kind === 'chat') ||
        a.i - b.i,
    )
    .map((x) => x.row);
}

/** The chat mark under a header, where a row has no project icon: the bubble on its own in the leading column. */
export function PinMark({ row }: { row: Row }) {
  if (row.kind !== 'chat') return null;
  return (
    <span className="absolute left-2 inset-y-0 w-4 flex items-center justify-center">
      <LoneBubble />
    </span>
  );
}

/** The bubble on its own, for a leading column with no project icon (a project chat under its header, a main chat). */
export function LoneBubble() {
  // The body sits up and right of the box's center (the tail takes the lower left), so nudge it back.
  return <BubbleSvg style={{ width: B.size, height: B.size, transform: 'translate(-0.5px, 0.5px)' }} />;
}

/** The speech bubble, drawn in a 10-unit box: round body, a short tail down and to the left. */
const BUBBLE_PATH = 'M5.4 0.5a4.1 4.1 0 1 1-2 7.7L0.6 9.4l0.9-2.6A4.1 4.1 0 0 1 5.4 0.5z';

/**
 * The bubble over a project icon: 13px, its box 7px right and 8px down from the full 16px badge's top
 * left, so it sticks out past the badge (nudged down more than right, so it doesn't crowd the title).
 * Warm gray lit from above, with a solid 1px border (--b3-* in mock.css). The badge is cut along the
 * bubble's outline plus the gap.
 */
const B = { size: 13, x: 7, y: 8, gap: 1.2 };

/** A mask for the badge: everything except the bubble's outline, its border, and the gap. */
const MASK = (() => {
  const k = B.size / 10;
  const grow = B.gap + 0.5; // the gap, plus the outer half of the 1px border
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'><rect width='16' height='16' fill='white'/><path transform='translate(${B.x} ${B.y}) scale(${k})' d='${BUBBLE_PATH}' fill='black' stroke='black' stroke-width='${(grow * 2) / k}' stroke-linejoin='round'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
})();

/** The leading icon of a project chat's row in a view that leads with project icons. */
export function ChatTile({ icon }: { icon: ReactNode }) {
  const mask: CSSProperties = {
    maskImage: MASK,
    WebkitMaskImage: MASK,
    maskSize: '16px 16px',
    WebkitMaskSize: '16px 16px',
  };
  return (
    <span className="relative w-4 h-4 shrink-0">
      <span className="absolute left-0 top-0 w-4 h-4 flex" style={mask}>
        {icon}
      </span>
      <BubbleSvg className="absolute" style={{ left: B.x, top: B.y, width: B.size, height: B.size }} />
    </span>
  );
}

/** The bubble itself: warm gray lit from above, a soft sheen up top, and a crisp 1px border. */
function BubbleSvg({ className = '', style }: { className?: string; style: CSSProperties }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      className={`overflow-visible shrink-0 ${className}`}
      style={{ ...style, filter: 'drop-shadow(0 0.75px 0.75px rgb(0 0 0 / var(--b3-drop)))' }}
      viewBox="0 0 10 10"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${id}-body`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--b3-top)" />
          <stop offset="1" stopColor="var(--b3-bot)" />
        </linearGradient>
        <linearGradient id={`${id}-sheen`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="white" stopOpacity="var(--b3-sheen)" />
          <stop offset="0.55" stopColor="white" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* Body lit from above, a soft sheen over its upper part, then the 1px border. */}
      <path d={BUBBLE_PATH} fill={`url(#${id}-body)`} />
      <path d={BUBBLE_PATH} fill={`url(#${id}-sheen)`} />
      <path
        d={BUBBLE_PATH}
        fill="none"
        stroke="var(--b3-border)"
        strokeWidth="1"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
