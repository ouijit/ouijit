import type { TaskStatus } from '../../../src/types';

export type Status = 'thinking' | 'ready' | 'error';

export interface Term {
  id: string;
  label: string;
  status: Status;
  unread?: boolean;
  chat?: boolean;
  tags?: string[];
}

export type Item =
  | { kind: 'task'; id: string; title: string; stage: TaskStatus; terms: Term[]; ago: number }
  | { kind: 'loose'; id: string; title: string; term: Term; ago: number };

export interface Project {
  name: string;
  iconColor: string;
  machine: string;
  todo: number;
  items: Item[];
  /** Terminals opened at a path no project is registered for. */
  path?: string;
}

export interface HomeChat {
  id: string;
  title: string;
  working?: boolean;
  unread?: boolean;
  /** Listed in the sidebar today; a closed one is reached from Chat's earlier-chats menu. */
  open: boolean;
  /** Tasks this conversation follows (chat_subscriptions): their finishes and asks wake it. */
  follows: string[];
  ago: number;
}

export const SHOWN = 't660-claude';

export const HOME_CHATS: HomeChat[] = [
  { id: 'planchette', title: 'Planchette', working: true, open: true, follows: ['t660', 't681', 'm12'], ago: 0 },
  { id: 'spectre', title: 'Spectre', unread: true, open: true, follows: ['t649', 'o7'], ago: 14 },
  { id: 'notes', title: 'Release notes for 1.13', open: false, follows: [], ago: 1400 },
];

const term = (id: string, label: string, status: Status, extra: Partial<Term> = {}): Term => ({
  id,
  label,
  status,
  ...extra,
});

export const PROJECTS: Project[] = [
  {
    name: 'ouijit',
    iconColor: '#5b5bd6',
    machine: 'This Mac',
    todo: 23,
    items: [
      {
        kind: 'task',
        id: 't660',
        title: 'ouid: background server for persistent sessions',
        stage: 'in_progress',
        terms: [
          term('t660-claude', 'claude', 'thinking', { unread: true, tags: ['release'] }),
          term('t660-dev', 'npm run dev', 'thinking', { tags: ['release'] }),
        ],
        ago: 2,
      },
      {
        kind: 'task',
        id: 't655',
        title: 'Let ouijit ask open a URL',
        stage: 'in_progress',
        terms: [term('t655', 'claude', 'error')],
        ago: 12,
      },
      {
        kind: 'task',
        id: 't649',
        title: 'Fast resume with many tasks',
        stage: 'in_review',
        terms: [term('t649', 'claude', 'ready', { unread: true, tags: ['release'] })],
        ago: 6,
      },
      {
        kind: 'task',
        id: 't681',
        title: 'Sidebar redesign',
        stage: 'in_progress',
        terms: [term('t681', 'claude', 'thinking')],
        ago: 0,
      },
      {
        kind: 'task',
        id: 't640',
        title: 'Restyle panes to feel like one surface',
        stage: 'in_review',
        terms: [term('t640', 'claude', 'ready')],
        ago: 58,
      },
      { kind: 'task', id: 't622', title: 'Fold work lines in the chat transcript', stage: 'in_progress', terms: [], ago: 180 },
      {
        kind: 'loose',
        id: 'resume-chat',
        title: 'Why does resume block on git status',
        term: term('resume-chat', 'Why does resume block on git status', 'ready', { chat: true }),
        ago: 300,
      },
      { kind: 'loose', id: 'zsh-1', title: 'zsh', term: term('zsh-1', 'zsh', 'ready'), ago: 420 },
    ],
  },
  {
    name: 'meza',
    iconColor: '#d6409f',
    machine: 'This Mac',
    todo: 6,
    items: [
      {
        kind: 'task',
        id: 'm12',
        title: 'PR watcher: review and follow up',
        stage: 'in_progress',
        terms: [term('m12', 'codex', 'thinking')],
        ago: 1,
      },
    ],
  },
  {
    name: 'amulet',
    iconColor: '#12a594',
    machine: 'This Mac',
    todo: 9,
    items: [
      {
        kind: 'task',
        id: 'a31',
        title: 'Nested claude fails on a visited shim',
        stage: 'in_progress',
        terms: [term('a31', 'claude', 'ready', { unread: true })],
        ago: 22,
      },
    ],
  },
  { name: 'scratch-editor', iconColor: '#e5484d', machine: 'This Mac', todo: 3, items: [] },
  { name: 'heckasick', iconColor: '#f76b15', machine: 'This Mac', todo: 2, items: [] },
  { name: 'prntc', iconColor: '#3e63dd', machine: 'This Mac', todo: 5, items: [] },
  {
    name: 'odd-jobs',
    iconColor: '#8e8c99',
    machine: 'night-shift',
    todo: 4,
    items: [
      {
        kind: 'task',
        id: 'o7',
        title: 'Nightly dependency bumps',
        stage: 'in_progress',
        terms: [term('o7', 'pi', 'thinking')],
        ago: 35,
      },
    ],
  },
  {
    name: 'rex-pane',
    iconColor: '#5e5e66',
    machine: 'night-shift',
    todo: 0,
    path: 'ssh://prentice@night-shift/~/src/rex-pane',
    items: [{ kind: 'loose', id: 'zsh-2', title: 'zsh', term: term('zsh-2', 'zsh', 'ready'), ago: 90 }],
  },
];

export const MACHINES = ['This Mac', 'night-shift'];

export const isRemote = (p: Project) => p.machine !== 'This Mac';

export function termsOf(item: Item): Term[] {
  return item.kind === 'task' ? item.terms : [item.term];
}

export function needsYou(item: Item): boolean {
  return termsOf(item).some((t) => t.unread || t.status === 'error');
}

export function followerOf(itemId: string): HomeChat | undefined {
  return HOME_CHATS.find((chat) => chat.follows.includes(itemId));
}

export function itemById(id: string): { project: Project; item: Item } | undefined {
  for (const project of PROJECTS) {
    const item = project.items.find((i) => i.id === id);
    if (item) return { project, item };
  }
  return undefined;
}
