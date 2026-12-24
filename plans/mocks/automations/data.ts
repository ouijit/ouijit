import { SCENE, sceneData } from './scenes';
import { AUTO, PART } from './mockState';

/**
 * Names come from the real app (ouijit project/task/chat/machine list on
 * 2026-12-18). States are staged so every one appears once: a task waiting on
 * you, a failed one, unread finishes, working and idle ones.
 *
 * - waiting: a host ask or task move waits on the user (waitingStore)
 * - failed: a session errored
 * - unread: a turn finished since it was last viewed
 * - working: an agent is thinking
 * - idle: none of the above
 */
export type State = 'waiting' | 'failed' | 'unread' | 'working' | 'idle';

export interface Row {
  id: string;
  title: string;
  project: string;
  /** A board task, a chat opened in the project (Planchette, Spectre), or a plain terminal. */
  kind: 'task' | 'chat' | 'terminal' | 'shell';
  state: State;
  tags: string[];
  /** A task's open sessions when it has more than one (each listed under it, as today). */
  sessions?: Session[];
  /** An in-progress or in-review task with no terminal open: listed faint, as today. */
  closed?: boolean;
  /** Runs in a sandbox: today's ring around its status glyph. */
  sandboxed?: boolean;
  /** Minutes since its last change. */
  ago: number;
}

export interface Session {
  id: string;
  /** The terminal's own title (its OSC title, else its label), as today's child rows. */
  title: string;
  working?: boolean;
}

export interface Project {
  name: string;
  /** To-dos with no terminal open: today's "To do" row lists them. */
  todos?: string[];
  iconColor?: string;
  /** Machine name; This Mac for local paths. */
  machine: string;
  /** Folded on load (states mode). */
  collapsed?: boolean;
}

/** T-660's MachineStatus, plus 'removed' (turned off or removed while its projects are still listed). */
export type MachineStatus =
  | 'connecting'
  | 'installing'
  | 'connected'
  | 'updating'
  | 'needs_install'
  | 'needs_update'
  | 'needs_login'
  | 'rebuilt'
  | 'unreachable'
  | 'unsupported'
  | 'removed';

export interface Machine {
  name: string;
  status: MachineStatus;
  /** Out of reach (T-660 unavailable()): its projects stay listed, dimmed. */
  away?: boolean;
}

/** T-660 machineState.ts UNAVAILABLE, plus a machine no longer known. Away only after 30s quiet (QUIET_MS). */
const UNAVAILABLE = new Set<MachineStatus>([
  'unreachable',
  'needs_login',
  'rebuilt',
  'needs_install',
  'needs_update',
  'unsupported',
  'removed',
]);

/** T-660 machineState(machine, 'row'): the words for each status, used in the header's tooltip. */
export const MACHINE_WORDS: Record<MachineStatus, string> = {
  connecting: 'Connecting…',
  installing: 'Installing Ouijit…',
  connected: 'Connected · Ouijit 1.14 · 1 project',
  updating: 'Updating to 1.15',
  needs_install: "Not installed · Ouijit isn't installed there",
  needs_update: 'Needs an update',
  needs_login: 'Needs login · SSH needs you to log in',
  rebuilt: 'Not connected · a different Ouijit answered',
  unreachable: 'Offline · last seen 12 min ago',
  unsupported: "Ouijit can't run there",
  removed: 'Not connected · 1 project',
};

export interface HomeChat {
  id: string;
  title: string;
  state: State;
  /** Minutes since it was last active. */
  ago: number;
}

export const LOCAL = 'This Mac';

const REAL_PROJECTS: Project[] = [
  {
    name: 'ouijit',
    iconColor: '#0a0a0a',
    machine: LOCAL,
    todos: ['Handle ouijit:// links', 'Board: drag to reorder columns', 'Trim the CLI help'],
  },
  { name: 'meza', iconColor: '#28f0ae', machine: LOCAL },
  { name: 'amulet', iconColor: '#e2bf8d', machine: LOCAL },
  { name: 'scratch-editor', iconColor: '#b5b5b5', machine: LOCAL },
  { name: 'heckasick', iconColor: '#ff0088', machine: LOCAL },
  { name: 'prntc', iconColor: '#ff6600', machine: LOCAL, todos: ['Move the blog to Astro'] },
  { name: 'Odd jobs', machine: 'night-shift' },
];

const NIGHT_SHIFT: MachineStatus = SCENE?.machine ?? (sceneData === 'offline' ? 'unreachable' : 'connected');
export const MACHINES: Machine[] = [
  // A line that drops and comes back within 30s shows nothing (SCENE.machineQuiet).
  { name: 'night-shift', status: NIGHT_SHIFT, away: UNAVAILABLE.has(NIGHT_SHIFT) && !SCENE?.machineQuiet },
];

