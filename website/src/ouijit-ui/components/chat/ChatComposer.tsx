import type { CSSProperties } from 'react';
import { Icon } from '../terminal/Icon';
import type { ComposerFixture } from './types';

const RING_RADIUS = 6;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

/** How full the context is, as a ring. */
export function ContextUsage({
  usage,
  size = 16,
  className = '',
}: {
  usage?: { used: number; window: number };
  size?: number;
  className?: string;
}) {
  if (!usage?.used) return null;
  const share = Math.min(1, usage.used / usage.window);
  return (
    <span
      role="img"
      aria-label={`${Math.round(share * 100)}% of context used`}
      className={`${className} flex shrink-0 text-text-secondary`}
    >
      <svg width={size} height={size} viewBox="0 0 16 16" className="shrink-0">
        <circle cx="8" cy="8" r={RING_RADIUS} fill="none" stroke="currentColor" strokeOpacity="0.16" strokeWidth="2" />
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeOpacity={share >= 0.9 ? 0.9 : 0.55}
          strokeWidth="2"
          strokeDasharray={`${share * RING_LENGTH} ${RING_LENGTH}`}
          strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      </svg>
    </span>
  );
}

const chip =
  'flex items-center gap-1.5 h-6 px-1.5 rounded-[7px] text-[12px] shrink-0 transition-colors duration-100 text-text-tertiary hover:text-text-primary hover:bg-ink/[0.06]';

/** The composer's look: field, model picker, sandbox and MCP chips, context ring, stop and send. */
export function ChatComposer({
  typed = '',
  model = 'Opus',
  sandbox,
  mcp,
  usage,
  busy = false,
}: ComposerFixture) {
  return (
    <div className="relative glass-bevel mx-4 mb-4 rounded-[14px] border border-bezel bg-terminal-surface">
      <textarea
        rows={1}
        readOnly
        value={typed}
        placeholder="Send a message"
        aria-label="Message"
        className="block w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm text-text-primary placeholder:text-text-tertiary outline-none min-h-14 max-h-60 overflow-y-auto"
      />
      <div className="flex items-center gap-1 px-2 pb-2">
        <button
          type="button"
          aria-label="Attach files"
          className="p-1.5 rounded-[6px] text-text-tertiary hover:text-text-primary hover:bg-ink/[0.06] transition-colors duration-100"
        >
          <Icon name="paperclip" className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          aria-label="Agent settings"
          className="flex items-center gap-1 h-6 px-2 rounded-[7px] text-[12px] transition-colors duration-100 min-w-0 max-w-[22rem] text-text-secondary hover:text-text-primary hover:bg-ink/[0.06]"
        >
          <span className="overflow-hidden whitespace-nowrap">{model}</span>
          <Icon name="caret-down" className="w-3 h-3 shrink-0 opacity-60" />
        </button>
        {sandbox && (
          <button type="button" className={chip}>
            <span
              className="status-dot inline-flex items-center justify-center shrink-0"
              style={
                {
                  '--status-dot-size': '6px',
                  '--status-ring-color': 'color-mix(in srgb, var(--color-ansi-blue) 60%, transparent)',
                } as CSSProperties
              }
            >
              <span className="status-dot-fill rounded-full" style={{ background: 'var(--color-text-tertiary)' }} />
            </span>
            {sandbox}
          </button>
        )}
        {mcp && (
          <button type="button" aria-label="MCP servers" className={chip}>
            <Icon name="cube" className="w-3.5 h-3.5" />
            {mcp}
          </button>
        )}
        <span className="flex-1" />
        <ContextUsage usage={usage} className="mr-1.5 p-0.5" />
        {busy && (
          <button
            type="button"
            aria-label="Stop"
            className="p-1.5 rounded-full bg-ink/[0.08] text-text-primary hover:bg-ink/[0.14] transition-colors duration-100"
          >
            <Icon name="stop" className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label="Send"
          disabled={!typed.trim()}
          className="p-1.5 rounded-full bg-accent text-accent-ink disabled:opacity-30 transition-opacity duration-100"
        >
          <Icon name="arrow-up" className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
