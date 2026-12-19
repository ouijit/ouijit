export type Stage = 'todo' | 'in_progress' | 'in_review' | 'done';
export type Kind = 'task' | 'chat' | 'terminal';
/** What a row wants from you, if anything. */
export type Attention = 'approval' | 'finished' | 'failed' | 'review';
export type Activity = 'working' | 'idle';

export interface Project {
  id: string;
  name: string;
  initials: string;
  color: string;
  machine: string;
  todo: number;
  /** Seen on a machine but never added here. */
  unknown?: boolean;
  path?: string;
}

export interface Session {
  kind: 'agent' | 'chat' | 'terminal';
  label: string;
  activity: Activity;
  attention?: Attention;
  /** One line on what it wants: the command to approve, the hook that failed. */
  detail?: string;
}

export interface Item {
  id: string;
  kind: Kind;
  project?: string;
  number?: number;
  title: string;
  stage?: Stage;
  sessions: Session[];
  /** Minutes since anything happened. */
  ago: number;
  pinned?: boolean;
  diff?: string;
}

export const MACHINES = [
  { id: 'local', name: 'This Mac' },
  { id: 'night-shift', name: 'night-shift' },
];

export const PROJECTS: Project[] = [
  { id: 'ouijit', name: 'ouijit', initials: 'O', color: '#5b5bd6', machine: 'local', todo: 23 },
  { id: 'meza', name: 'meza', initials: 'M', color: '#d6409f', machine: 'local', todo: 6 },
  { id: 'amulet', name: 'amulet', initials: 'A', color: '#12a594', machine: 'local', todo: 9 },
  { id: 'scratch-editor', name: 'scratch-editor', initials: 'SE', color: '#e5484d', machine: 'local', todo: 3 },
  { id: 'heckasick', name: 'heckasick', initials: 'H', color: '#f76b15', machine: 'local', todo: 2 },
  { id: 'prntc', name: 'prntc', initials: 'P', color: '#3e63dd', machine: 'local', todo: 5 },
  { id: 'odd-jobs', name: 'Odd jobs', initials: 'OJ', color: '#8e8c99', machine: 'night-shift', todo: 4 },
  {
    id: 'rex-pane',
    name: 'rex-pane',
    initials: 'R',
    color: '#5e5e66',
    machine: 'night-shift',
    todo: 0,
    unknown: true,
    path: 'ssh://prentice@night-shift/~/src/rex-pane',
  },
];