const row = (id: string, project: string, title: string, state: State, ago: number, extra: Partial<Row> = {}): Row => ({
  id,
  project,
  title,
  state,
  ago,
  kind: 'task',
  tags: [],
  ...extra,
});

const REAL_ROWS: Row[] = [
  row('t677', 'ouijit', 'Fast resume with many tasks', 'unread', 6, { tags: ['release'] }),
  row('t680', 'ouijit', 'Click the left edge to open the sidebar', 'failed', 12),
  row('t681', 'ouijit', 'Sidebar redesign mocks', 'working', 0),
  row('t660', 'ouijit', 'ouid: background server for persistent sessions', 'idle', 40, { tags: ['release'] }),
  row('t675', 'ouijit', 'Close PRs from the GitHub view (#382)', 'idle', 95, { tags: ['release'] }),
  row('t668', 'ouijit', 'Release notes for 1.14', 'idle', 600, { closed: true }),
  row('planchette', 'ouijit', 'Planchette', 'idle', 30, { kind: 'chat' }),
  row('m5', 'meza', 'PR watcher: review and follow up on meza PRs', 'waiting', 4),
  row('m27', 'meza', 'Make tests, CI and releases dramatically faster', 'working', 1),
  row('m28', 'meza', 'Composer and sidebar profile footer: radius nested correctly in pane radius', 'idle', 300),
  row('spectre', 'meza', 'Spectre', 'idle', 14, { kind: 'chat' }),
];

/**
 * Chat's conversations (projectPath …/ouijit/chat), oldest started first. The
 * top shows the ones active in the last day, at most three; the rest are under
 * Earlier chats.
 */
const REAL_CHATS: HomeChat[] = [
  { id: 'master', title: 'Running the week', state: 'working', ago: 0 },
  { id: 'arch', title: 'Ouijit Server Architecture Design', state: 'idle', ago: 140 },
  { id: 'triage', title: 'Ouijit GitHub Issue Triage Automation', state: 'unread', ago: 310 },
  { id: 'llms', title: 'What LLMs Reveal About Language', state: 'idle', ago: 60 * 24 * 3 },
  { id: 'new1', title: 'New chat', state: 'idle', ago: 60 * 24 * 5 },
  { id: 'new2', title: 'New chat', state: 'idle', ago: 60 * 24 * 9 },
];

/** Closed chats in a project, for its Earlier chats menu (named by their first message). */
export const EARLIER_PROJECT_CHATS: Record<string, string[]> = {
  ouijit: ['Why does resume block on git status', 'Plan the 1.14 release notes'],
  meza: ['Profile the page load on staging'],
};

/** ?states=1: every row state at least once, with a label for each, shown beside the sidebar. */
export const STATES = new URLSearchParams(location.search).get('states') === '1' || !!SCENE?.states;

/** What is selected (on screen): the pinned chat normally, a task in states mode. */
export const SELECTED = SCENE?.selected ?? (PART === 'page' ? AUTO : PART === 'chat' ? 'master' : STATES ? 't675' : 'master');

const STATE_ROWS: Row[] = [
  row('t681', 'ouijit', 'Sidebar redesign mocks', 'working', 0, { tags: ['release'] }),
  row('t677', 'ouijit', 'Fast resume with many tasks', 'unread', 6, { tags: ['release'] }),
  row('t680', 'ouijit', 'Click the left edge to open the sidebar', 'failed', 12),
  row('t660', 'ouijit', 'ouid: background server for persistent sessions', 'idle', 40),
  row('t675', 'ouijit', 'Close PRs from the GitHub view (#382)', 'idle', 95, { tags: ['release'] }),
  row('t640', 'ouijit', 'Restyle panes to feel like one surface', 'working', 20, {
    sessions: [
      { id: 't640a', title: 'claude', working: true },
      { id: 't640b', title: 'npm run dev' },
    ],
  }),
  row('t668', 'ouijit', 'Release notes for 1.14', 'idle', 600, { closed: true }),
  row('planchette', 'ouijit', 'Planchette', 'working', 1, { kind: 'chat' }),
  row('m5', 'meza', 'PR automation: review and follow up on meza PRs', 'waiting', 4, { tags: ['release'] }),
  row('m27', 'meza', 'Make tests, CI and releases dramatically faster', 'idle', 30),
  row('spectre', 'meza', 'Spectre', 'unread', 14, { kind: 'chat' }),
  row('a31', 'amulet', 'Nested agent fails on a visited shim', 'unread', 22, { tags: ['ci'] }),
  row('s4', 'scratch-editor', 'Autosave conflicts on reopen', 'waiting', 9),
  row('h2', 'heckasick', 'Landing page copy', 'failed', 50),
  row('o7', 'Odd jobs', 'Nightly dependency bumps', 'working', 35, { tags: ['ci'] }),
];

