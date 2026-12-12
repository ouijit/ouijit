import { useState, type ReactNode } from 'react';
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

/* ─── Per-terminal fixtures ───────────────────────────────────────── */

const ONBOARDING_PLAN_BODY: ReactNode = (
  <>
    <h1>Rework onboarding flow</h1>
    <p>
      Split the onboarding into a three-step stepper so that users can leave and resume without losing progress, and so
      we can drop the legacy <code>WelcomeIntro</code> wall of text.
    </p>
    <h2>Steps</h2>
    <ul>
      <li>
        <input type="checkbox" checked readOnly /> Sketch the new stepper shell in{' '}
        <code>src/onboarding/Stepper.tsx</code>
      </li>
      <li>
        <input type="checkbox" checked readOnly /> Persist progress per-account via the{' '}
        <code>useOnboardingProgress</code> hook
      </li>
      <li>
        <input type="checkbox" readOnly /> Move <code>WelcomeIntro</code> copy into a single intro step and retire the
        old screen
      </li>
      <li>
        <input type="checkbox" readOnly /> Wire the &ldquo;back&rdquo; affordance on every step except the first
      </li>
      <li>
        <input type="checkbox" readOnly /> Update the integration test in <code>onboarding.test.tsx</code>
      </li>
    </ul>
    <h2>Notes</h2>
    <p>
      Saved progress lives on the user record, not in <code>localStorage</code>, so signing in on a fresh device picks
      up where the previous one left off. The hook reads/writes via the existing <code>account.preferences</code>{' '}
      column.
    </p>
    <blockquote>
      <p>
        Don&rsquo;t reuse the legal-consent dialog from billing here. The product team wants the onboarding to feel like
        its own surface, not a pop-up.
      </p>
    </blockquote>
  </>
);

const ONBOARDING_DIFF: DiffFixture = {
  files: [
    {
      path: 'src/onboarding/Stepper.tsx',
      status: 'M',
      additions: 92,
      deletions: 14,
      hunks: [
        {
          header: '@@ -1,8 +1,12 @@ Stepper container',
          lines: [
            { type: 'context', content: "import { useEffect, useState } from 'react';", oldNo: 1, newNo: 1 },
            { type: 'context', content: "import { Step } from './Step';", oldNo: 2, newNo: 2 },
            {
              type: 'addition',
              content: "import { useOnboardingProgress } from './useOnboardingProgress';",
              newNo: 3,
            },
            { type: 'context', content: '', oldNo: 3, newNo: 4 },
            { type: 'deletion', content: 'export function Stepper() {', oldNo: 4 },
            { type: 'addition', content: 'export function Stepper({ accountId }: { accountId: string }) {', newNo: 5 },
            { type: 'deletion', content: '  const [step, setStep] = useState(0);', oldNo: 5 },
            { type: 'addition', content: '  const { step, setStep } = useOnboardingProgress(accountId);', newNo: 6 },
            { type: 'context', content: '  const total = 3;', oldNo: 6, newNo: 7 },
            { type: 'context', content: '', oldNo: 7, newNo: 8 },
            { type: 'context', content: '  return (', oldNo: 8, newNo: 9 },
          ],
        },
      ],
    },
    {
      path: 'src/onboarding/useOnboardingProgress.ts',
      status: 'A',
      additions: 38,
      deletions: 0,
      hunks: [
        {
          header: '@@ -0,0 +1,38 @@',
          lines: [
            { type: 'addition', content: "import { useEffect, useState } from 'react';", newNo: 1 },
            { type: 'addition', content: "import { api } from '../api';", newNo: 2 },
            { type: 'addition', content: '', newNo: 3 },
            { type: 'addition', content: 'export function useOnboardingProgress(accountId: string) {', newNo: 4 },
            { type: 'addition', content: '  const [step, setStepState] = useState(0);', newNo: 5 },
            { type: 'addition', content: '', newNo: 6 },
            { type: 'addition', content: '  useEffect(() => {', newNo: 7 },
            { type: 'addition', content: '    api.preferences.get(accountId).then((p) => {', newNo: 8 },
            { type: 'addition', content: '      setStepState(p.onboardingStep ?? 0);', newNo: 9 },
            { type: 'addition', content: '    });', newNo: 10 },
            { type: 'addition', content: '  }, [accountId]);', newNo: 11 },
          ],
        },
      ],
    },
    {
      path: 'src/onboarding/WelcomeIntro.tsx',
      status: 'D',
      additions: 0,
      deletions: 64,
      hunks: [],
    },
  ],
};

const ONBOARDING_PREVIEW: PreviewFixture = {
  url: 'http://localhost:5173/onboarding',
  page: <OnboardingPreviewPage />,
};

/** The panels open beside the Review section's onboarding task. */
export const ONBOARDING_PANELS: PanelFixtures = {
  plan: { filename: 'plan.md', body: ONBOARDING_PLAN_BODY },
  diff: ONBOARDING_DIFF,
  preview: ONBOARDING_PREVIEW,
};

/* ─── Shared chrome ───────────────────────────────────────────────── */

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
  /** A script or shell, marked by its state in place of an icon as the app's PanelTabs does. */
  runner?: RunnerState;
}

type RunnerState = 'running' | 'failed' | 'stopped';

const RUNNER_COLOR: Record<RunnerState, string> = {
  running: 'var(--color-status-ready)',
  failed: 'var(--color-ansi-red)',
  stopped: 'color-mix(in srgb, var(--color-ink) 30%, transparent)',
};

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
                {tab.runner ? (
                  <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: RUNNER_COLOR[tab.runner] }} />
                  </span>
                ) : tab.favicon ? (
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

/* ─── Preview panel ───────────────────────────────────────────────── */

function OnboardingPreviewPage() {
  return (
    <div className="w-full h-full flex flex-col bg-[#fafafa] text-[#0a0a0c] font-sans overflow-hidden">
      <div className="px-6 py-3 border-b border-black/10 flex items-center gap-3">
        <div className="w-6 h-6 rounded-md bg-gradient-to-br from-accent to-[#9af0c0]" />
        <span className="text-[12px] font-medium">Constellation</span>
        <div className="ml-auto text-[11px] text-black/40">Step 2 of 3</div>
      </div>
      <div className="flex-1 flex flex-col items-center px-8 pt-6 pb-3 overflow-hidden min-h-0">
        <div className="text-[15px] font-semibold mb-1">Pick a workspace name</div>
        <div className="text-[11px] text-black/55 mb-4">You can change this later in settings.</div>
        <div className="w-full max-w-[320px] flex flex-col gap-3">
          <div>
            <div className="text-[10px] uppercase tracking-wide text-black/45 mb-1">Workspace name</div>
            <div className="px-2.5 py-1.5 rounded border border-accent/60 bg-white text-[12px] ring-[3px] ring-accent/15">
              Northwind
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wide text-black/45 mb-1">Subdomain</div>
            <div className="flex items-center px-2.5 py-1.5 rounded border border-black/15 bg-white text-[12px] gap-1">
              <span className="text-black/85">northwind</span>
              <span className="text-black/40">.constellation.app</span>
            </div>
          </div>
          <div className="flex items-center justify-between mt-2">
            <button className="px-3 py-1.5 rounded text-[11px] text-black/60 bg-transparent border border-black/15">
              Back
            </button>
            <button className="px-3 py-1.5 rounded text-[11px] text-accent-ink bg-accent border-none">Continue</button>
          </div>
        </div>
      </div>
    </div>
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
