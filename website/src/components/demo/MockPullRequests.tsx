import type { ReactNode } from 'react';
import { Icon } from '../../ouijit-ui/components/terminal/Icon';

/**
 * The pull request inbox from the app's PullRequestsPanel, rendered from
 * fixtures. Class strings are lifted from the app components so the two stay
 * comparable side by side.
 */

interface PrRowFixture {
  number: number;
  title: string;
  author: string;
  branch: string;
  updated: string;
  additions: number;
  deletions: number;
  state: 'open' | 'merged';
  drafts?: number;
  task?: number;
}

const GROUPS: Array<{ label: string; rows: PrRowFixture[] }> = [
  {
    label: 'Needs your review',
    rows: [
      {
        number: 486,
        title: 'Speed up search index build',
        author: 'mara-oduya',
        branch: 'speed-search-index',
        updated: '2 hours ago',
        additions: 182,
        deletions: 54,
        state: 'open',
        drafts: 3,
        task: 99,
      },
    ],
  },
  {
    label: 'Authored',
    rows: [
      {
        number: 482,
        title: 'Refactor billing webhook router',
        author: 'prentice',
        branch: 'billing-webhook-router',
        updated: '5 hours ago',
        additions: 214,
        deletions: 96,
        state: 'open',
        task: 98,
      },
    ],
  },
  {
    label: 'Everything else',
    rows: [
      {
        number: 488,
        title: 'Add rate limiting to the public API',
        author: 'jkataja',
        branch: 'api-rate-limits',
        updated: '30 minutes ago',
        additions: 96,
        deletions: 8,
        state: 'open',
      },
    ],
  },
];

const ACTIVE = 486;
const PULL_COUNT = GROUPS.reduce((n, g) => n + g.rows.length, 0);

/** The inbox: which pull requests are waiting on you, which are yours, and how
 *  many notes are unsent on each. */
export function Sidebar() {
  return (
    <div className="w-[320px] shrink-0 flex flex-col overflow-hidden">
      <div className="shrink-0 flex flex-col">
        <nav className="flex items-stretch gap-4 pane-ledge h-12 px-3 items-center">
          <Tab active count={PULL_COUNT}>
            Pull requests
          </Tab>
          <Tab count={3}>Issues</Tab>
        </nav>
        <div className="px-3 py-2">
          <label className="flex items-center gap-2 h-9 px-3 rounded-full bg-ink/[0.05] focus-within:bg-ink/[0.08] transition-colors duration-150">
            <Icon name="magnifying-glass" className="w-4 h-4 shrink-0 text-text-tertiary" />
            <input
              placeholder="Search pull requests"
              className="flex-1 min-w-0 bg-transparent border-none outline-none text-sm text-text-primary placeholder:text-text-tertiary"
            />
          </label>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto pb-4">
        {GROUPS.map(({ label, rows }) => (
          <section key={label} className="pt-3">
            <div className="px-4 pb-1 text-[13px] text-text-tertiary">{label}</div>
            {rows.map((pr) => (
              <PullRequestRow key={pr.number} pr={pr} active={pr.number === ACTIVE} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

function Tab({ active, count, children }: { active?: boolean; count?: number; children: ReactNode }) {
  return (
    <span
      className={`flex items-center gap-1.5 px-0.5 border-b-2 -mb-px text-[13px] font-medium transition-colors duration-150 ${
        active ? 'border-accent text-text-primary' : 'border-transparent text-text-tertiary hover:text-text-secondary'
      }`}
    >
      {children}
      {count != null && count > 0 && <span className="opacity-50 tabular-nums">{count}</span>}
    </span>
  );
}

function PullRequestRow({ pr, active }: { pr: PrRowFixture; active: boolean }) {
  return (
    <div
      className={`group relative w-full px-4 py-2 flex flex-col gap-0.5 transition-colors duration-100 ${
        active ? 'bg-ink/[0.07]' : 'hover:bg-ink/[0.04]'
      }`}
    >
      <span className="flex items-baseline gap-2 text-left">
        <span className="flex-1 min-w-0 truncate text-[15px] text-text-primary">{pr.title}</span>
        <span className="shrink-0 text-[13px] text-text-tertiary">{pr.updated}</span>
      </span>
      {/* Everything after the branch is a fixed cost, so the two names are what
          gives way — the row is as narrow as the list is dragged. */}
      <span className="flex items-center gap-2 min-w-0 overflow-hidden text-[13px] text-text-tertiary">
        <Icon
          name={pr.state === 'merged' ? 'git-merge' : 'git-pull-request'}
          className={`w-3.5 h-3.5 shrink-0 ${pr.state === 'merged' ? 'text-vcs-renamed' : 'text-vcs-added'}`}
        />
        <MockAvatar login={pr.author} size={16} />
        <span className="min-w-0 truncate">{pr.author}</span>
        {/* Gives way first, and by six times as much: a branch is the one name
            here a reader can do without. */}
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]" style={{ flexShrink: 6 }}>
          {pr.branch}
        </span>
        {pr.drafts != null && pr.drafts > 0 && <span className="shrink-0 text-accent">{pr.drafts} unsent</span>}
        {pr.task != null && <span className="shrink-0 font-mono text-[12px] text-text-tertiary">T-{pr.task}</span>}
        <span className="shrink-0 font-mono text-[12px] tabular-nums">
          <span className="text-diff-added">+{pr.additions}</span>{' '}
          <span className="text-diff-removed">-{pr.deletions}</span>
        </span>
      </span>
    </div>
  );
}

/** The app Avatar's initial fallback: a stable tinted circle per login. */
function MockAvatar({ login, size, className = '' }: { login: string; size: number; className?: string }) {
  let hash = 0;
  for (let i = 0; i < login.length; i++) hash = (hash * 31 + login.charCodeAt(i)) % 360;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full overflow-hidden select-none ${className}`}
      style={{
        width: size,
        height: size,
        background: `color-mix(in srgb, hsl(${hash} 55% 55%) 30%, transparent)`,
      }}
      title={login}
    >
      <span
        aria-hidden
        className="font-sans font-medium leading-none text-ink/70"
        style={{ fontSize: Math.max(9, Math.round(size * 0.45)) }}
      >
        {login[0].toUpperCase()}
      </span>
    </span>
  );
}