const STATE_CHATS: HomeChat[] = [
  { id: 'master', title: 'Running the week', state: 'working', ago: 0 },
  { id: 'triage', title: 'Ouijit GitHub Issue Triage Automation', state: 'unread', ago: 310 },
  { id: 'release', title: 'Plan the 1.14 release', state: 'waiting', ago: 90 },
  { id: 'arch', title: 'Ouijit Server Architecture Design', state: 'idle', ago: 60 * 24 * 2 },
];

/** Groups folded on load in states mode, in the views that group by machine or tag. */
export const STATE_COLLAPSED = new Set(STATES ? ['night-shift', 'ci'] : []);

const BASE_PROJECTS: Project[] = STATES
  ? REAL_PROJECTS.map((p) => ({
      ...p,
      collapsed: ['amulet', 'scratch-editor', 'heckasick', 'Odd jobs'].includes(p.name),
    }))
  : REAL_PROJECTS;
const BASE_ROWS: Row[] = STATES ? STATE_ROWS : REAL_ROWS;
const BASE_CHATS: HomeChat[] = STATES ? STATE_CHATS : REAL_CHATS;

/** Each scene's data: the real set, changed only where the scene needs it. */
/** More conversations, for the many-pins scene. */
const MORE_CHATS: HomeChat[] = [
  { id: 'notes', title: 'Weekly notes', state: 'idle', ago: 60 * 6 },
  { id: 'hiring', title: 'Hiring a contractor for the site', state: 'idle', ago: 60 * 30 },
  { id: 'reading', title: 'Reading list', state: 'idle', ago: 60 * 50 },
  { id: 'taxes', title: 'Q4 taxes checklist', state: 'idle', ago: 60 * 80 },
];

function staged(): { projects: Project[]; rows: Row[]; chats: HomeChat[]; pins?: string[] } {
  const base = { projects: BASE_PROJECTS, rows: BASE_ROWS, chats: BASE_CHATS };
  const master = BASE_CHATS[0];
  switch (sceneData) {
    case 'quiet':
      return { projects: BASE_PROJECTS, rows: [], chats: [{ ...master, state: 'idle' }] };
    case 'first-run':
      return { projects: [], rows: [], chats: [{ id: 'master', title: 'New chat', state: 'idle', ago: 0 }] };
    case 'chat-off':
      return { ...base, chats: [] };
    case 'untitled-pinned':
      return { ...base, chats: [{ ...master, title: 'New chat', state: 'idle' }, ...BASE_CHATS.slice(1)] };
    case 'long-title':
      return {
        ...base,
        chats: [
          { ...master, title: 'Running the week: the 1.14 release, the sidebar and the ouid server' },
          ...BASE_CHATS.slice(1),
        ],
      };
    case 'new-chat':
      return {
        ...base,
        chats: [master, { id: 'new', title: 'New chat', state: 'idle', ago: 0 }, ...BASE_CHATS.slice(1)],
      };
    case 'two-tags':
      return { ...base, rows: BASE_ROWS.map((r) => (r.id === 't677' ? { ...r, tags: ['ci', 'release'] } : r)) };
    case 'collapsed-thinking':
      return { ...base, projects: BASE_PROJECTS.map((p) => (p.name === 'meza' ? { ...p, collapsed: true } : p)) };
    case 'offline':
      // A session that was thinking when the line dropped keeps its last state (agents there keep running).
      return {
        ...base,
        rows: [
          ...BASE_ROWS,
          row('o7', 'Odd jobs', 'Nightly dependency bumps', 'working', 35, { tags: ['release'] }),
          row('o9', 'Odd jobs', 'Rotate the deploy keys', 'unread', 8),
        ],
      };
    case 'pins-three':
      return { ...base, pins: ['master', 'arch', 'triage'] };
    case 'pins-many': {
      const chats = [...BASE_CHATS.filter((c) => !c.title.startsWith('New chat')), ...MORE_CHATS];
      return { ...base, chats, pins: chats.map((c) => c.id) };
    }
    case 'pins-many-unread':
    case 'pins-many-selected': {
      const chats = [...BASE_CHATS.filter((c) => !c.title.startsWith('New chat')), ...MORE_CHATS].map((c) =>
        c.id === 'taxes' && sceneData === 'pins-many-unread' ? { ...c, state: 'unread' as State } : c,
      );
      return { ...base, chats: chats.map((c) => (c.id === 'triage' ? { ...c, state: 'idle' as State } : c)), pins: chats.map((c) => c.id) };
    }
    case 'sessions':
      return {
        ...base,
        rows: BASE_ROWS.map((r) =>
          r.id === 't681'
            ? {
                ...r,
                sessions: [
                  { id: 't681a', title: 'claude', working: true },
                  { id: 't681b', title: 'vite --port 5696' },
                  { id: 't681c', title: 'zsh' },
                ],
              }
            : r,
        ),
      };
    case 'arriving':
      return {
        ...base,
        projects: [...BASE_PROJECTS],
        rows: [
          ...BASE_ROWS,
          row('sh1', '~', 'zsh', 'idle', 20, { kind: 'shell' }),
          row('sh2', '~/Downloads', 'unzip fonts.zip', 'unread', 3, { kind: 'shell' }),
        ],
      };
    case 'sandboxed':
      return { ...base, rows: BASE_ROWS.map((r) => (r.id === 't681' || r.id === 'm27' ? { ...r, sandboxed: true } : r)) };
    case 'pins-none':
      return { ...base, pins: [] };
    case 'drag-pinned':
      // Mid-drag: the third pin carried up to second.
      return { ...base, pins: ['master', 'triage', 'arch'] };
    case 'drag': {
      // Mid-drag: meza picked up and carried above ouijit.
      const meza = BASE_PROJECTS.find((p) => p.name === 'meza')!;
      return { ...base, projects: [meza, ...BASE_PROJECTS.filter((p) => p !== meza)] };
    }
    default:
      return base;
  }
}
const STAGED = staged();
export const PROJECTS: Project[] = STAGED.projects;
export const ROWS: Row[] = STAGED.rows;
export const CHATS: HomeChat[] = STAGED.chats;
/** Chat turned on (chat:enabled). Off, the band has no pins and no New chat. */
export const CHAT_ON = sceneData !== 'chat-off';

