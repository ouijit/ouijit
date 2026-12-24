import { useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';

/* ─── Plan ────────────────────────────────────────────────────────── */

export interface PlanFixture {
  filename: string;
  body: ReactNode;
}

export interface DiffFile {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | '?';
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

interface DiffLine {
  type: 'context' | 'addition' | 'deletion';
  content: string;
  oldNo?: number;
  newNo?: number;
}

export interface PreviewFixture {
  url: string;
  /** The page's own title, which names its tab; the host where it has none. */
  title?: string;
  /** Rendered content shown inside the fake browser viewport. */
  page: ReactNode;
  /** Where the address opens when clicked, in a new tab. */
  href?: string;
}

/* ─── Shared chrome ───────────────────────────────────────────────── */

/** The app's floating panel: bevelled glass on terminal-bg. */
export function FloatingPanel({
  children,
  className = '',
  style,
  hidden,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  hidden?: boolean;
}) {
  return (
    <div
      hidden={hidden}
      className={`glass-bevel relative rounded-[14px] border border-bezel-panel overflow-hidden ${className}`}
      style={{ background: 'var(--color-terminal-bg)', boxShadow: 'var(--shadow-panel)', ...style }}
    >
      {children}
    </div>
  );
}

// Panels are flush panes: they fill the card body edge to edge and let the
// card's own rounding clip their corners, exactly like the app's panel slot.
const PANEL_CHROME = 'flex flex-col absolute inset-0 overflow-hidden bg-terminal-bg';

const PANEL_HEADER_BUTTON =
  'w-7 h-7 flex items-center justify-center p-0 bg-transparent border-none rounded-md text-ink/60 shrink-0 transition-all duration-150 ease-out hover:bg-ink/10 hover:text-ink/90 [&>svg]:w-3.5 [&>svg]:h-3.5';

const TITLE_FADE = 'linear-gradient(to right, black calc(100% - 16px), transparent)';

function PanelHeaderButton({
  children,
  onClick,
  className = PANEL_HEADER_BUTTON,
  ...rest
}: {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  'aria-label'?: string;
}) {
  return (
    <button
      {...rest}
      className={className}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}

/* ─── Plan panel ──────────────────────────────────────────────────── */

export interface PanelTabFixture {
  key: string;
  icon: string;
  /** A browser tab's page icon, shown in place of `icon` as the app's PanelTabs does. */
  favicon?: string;
  title: string;
  body: ReactNode;
  /** Not opened yet: no tab, but the body is already mounted and loading. */
  pending?: boolean;
}

/**
 * Several panels in one split, as the app's PanelTabs draws them. Every tab's
 * body stays mounted and the inactive ones are only faded out, so a page in a
 * tab has loaded before the tab is first shown.
 */
export function MockTabbedPanel({
  tabs,
  active,
  onSelect,
}: {
  tabs: PanelTabFixture[];
  active: string;
  onSelect?: (key: string) => void;
}) {
  return (
    <div className={PANEL_CHROME}>
      <div className="h-10 flex items-center gap-0.5 px-2 shrink-0">
        <div role="tablist" aria-label="Panels" className="flex items-center gap-1 min-w-0 flex-1 overflow-hidden">
          {tabs.map((tab, i) => {
            if (tab.pending) return null;
            const on = tab.key === active;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onSelect?.(tab.key)}
                className={`h-7 flex-[1_1_0] min-w-[112px] max-w-[200px] flex items-center gap-1.5 pl-2 pr-1 rounded-md border-none text-[13px] text-left transition-colors duration-150 ${
                  i > 0 ? 'panel-tab-enter' : ''
                } ${on ? 'bg-ink/[0.1] text-ink/90' : 'bg-ink/[0.04] text-ink/55 hover:text-ink/80 hover:bg-ink/[0.07]'}`}
              >
                {tab.favicon ? (
                  <Favicon src={tab.favicon} fallback={tab.icon} active={on} />
                ) : (
                  <Icon name={tab.icon} className={`w-3.5 h-3.5 shrink-0 ${on ? 'text-ink/70' : 'text-ink/40'}`} />
                )}
                <span className="flex-1 min-w-0 overflow-hidden whitespace-nowrap" style={{ maskImage: TITLE_FADE }}>
                  {tab.title}
                </span>
                <span
                  className={`w-5 h-5 shrink-0 flex items-center justify-center rounded-full [&>svg]:w-3 [&>svg]:h-3 ${
                    on ? 'opacity-70' : 'opacity-40'
                  }`}
                >
                  <Icon name="x" />
                </span>
              </button>
            );
          })}
          <PanelHeaderButton aria-label="New tab">
            <Icon name="plus" />
          </PanelHeaderButton>
        </div>
        <PanelHeaderButton aria-label="Full width">
          <Icon name="arrows-out-line-horizontal" />
        </PanelHeaderButton>
        <PanelHeaderButton aria-label="Hide">
          <Icon name="minus" />
        </PanelHeaderButton>
      </div>
      <div className="relative flex-1 min-h-0">
        {tabs.map((tab) => (
          <div
            key={tab.key}
            aria-hidden={tab.key !== active}
            className="flex flex-col transition-opacity duration-[250ms] ease-out motion-reduce:transition-none"
            style={{
              position: 'absolute',
              inset: 0,
              opacity: tab.key === active ? 1 : 0,
              pointerEvents: tab.key === active ? undefined : 'none',
            }}
          >
            {tab.body}
          </div>
        ))}
      </div>
    </div>
  );
}

function Favicon({ src, fallback, active }: { src: string; fallback: string; active: boolean }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (broken === src)
    return <Icon name={fallback} className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-ink/70' : 'text-ink/40'}`} />;
  return (
    <img
      src={src}
      alt=""
      className="w-3.5 h-3.5 shrink-0 rounded-[3px] object-contain"
      onError={() => setBroken(src)}
    />
  );
}

export function PlanBody({ fixture }: { fixture: PlanFixture }) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
      <div className="app-markdown plan-markdown">{fixture.body}</div>
    </div>
  );
}

/** A script's or shell's output, as its tab shows it. */
export function ShellBody({ children }: { children: ReactNode }) {
  return (
    <div className="flex-1 min-h-0 overflow-hidden px-4 py-3 font-mono text-[12.5px] leading-[1.6] text-ink/80 whitespace-pre">
      {children}
    </div>
  );
}

export function PreviewBody({ fixture }: { fixture: PreviewFixture }) {
  return (
    <>
      <div className="flex items-center gap-1 px-2 pb-1.5 shrink-0">
        <span className={`${PANEL_HEADER_BUTTON} !text-ink/20`} aria-hidden="true">
          <Icon name="arrow-left" />
        </span>
        <span className={`${PANEL_HEADER_BUTTON} !text-ink/20`} aria-hidden="true">
          <Icon name="arrow-right" />
        </span>
        <PanelHeaderButton aria-label="Reload">
          <Icon name="arrows-clockwise" />
        </PanelHeaderButton>
        {fixture.href ? (
          <a
            href={fixture.href}
            target="_blank"
            rel="noopener"
            className="text-[13px] !text-ink/60 hover:!text-ink/85 truncate flex-1 min-w-0 font-mono py-0.5 px-2 transition-colors duration-150"
          >
            {fixture.url}
          </a>
        ) : (
          <span className="text-[13px] text-ink/60 truncate flex-1 min-w-0 font-mono py-0.5 px-2">{fixture.url}</span>
        )}
      </div>
      <div className="flex-1 relative overflow-hidden bg-[var(--color-terminal-bg)]">{fixture.page}</div>
    </>
  );
}
