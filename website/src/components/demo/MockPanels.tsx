import { useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';

/* ─── Plan ────────────────────────────────────────────────────────── */

export interface PlanFixture {
  filename: string;
  body: ReactNode;
}

interface DiffFile {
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

interface DiffFixture {
  files: DiffFile[];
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

export interface PanelFixtures {
  plan?: PlanFixture;
  diff?: DiffFixture;
  preview?: PreviewFixture;
}

/* ─── Shared chrome ───────────────────────────────────────────────── */

/** The app's floating panel: bevelled glass on terminal-bg. */
export function FloatingPanel({
  children,
  className = '',
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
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

/* ─── Diff panel ──────────────────────────────────────────────────── */

export function MockDiffPanel({
  fixture,
  compact = false,
  onClose,
}: {
  fixture: DiffFixture;
  /** Split view: the file tree stays collapsed so the diff keeps its width. */
  compact?: boolean;
  onClose: () => void;
}) {
  const totalAdds = fixture.files.reduce((s, f) => s + f.additions, 0);
  const totalDels = fixture.files.reduce((s, f) => s + f.deletions, 0);
  const count = fixture.files.length;
  const untracked = fixture.files.filter((f) => f.status === '?').length;
  let stats = `${count} file${count !== 1 ? 's' : ''}`;
  if (untracked > 0) stats += ` (${untracked} untracked)`;
  if (totalAdds > 0) stats += ` +${totalAdds}`;
  if (totalDels > 0) stats += ` -${totalDels}`;

  return (
    <div className={`${PANEL_CHROME} !flex-row`}>
      {count > 0 && !compact && (
        <>
          <div className="shrink-0 overflow-y-auto py-2" style={{ width: 200 }}>
            {fixture.files.map((file) => {
              const name = file.path.split('/').pop() ?? file.path;
              return (
                <div
                  key={file.path}
                  className="flex items-center gap-1.5 py-1 pl-3 pr-3 text-[13px] transition-colors duration-150 ease-out hover:bg-ink/5 text-text-secondary"
                  title={file.path}
                >
                  <Icon name={statusIcon(file.status)} className={`w-4 h-4 ${statusColor(file.status)}`} />
                  <span className="flex-1 min-w-0 truncate">{name}</span>
                  <span className="shrink-0 font-mono text-[13px]">
                    {file.additions > 0 && <span className="text-diff-added">+{file.additions}</span>}
                    {file.additions > 0 && file.deletions > 0 && ' '}
                    {file.deletions > 0 && <span className="text-diff-removed">-{file.deletions}</span>}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="pane-seam relative w-px shrink-0" />
        </>
      )}
      <div className="relative flex-1 flex flex-col min-w-0 overflow-hidden">
        <div className="pane-ledge over-well relative z-30 px-3 py-2 text-sm text-ink/70 flex items-center gap-2 shrink-0">
          <PanelHeaderButton aria-label={compact ? 'Show the file list' : 'Hide the file list'}>
            <Icon name={compact ? 'caret-right' : 'caret-left'} />
          </PanelHeaderButton>
          <span className="inline-flex items-center h-7 bg-background-secondary glass-bevel relative border border-bezel rounded-[12px] overflow-hidden">
            <span className="h-full px-2.5 flex items-center gap-1.5 font-sans text-[13px] font-medium text-text-secondary">
              vs main
              <Icon name="caret-down" className="w-3 h-3 shrink-0" />
            </span>
          </span>
          <span className="ml-auto min-w-0 truncate text-xs text-text-tertiary">{stats}</span>
          <PanelHeaderButton aria-label="Full width">
            <Icon name="arrows-out-line-horizontal" />
          </PanelHeaderButton>
          <PanelHeaderButton aria-label="Close panel" onClick={onClose}>
            <Icon name="x" />
          </PanelHeaderButton>
        </div>
        <div className="diff-well diff-list flex-1 overflow-auto pb-3">
          {count === 0 ? (
            <div className="flex-1 h-full flex flex-col items-center justify-center text-text-tertiary gap-2">
              No changes
            </div>
          ) : (
            fixture.files.map((file) => <DiffFileCard key={file.path} file={file} />)
          )}
        </div>
      </div>
    </div>
  );
}

function DiffFileCard({ file }: { file: DiffFile }) {
  const cut = file.path.lastIndexOf('/');
  const dir = cut === -1 ? '' : file.path.slice(0, cut + 1);
  const base = cut === -1 ? file.path : file.path.slice(cut + 1);
  return (
    <div className="diff-card mx-6 rounded-[14px] border border-bezel bg-diff-card overflow-clip">
      <div className="pane-ledge sticky top-0 z-10 flex items-center gap-2 px-4 h-9 bg-terminal-surface">
        <span
          className="shrink-0 w-4 h-4 rounded border border-ink/25 text-transparent flex items-center justify-center [&>svg]:w-3 [&>svg]:h-3"
          aria-hidden="true"
        >
          <Icon name="check" />
        </span>
        <span className="flex-1 min-w-0 truncate font-mono text-[13px]" title={file.path}>
          <span className="text-ink/35">{dir}</span>
          <span className="text-ink/90">{base}</span>
        </span>
        <span className={`shrink-0 text-[10px] px-1 py-px rounded font-medium ${statusBadge(file.status)}`}>
          {statusLabel(file.status)}
        </span>
        <span className="shrink-0 font-mono text-[11px]">
          {file.additions > 0 && <span className="text-diff-added">+{file.additions}</span>}
          {file.additions > 0 && file.deletions > 0 && ' '}
          {file.deletions > 0 && <span className="text-diff-removed">-{file.deletions}</span>}
        </span>
      </div>
      {file.hunks.length === 0 ? (
        <div className="px-4 py-6 text-center font-mono text-[11px] text-text-tertiary">File deleted</div>
      ) : (
        file.hunks.map((hunk, i) => (
          <div key={i}>
            <HunkHeader header={hunk.header} first={i === 0} />
            {hunk.lines.map((line, j) => (
              <DiffLineRow key={j} line={line} />
            ))}
          </div>
        ))
      )}
    </div>
  );
}

function HunkHeader({ header, first }: { header: string; first: boolean }) {
  const match = /^(@@[^@]*@@)\s*(.*)$/.exec(header);
  const range = match?.[1] ?? header;
  const context = match?.[2] ?? '';
  return (
    <div
      className={`flex items-center gap-3 py-1 pr-4 font-mono text-xs ${first ? '' : 'border-t border-ink/[0.06]'}`}
      style={{ paddingLeft: '100px' }}
    >
      <span className="shrink-0 text-ink/25">{range}</span>
      {context && <span className="truncate text-ink/45">{context}</span>}
    </div>
  );
}

/* The app tokenizes diffs with shiki's github-dark theme; loading shiki's
   WASM for a handful of fixed fixture lines isn't worth it, so this colors
   the same token classes with the same palette by regex. */
const GITHUB_DARK = {
  comment: '#8b949e',
  string: '#a5d6ff',
  constant: '#79c0ff',
  tag: '#7ee787',
  func: '#d2a8ff',
  keyword: '#ff7b72',
} as const;

const TOKEN_RE = new RegExp(
  [
    /(?<comment>\/\/.*$)/.source,
    /(?<string>'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/.source,
    /(?<constant>\b(?:\d+(?:\.\d+)?|true|false|null|undefined)\b|\b[A-Za-z_$][\w$]*(?=\s*:))/.source,
    /(?<tag><\/?[A-Z][A-Za-z0-9]*)/.source,
    /(?<keyword>\b(?:import|export|from|const|let|var|function|return|new|type|interface|extends|async|await|if|else|for|of|in|void|typeof|class|default)\b)/
      .source,
    /(?<func>\b[A-Za-z_$][\w$]*(?=\())/.source,
  ].join('|'),
  'gm',
);

function highlightTsx(content: string): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of content.matchAll(TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > cursor) parts.push(content.slice(cursor, index));
    const kind = Object.entries(match.groups ?? {}).find(([, v]) => v != null)?.[0] as
      keyof typeof GITHUB_DARK | undefined;
    parts.push(
      kind ? (
        <span key={index} style={{ color: GITHUB_DARK[kind] }}>
          {match[0]}
        </span>
      ) : (
        match[0]
      ),
    );
    cursor = index + match[0].length;
  }
  if (cursor < content.length) parts.push(content.slice(cursor));
  return parts;
}

function DiffLineRow({ line }: { line: DiffLine }) {
  const lineBg =
    line.type === 'addition' ? 'bg-diff-added/10' : line.type === 'deletion' ? 'bg-diff-removed/[0.08]' : '';
  const gutterBg =
    line.type === 'addition'
      ? 'bg-diff-added/[0.12]'
      : line.type === 'deletion'
        ? 'bg-diff-removed/10'
        : 'bg-terminal-inset';
  const prefixColor =
    line.type === 'addition' ? 'text-diff-added' : line.type === 'deletion' ? 'text-diff-removed' : 'text-transparent';
  return (
    <div className={`relative flex font-mono text-sm leading-normal ${lineBg}`}>
      <span className={`flex shrink-0 select-none sticky left-0 z-[1] ${gutterBg} border-r border-ink/[0.07]`}>
        <span className="w-[44px] px-2 text-right text-ink/25">{line.oldNo ?? ''}</span>
        <span className="w-[44px] px-2 text-right text-ink/25">{line.newNo ?? ''}</span>
      </span>
      <span className="flex-1 pl-2 pr-12 whitespace-pre-wrap break-words">
        <span className={`inline-block w-4 select-none ${prefixColor}`}>
          {line.type === 'context' ? ' ' : line.type === 'addition' ? '+' : '-'}
        </span>
        <span className="text-diff-fg">{highlightTsx(line.content)}</span>
      </span>
    </div>
  );
}

function statusIcon(s: DiffFile['status']): string {
  switch (s) {
    case 'A':
    case '?':
      return 'file-plus';
    case 'D':
      return 'file-minus';
    case 'R':
      return 'file-text';
    default:
      return 'file-dashed';
  }
}

function statusColor(s: DiffFile['status']): string {
  switch (s) {
    case 'A':
      return 'text-vcs-added';
    case 'D':
      return 'text-vcs-deleted';
    case 'R':
      return 'text-vcs-renamed';
    case '?':
      return 'text-vcs-modified';
    default:
      return 'text-ink/50';
  }
}

function statusBadge(s: DiffFile['status']): string {
  switch (s) {
    case 'A':
      return 'bg-vcs-added/15 text-vcs-added';
    case 'D':
      return 'bg-vcs-deleted/15 text-vcs-deleted';
    case 'R':
      return 'bg-vcs-renamed/15 text-vcs-renamed';
    case '?':
      return 'bg-vcs-modified/15 text-vcs-modified';
    default:
      return 'bg-ink/[0.06] text-ink/40';
  }
}

function statusLabel(s: DiffFile['status']): string {
  switch (s) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case '?':
      return 'untracked';
    default:
      return 'modified';
  }
}