/** Pinned chats, in pin order (homeChat:pinned). First run pins the first conversation. */
export const PINNED: string[] = (STAGED.pins ?? ['master']).filter((id) => STAGED.chats.some((c) => c.id === id));

/** Each state's label, keyed by kind:id, drawn in gray to the right of the sidebar. */
export const STATE_LABELS: Record<string, string> = {
  'chat:master': 'chat · working (agent thinking)',
  'chat:triage': 'chat · finished, unread',
  'chat:release': 'chat · waiting on you (question)',
  'header:ouijit': 'project header · expanded',
  'row:t681': 'task · working (agent thinking)',
  'row:t677': 'task · finished, unread',
  'row:t680': 'task · failed (listed in Inbox)',
  'row:t660': 'task · idle, read',
  'row:t675': 'task · selected (on screen)',
  'row:t640': 'task · 2 sessions, one working',
  'row:t640a': 'its session · working',
  'row:t640b': 'its session · idle',
  'row:t668': 'task · in progress, no terminal open',
  'todo:ouijit': 'to-dos with no terminal (menu)',
  'row:planchette': 'project chat · working',
  'header:meza': 'project header · expanded',
  'row:m5': 'task · waiting on you (approval)',
  'row:m27': 'task · hovered, idle',
  'row:spectre': 'project chat · finished, unread',
  'header:amulet': 'collapsed · holds an unread task',
  'header:scratch-editor': 'collapsed · holds a task waiting on you',
  'header:heckasick': 'collapsed · holds a failed task',
  'header:prntc': 'project · nothing open (bare header)',
  'header:Odd jobs': 'collapsed · holds a thinking task',
  'header:This Mac': 'machine · expanded',
  'row:a31': 'task · finished, unread',
  'row:s4': 'task · waiting on you (approval)',
  'row:h2': 'task · failed',
  'row:o7': 'task · working (agent thinking)',
  'header:night-shift': 'collapsed · holds a thinking task',
  'header:release': 'tag · expanded',
  'header:ci': 'collapsed · holds thinking and unread tasks',
  'header:No tag': 'no tag · expanded',
  'quiet:amulet': 'project · nothing open',
  'quiet:scratch-editor': 'project · nothing open',
  'quiet:heckasick': 'project · nothing open',
  'quiet:prntc': 'project · nothing open',
};

/** The project a row belongs to; undefined for a terminal opened where no project is (today's path groups). */
export const projectOf = (r: Row) => PROJECTS.find((p) => p.name === r.project);

/** Projects still arriving (today's CloneRow), listed after the projects. */
export const CLONES: { name: string; summary: string }[] =
  sceneData === 'arriving'
    ? [
        { name: 'nono', summary: '42%' },
        { name: 'tauri-starter', summary: 'Failed' },
      ]
    : [];

/** Folders with terminals but no project (today's PathGroup), last, sorted. */
export const PATHS: string[] = [...new Set(ROWS.map((r) => r.project).filter((p) => !projectOf({ project: p } as Row)))].sort();

/** Out of reach: the row's machine is away (T-660: rows at 45%, 70% when selected). */
export const isAway = (r: Row) => !!MACHINES.find((m) => m.name === projectOf(r)?.machine)?.away;

export const needsYou = (s: State) => s === 'waiting' || s === 'failed' || s === 'unread';
