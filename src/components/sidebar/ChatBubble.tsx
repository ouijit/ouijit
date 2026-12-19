import { useId, type CSSProperties, type ReactNode } from 'react';
import { useAppStore } from '../../stores/appStore';
import { Icon } from '../terminal/Icon';
import { ProjectAvatar } from '../ProjectAvatar';

const BUBBLE_PATH = 'M5.4 0.5a4.1 4.1 0 1 1-2 7.7L0.6 9.4l0.9-2.6A4.1 4.1 0 0 1 5.4 0.5z';

/** Over a 16px avatar: the bubble's size, its box's offset from the avatar's top left, and the gap cut around it. */
const OVER = { size: 13, x: 7, y: 8, gap: 1.2 };

/** Everything of the avatar but the bubble's outline, grown by the gap and the outer half of its 1px border. */
const AVATAR_MASK = (() => {
  const scale = OVER.size / 10;
  const grow = OVER.gap + 0.5;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='16'><rect width='16' height='16' fill='white'/><path transform='translate(${OVER.x} ${OVER.y}) scale(${scale})' d='${BUBBLE_PATH}' fill='black' stroke='black' stroke-width='${(grow * 2) / scale}' stroke-linejoin='round'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
})();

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

/** The bubble in a 16px leading column, nudged so its round body rather than its tail sits centred. */
export function LoneBubble() {
  return (
    <span className="w-4 h-4 flex items-center justify-center shrink-0">
      <BubbleSvg style={{ width: OVER.size, height: OVER.size, transform: 'translate(-0.5px, 0.5px)' }} />
    </span>
  );
}

/** A project's avatar with the bubble over its lower right. */
export function ChatTile({ avatar }: { avatar: ReactNode }) {
  const mask: CSSProperties = {
    maskImage: AVATAR_MASK,
    WebkitMaskImage: AVATAR_MASK,
    maskSize: '16px 16px',
    WebkitMaskSize: '16px 16px',
  };
  return (
    <span className="relative w-4 h-4 shrink-0">
      <span className="absolute left-0 top-0 w-4 h-4 flex" style={mask}>
        {avatar}
      </span>
      <BubbleSvg className="absolute" style={{ left: OVER.x, top: OVER.y, width: OVER.size, height: OVER.size }} />
    </span>
  );
}

/** A row's leading avatar, with the bubble over it for a chat; a terminal outside any project leads with its icon. */
export function Tile({ projectPath, chat }: { projectPath: string; chat: boolean }) {
  const project = useAppStore((s) => s.projects.find((p) => p.path === projectPath));
  if (!project) {
    if (chat) return <LoneBubble />;
    return (
      <span className="w-4 flex items-center justify-center shrink-0 text-text-tertiary">
        <Icon name="terminal-window" className="w-3.5 h-3.5" />
      </span>
    );
  }
  const avatar = <ProjectAvatar project={project} />;
  if (chat) return <ChatTile avatar={avatar} />;
  return <span className="w-4 h-4 flex items-center justify-center shrink-0">{avatar}</span>;
}