export const ITEMS: Item[] = [
  {
    id: 'planchette',
    kind: 'chat',
    title: 'Planchette',
    sessions: [{ kind: 'chat', label: 'Planchette', activity: 'working' }],
    ago: 0,
    pinned: true,
  },
  {
    id: 'spectre',
    kind: 'chat',
    title: 'Spectre',
    sessions: [{ kind: 'chat', label: 'Spectre', activity: 'idle', attention: 'finished', detail: 'Merged 3 PRs into 660' }],
    ago: 14,
    pinned: true,
  },
  {
    id: 'release-notes',
    kind: 'chat',
    title: 'Release notes for 1.13',
    sessions: [{ kind: 'chat', label: 'Release notes for 1.13', activity: 'idle' }],
    ago: 1500,
  },
  {
    id: 't660',
    kind: 'task',
    project: 'ouijit',
    number: 660,
    title: 'ouid: background server for persistent sessions',
    stage: 'in_progress',
    sessions: [
      { kind: 'agent', label: 'claude', activity: 'idle', attention: 'approval', detail: 'npm run test:full' },
      { kind: 'terminal', label: 'npm run dev', activity: 'working' },
    ],
    ago: 2,
    pinned: true,
  },
  {
    id: 't681',
    kind: 'task',
    project: 'ouijit',
    number: 681,
    title: 'Sidebar redesign',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'working' }],
    ago: 0,
  },
  {
    id: 't674',
    kind: 'task',
    project: 'ouijit',
    number: 674,
    title: 'Fast resume with many tasks',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'idle', attention: 'finished', detail: 'Restored 48 tasks in 0.9s' }],
    ago: 6,
  },
  {
    id: 't671',
    kind: 'task',
    project: 'ouijit',
    number: 671,
    title: 'Let ouijit ask open a URL',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'codex', activity: 'idle', attention: 'failed', detail: 'continue hook exited 1' }],
    ago: 12,
  },
  {
    id: 't668',
    kind: 'task',
    project: 'ouijit',
    number: 668,
    title: 'Restyle panes to feel like Superlogical Rex',
    stage: 'in_review',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'idle', attention: 'review' }],
    ago: 58,
    diff: '+412 −96',
  },
  {
    id: 't655',
    kind: 'task',
    project: 'ouijit',
    number: 655,
    title: 'Fold work lines in the chat transcript',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'idle' }],
    ago: 190,
  },
  {
    id: 'ouijit-chat',
    kind: 'chat',
    project: 'ouijit',
    title: 'Why does resume block on git status?',
    sessions: [{ kind: 'chat', label: 'chat', activity: 'idle' }],
    ago: 300,
  },
  {
    id: 'ouijit-term',
    kind: 'terminal',
    project: 'ouijit',
    title: 'zsh',
    sessions: [{ kind: 'terminal', label: 'zsh', activity: 'idle' }],
    ago: 420,
  },
  {
    id: 'm112',
    kind: 'task',
    project: 'meza',
    number: 112,
    title: 'PR watcher: review and follow up on meza PRs',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'working' }],
    ago: 1,
  },
  {
    id: 'm109',
    kind: 'task',
    project: 'meza',
    number: 109,
    title: 'Seed staging with real menus',
    stage: 'in_review',
    sessions: [],
    ago: 2900,
    diff: '+88 −12',
  },
  {
    id: 'a48',
    kind: 'task',
    project: 'amulet',
    number: 48,
    title: 'Nested claude fails on SHIM_VISITED',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'idle', attention: 'finished', detail: 'Unset it in the shell blocks' }],
    ago: 22,
  },
  {
    id: 'a45',
    kind: 'task',
    project: 'amulet',
    number: 45,
    title: 'Codex driver',
    stage: 'in_progress',
    sessions: [],
    ago: 1400,
  },
  {
    id: 's17',
    kind: 'task',
    project: 'scratch-editor',
    number: 17,
    title: 'Vim motions in the scratch buffer',
    stage: 'in_progress',
    sessions: [],
    ago: 5800,
  },
  {
    id: 'h8',
    kind: 'task',
    project: 'heckasick',
    number: 8,
    title: 'Booking form copy',
    stage: 'in_review',
    sessions: [],
    ago: 4300,
    diff: '+31 −40',
  },
  {
    id: 'p-term',
    kind: 'terminal',
    project: 'prntc',
    title: 'astro dev',
    sessions: [{ kind: 'terminal', label: 'astro dev', activity: 'working' }],
    ago: 35,
  },
  {
    id: 'o3',
    kind: 'task',
    project: 'odd-jobs',
    number: 3,
    title: 'Back up the photo library to B2',
    stage: 'in_progress',
    sessions: [
      { kind: 'agent', label: 'claude', activity: 'idle', attention: 'approval', detail: 'rclone sync ~/Pictures b2:photos' },
    ],
    ago: 9,
  },
  {
    id: 'o5',
    kind: 'task',
    project: 'odd-jobs',
    number: 5,
    title: 'Renew the TLS certs',
    stage: 'in_progress',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'working' }],
    ago: 3,
  },
  {
    id: 'rex-term',
    kind: 'terminal',
    project: 'rex-pane',
    title: 'Match Rex pane borders',
    sessions: [{ kind: 'agent', label: 'claude', activity: 'idle', attention: 'finished', detail: 'Borders down to 1px' }],
    ago: 41,
  },
];

export const ATTENTION_ORDER: Attention[] = ['approval', 'failed', 'finished', 'review'];

export const ATTENTION_LABEL: Record<Attention, string> = {
  approval: 'Waiting for approval',
  failed: 'Hook failed',
  finished: 'Finished',
  review: 'Ready for review',
};

export function projectOf(item: Item): Project | undefined {
  return PROJECTS.find((p) => p.id === item.project);
}

export function attentionOf(item: Item): Attention | undefined {
  const own = item.sessions.map((s) => s.attention).filter(Boolean) as Attention[];
  if (item.stage === 'in_review' && own.length === 0 && item.sessions.length > 0) own.push('review');
  return ATTENTION_ORDER.find((a) => own.includes(a));
}

export function detailOf(item: Item): string | undefined {
  return item.sessions.find((s) => s.attention)?.detail;
}

export function isWorking(item: Item): boolean {
  return item.sessions.some((s) => s.activity === 'working');
}

export type Lane = 'needs' | 'working' | 'review' | 'idle';

export function laneOf(item: Item): Lane {
  const a = attentionOf(item);
  if (a && a !== 'review') return 'needs';
  if (isWorking(item)) return 'working';
  if (item.stage === 'in_review') return 'review';
  return 'idle';
}

export const LANE_LABEL: Record<Lane, string> = {
  needs: 'Needs you',
  working: 'Working',
  review: 'In review',
  idle: 'Idle',
};

export function ago(minutes: number): string {
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

export const byRecency = (a: Item, b: Item) => a.ago - b.ago;

export function itemsIn(projectId: string): Item[] {
  return ITEMS.filter((i) => i.project === projectId);
}

export const HOME_CHATS = ITEMS.filter((i) => i.kind === 'chat' && !i.project);

export function needsYou(): Item[] {
  return ITEMS.filter((i) => attentionOf(i)).sort(
    (a, b) => ATTENTION_ORDER.indexOf(attentionOf(a)!) - ATTENTION_ORDER.indexOf(attentionOf(b)!) || a.ago - b.ago,
  );
}
