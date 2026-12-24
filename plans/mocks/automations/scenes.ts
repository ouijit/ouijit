/**
 * ?scene=<id>: one staged moment of the sidebar each, so every behavior in plans/sidebar-spec.md has a
 * visible state. A scene picks the view and the data, and can force a hover, an open menu (and one
 * of its submenus), an inline rename, a drag, or keyboard focus in the view picker. The scene list
 * bottom right moves between them.
 *
 * Element keys: `row:<id>` (task, terminal, project chat), `chat:<id>` (main chat in a list),
 * `pinned:<id>` (a pinned chat in the band), `header:<name>` (project, machine or tag header).
 */
export type SceneData =
  | 'real'
  | 'quiet' // projects, nothing open; one chat, pinned
  | 'first-run' // Chat on, no projects, one untitled conversation
  | 'chat-off' // Chat turned off: no main chats
  | 'untitled-pinned'
  | 'long-title'
  | 'offline'
  | 'new-chat'
  | 'two-tags'
  | 'collapsed-thinking'
  | 'drag'
  | 'pins-three'
  | 'pins-many'
  | 'pins-none'
  | 'drag-pinned'
  | 'pins-many-unread'
  | 'pins-many-selected'
  | 'sessions'
  | 'arriving'
  | 'sandboxed';

export interface Scene {
  id: string;
  title: string;
  /** One line under the title, beside the sidebar. */
  note: string;
  group: string;
  view?: 'projects' | 'inbox' | 'machines' | 'tags' | 'tasks' | 'chats';
  states?: boolean;
  data?: SceneData;
  hover?: string;
  menu?: { target: string; submenu?: string };
  renaming?: string;
  /** Selected (on screen) item id. */
  selected?: string;
  /** Open the view picker with keyboard focus on this view's item. */
  pickerFocus?: string;
  pickerOpen?: boolean;
  noMachines?: boolean;
  /** night-shift's connection state (T-660 MachineStatus). */
  machine?: import('./data').MachineStatus;
  /** The line dropped under 30s ago: nothing shows yet. */
  machineQuiet?: boolean;
  /** The title bars' layout (sidebar.tsx TOOLBAR); C by default. */
  toolbar?: 'a' | 'c';
  /** Sidebar width in px (default 264; 200 is the minimum). */
  width?: number;
  /** Tags view: the + was clicked, so the new tag's name field is open. */
  newTag?: boolean;
  /** A selector the view scrolls to on load. */
  scrollTo?: string;
  /** Rows picked with ⌘/Shift-click: on screen together as one stack. */
  multi?: string[];
}

export const SCENES: Scene[] = [
  // Overview
  { group: 'Overview', id: 'overview', title: 'Projects', note: 'The default view.', view: 'projects' },
  {
    group: 'Overview',
    id: 'states',
    title: 'Every row state',
    note: 'Each state labeled.',
    view: 'projects',
    states: true,
  },
  { group: 'Overview', id: 'picker', title: 'View picker open', note: 'Each view with its icon.', pickerOpen: true },
  {
    group: 'Overview',
    id: 'picker-keyboard',
    title: 'View picker, keyboard',
    note: 'Opened with Space; ↓ moved focus to Machines. Enter picks, Escape closes.',
    pickerFocus: 'machines',
  },

  {
    group: 'Toolbar',
    id: 'toolbar-new-chat',
    title: 'New chat (default, C)',
    note: 'The sidebar row: Hide sidebar by the lights, Search and New chat at the end. Back and Forward are on the content bar.',
    view: 'projects',
  },
  {
    group: 'Toolbar',
    id: 'toolbar-c-200',
    title: 'C at 200px',
    note: 'The minimum width: the toggle and Search nearly touch.',
    view: 'projects',
    toolbar: 'c',
    width: 200,
  },
  {
    group: 'Toolbar',
    id: 'toolbar-a',
    title: 'Option A',
    note: 'New chat, Search, Hide sidebar at the end of the sidebar row; arrows on the content bar.',
    view: 'projects',
    toolbar: 'a',
  },
  {
    group: 'Toolbar',
    id: 'toolbar-a-200',
    title: 'Option A at 200px',
    note: 'Fits, but the toggle sits at the far end, away from where Show sidebar is when hidden.',
    view: 'projects',
    toolbar: 'a',
    width: 200,
  },

  // Views
  {
    group: 'Views',
    id: 'inbox',
    title: 'Inbox',
    note: 'Everything that needs you, newest first. Failed sessions too, with the failed mark; no +.',
    view: 'inbox',
    states: true,
  },
  {
    group: 'Views',
    id: 'machines',
    title: 'Machines',
    note: 'This Mac, then remote machines.',
    view: 'machines',
    states: true,
  },
  { group: 'Views', id: 'tags', title: 'Tags', note: 'One group per tag, then No tag.', view: 'tags', states: true },
  { group: 'Views', id: 'tasks', title: 'Tasks', note: 'Tasks only, newest first.', view: 'tasks', states: true },
  {
    group: 'Views',
    id: 'chats',
    title: 'Chats',
    note: "Every chat that isn't pinned, newest first.",
    view: 'chats',
    states: true,
  },

  // Empty and special data
  {
    group: 'Empty',
    id: 'first-run',
    title: 'First run',
    note: 'Chat on, no projects yet; the first conversation is untitled.',
    view: 'projects',
    data: 'first-run',
  },
  {
    group: 'Empty',
    id: 'empty-inbox',
    title: 'Inbox, empty',
    note: 'Nothing needs you.',
    view: 'inbox',
    data: 'quiet',
  },
  { group: 'Empty', id: 'empty-tasks', title: 'Tasks, empty', note: 'No tasks open.', view: 'tasks', data: 'quiet' },
  {
    group: 'Empty',
    id: 'empty-chats',
    title: 'Chats, empty',
    note: 'Only a pinned chat exists.',
    view: 'chats',
    data: 'quiet',
  },
  { group: 'Empty', id: 'empty-tags', title: 'Tags, empty', note: 'Nothing is tagged.', view: 'tags', data: 'quiet' },
  {
    group: 'Empty',
    id: 'empty-machines',
    title: 'Machines, no remote',
    note: 'Only This Mac; projects with nothing open sit quietly.',
    view: 'machines',
    data: 'quiet',
    noMachines: true,
  },
  {
    group: 'Empty',
    id: 'chat-off',
    title: 'Chat turned off',
    note: 'No New chat in the toolbar and no band; the picker row is first, with no seam. Chats lists project chats and has no +.',
    view: 'chats',
    data: 'chat-off',
  },

  // Pins
  {
    group: 'Pins',
    id: 'pins-one',
    title: 'One pinned',
    note: "The usual: one main chat in the band, then the seam; the picker row is the view's sticky first row.",
    view: 'projects',
  },
  {
    group: 'Pins',
    id: 'pins-three',
    title: 'Three pinned',
    note: 'In pin order; pinning appends.',
    view: 'projects',
    data: 'pins-three',
  },
  {
    group: 'Pins',
    id: 'pins-many',
    title: 'Many pinned',
    note: 'The band shows five; the rest scroll inside it, so the view below always keeps its room.',
    view: 'projects',
    data: 'pins-many',
  },
  {
    group: 'Pins',
    id: 'pins-many-unread',
    title: 'Unread pin out of sight',
    note: 'An unread pin below the fold turns the fade into "Unread below"; clicking scrolls to it.',
    data: 'pins-many-unread',
  },
  {
    group: 'Pins',
    id: 'pins-many-selected',
    title: 'Selected pin past the fifth',
    note: 'The selected pin is always scrolled into sight.',
    data: 'pins-many-selected',
    selected: 'taxes',
  },
  {
    group: 'Pins',
    id: 'pins-none',
    title: 'None pinned',
    note: "No band: the picker row sits right under the title bar row, with no seam.",
    view: 'chats',
    data: 'pins-none',
  },
  {
    group: 'Pins',
    id: 'drag-pinned',
    title: 'Reordering pins',
    note: 'Drag a pinned chat within the band; the one moving is half opacity.',
    view: 'projects',
    data: 'drag-pinned',
  },
  // The pinned chat
  {
    group: 'Pinned chat',
    id: 'untitled-pinned',
    title: 'Untitled pinned chat',
    note: 'Before its first message it reads New chat.',
    view: 'projects',
    data: 'untitled-pinned',
  },
  {
    group: 'Pinned chat',
    id: 'long-title',
    title: 'Long title',
    note: 'Titles fade at the edge, in the band too.',
    view: 'projects',
    data: 'long-title',
  },
  {
    group: 'Pinned chat',
    id: 'hover-pinned',
    title: 'Pinned chat, hover',
    note: 'More (•••) replaces the end slot.',
    view: 'projects',
    hover: 'pinned:master',
  },
  {
    group: 'Pinned chat',
    id: 'menu-pinned',
    title: 'Pinned chat, right-click',
    note: 'Unpin, Rename, Delete.',
    view: 'projects',
    menu: { target: 'pinned:master' },
  },
  {
    group: 'Pinned chat',
    id: 'new-chat',
    title: 'After New chat',
    note: 'The new conversation is on screen, first in Chats until it has a title.',
    view: 'chats',
    data: 'new-chat',
    selected: 'new',
  },
  {
    group: 'Pinned chat',
    id: 'menu-main-chat',
    title: 'Main chat, right-click',
    note: 'Pin to top, Rename, Delete.',
    view: 'chats',
    menu: { target: 'chat:arch' },
  },

  // The view's +
  {
    group: "The view's +",
    id: 'plus-projects',
    title: 'Projects: Add project',
    note: "Today's Add project flow; it replaces the footer button. New tasks stay on each project header's hover +.",
    view: 'projects',
  },
  {
    group: "The view's +",
    id: 'plus-tasks',
    title: 'Tasks: New task',
    note: "In the project of what's on screen (here meza), else the last one used; the sheet's project picker can change it.",
    view: 'tasks',
    selected: 'm27',
  },
  {
    group: "The view's +",
    id: 'plus-inbox',
    title: 'Inbox: no +',
    note: 'Nothing is made in Inbox.',
    view: 'inbox',
  },
  {
    group: "The view's +",
    id: 'plus-machines',
    title: 'Machines: Add machine',
    note: "Today's add-machine flow. It replaces the Add machine row.",
    view: 'machines',
  },
  {
    group: "The view's +",
    id: 'plus-tags',
    title: 'Tags: New tag',
    note: "A name field, first. Enter tags what's on screen with it; hidden when that can't be tagged.",
    view: 'tags',
    selected: 't681',
    newTag: true,
  },
  {
    group: "The view's +",
    id: 'plus-chats',
    title: 'Chats: New chat',
    note: 'A new main chat, unpinned, first here until it has a title.',
    view: 'chats',
  },

  // Rows
  {
    group: 'Rows',
    id: 'hover-task',
    title: 'Task, hover',
    note: 'More (•••) replaces the end slot.',
    view: 'projects',
    hover: 'row:t681',
  },
  {
    group: 'Rows',
    id: 'hover-main-chat',
    title: 'Main chat, hover',
    note: 'More (•••) replaces the end slot.',
    view: 'chats',
    hover: 'chat:triage',
  },
  {
    group: 'Rows',
    id: 'menu-task',
    title: 'Task, right-click',
    note: "Today's task menu, with Tag added.",
    view: 'projects',
    menu: { target: 'row:t681' },
  },
  {
    group: 'Rows',
    id: 'menu-task-tag',
    title: 'Task, Tag submenu',
    note: 'Check a tag, make a new one, or clear.',
    view: 'projects',
    menu: { target: 'row:t677', submenu: 'Tag' },
  },
  {
    group: 'Rows',
    id: 'menu-project-chat',
    title: 'Project chat, right-click',
    note: 'Tag, Rename, Delete.',
    view: 'machines',
    menu: { target: 'row:planchette' },
  },
  {
    group: 'Rows',
    id: 'rename',
    title: 'Rename inline',
    note: 'Enter saves, Escape or an unchanged name cancels.',
    view: 'projects',
    renaming: 'row:t681',
  },
  {
    group: 'Rows',
    id: 'sessions',
    title: 'A task with several sessions',
    note: 'As today, each session is listed under its task, one step in, by its own title. Clicking one shows just it.',
    view: 'projects',
    data: 'sessions',
    selected: 't681b',
  },
  {
    group: 'Rows',
    id: 'sessions-tiled',
    title: 'Sessions in a flat view',
    note: 'Same rows in Tasks: indented to the title column.',
    view: 'tasks',
    data: 'sessions',
  },
  {
    group: 'Rows',
    id: 'multi-select',
    title: 'Several picked, right-click',
    note: "⌘-click toggles, Shift-click adds a range, within one group. Right-click opens today's selection menu.",
    view: 'projects',
    selected: 't677',
    multi: ['t677', 't660', 't675'],
    menu: { target: 'row:t660' },
  },
  {
    group: 'Rows',
    id: 'todo-menu',
    title: 'To do row, open',
    note: "Today's To do row, under a project with something open: to-dos with no terminal, started from its menu. No count pill; a project with nothing open shows a bare header.",
    view: 'projects',
    menu: { target: 'todo:ouijit' },
  },
  {
    group: 'Rows',
    id: 'sandboxed',
    title: 'Sandboxed rows',
    note: "Today's sandbox ring around the thinking glyph; the row tooltip names the sandbox.",
    view: 'projects',
    data: 'sandboxed',
  },
  {
    group: 'Rows',
    id: 'selected-elsewhere',
    title: 'Selected, not in this view',
    note: 'A main chat on screen while in Tasks: the view stays; nothing in it is highlighted.',
    view: 'tasks',
    selected: 'arch',
  },
  {
    group: 'Rows',
    id: 'two-tags',
    title: 'Selected item with two tags',
    note: 'It shows under both tags, selected in both.',
    view: 'tags',
    data: 'two-tags',
    selected: 't677',
  },

  // Headers
  {
    group: 'Headers',
    id: 'hover-project',
    title: 'Project header, hover',
    note: 'The icon turns into the caret; Board, New task, More.',
    view: 'projects',
    hover: 'header:ouijit',
  },
  {
    group: 'Headers',
    id: 'menu-project',
    title: 'Project menu, Earlier chats',
    note: "A project's closed chats, reopened from here.",
    view: 'projects',
    menu: { target: 'header:ouijit', submenu: 'Earlier chats' },
  },
  {
    group: 'Headers',
    id: 'collapsed-thinking',
    title: 'Collapsed, holding thinking',
    note: 'Only the thinking glyph shows on a folded group.',
    view: 'projects',
    data: 'collapsed-thinking',
  },
  {
    group: 'Headers',
    id: 'hover-machine',
    title: 'Machine header, hover',
    note: 'The icon turns into the caret.',
    view: 'machines',
    hover: 'header:This Mac',
  },
  {
    group: 'Headers',
    id: 'menu-machine',
    title: 'Machine, right-click',
    note: 'Details, Stop Sessions Here.',
    view: 'machines',
    menu: { target: 'header:night-shift' },
  },
  {
    group: 'Headers',
    id: 'offline',
    title: 'Machine out of reach',
    note: 'As 1.14 shows it: dimmed, with the out-of-reach mark.',
    view: 'machines',
    data: 'offline',
  },
  {
    group: 'Headers',
    id: 'drag',
    title: 'Reordering projects',
    note: 'Drag a project header; the one moving is half opacity.',
    view: 'projects',
    data: 'drag',
  },
  {
    group: 'Projects',
    id: 'arriving',
    title: 'Cloning, and terminals with no project',
    note: "Today's clone rows after the projects, then folders with terminals but no project, last.",
    view: 'projects',
    data: 'arriving',
    scrollTo: '[data-row="sh2"]',
  },
  {
    group: 'Projects',
    id: 'arriving-machines',
    title: 'Same, in Machines',
    note: 'Under This Mac: clones after its quiet projects; loose terminals with the terminal icon.',
    view: 'machines',
    data: 'arriving',
  },
  {
    group: 'Projects',
    id: 'arriving-inbox',
    title: 'Same, in Inbox',
    note: 'A loose terminal that finished unseen lists like any row, with the terminal icon.',
    view: 'inbox',
    data: 'arriving',
  },
  {
    group: 'Machine connection',
    id: 'machine-connecting',
    title: 'Connecting (launch)',
    note: 'Nothing shows while it connects: rows as last known, full strength. The tooltip says "Connecting…".',
    view: 'machines',
    data: 'offline',
    machine: 'connecting',
  },
  {
    group: 'Machine connection',
    id: 'machine-connected',
    title: 'Connected',
    note: 'Nothing shows.',
    view: 'machines',
    data: 'offline',
    machine: 'connected',
  },
  {
    group: 'Machine connection',
    id: 'machine-quiet',
    title: 'Line dropped, under 30s',
    note: 'A drop that comes back within 30 seconds shows nothing (T-660 QUIET_MS).',
    view: 'machines',
    data: 'offline',
    machine: 'unreachable', machineQuiet: true,
  },
  {
    group: 'Machine connection',
    id: 'machine-unreachable',
    title: 'Offline',
    note: 'After 30s: rows at 45%, the mark on the header. Tooltip "Offline · last seen 12 min ago". A thinking row keeps its glyph: agents there keep running.',
    view: 'machines',
    data: 'offline',
    machine: 'unreachable',
  },
  {
    group: 'Machine connection',
    id: 'machine-needs-login',
    title: 'Needs login (SSH auth)',
    note: 'Out of reach, same look. Opening a row shows the bar with Log in.',
    view: 'machines',
    data: 'offline',
    machine: 'needs_login',
  },
  {
    group: 'Machine connection',
    id: 'machine-rebuilt',
    title: 'Host identity changed',
    note: '"A different Ouijit answered": out of reach; the bar offers Details.',
    view: 'machines',
    data: 'offline',
    machine: 'rebuilt',
  },
  {
    group: 'Machine connection',
    id: 'machine-needs-install',
    title: 'Not installed',
    note: 'Out of reach; the bar offers Details.',
    view: 'machines',
    data: 'offline',
    machine: 'needs_install',
  },
  {
    group: 'Machine connection',
    id: 'machine-needs-update',
    title: 'Needs an update (version mismatch)',
    note: 'Out of reach until updated; the bar offers Details.',
    view: 'machines',
    data: 'offline',
    machine: 'needs_update',
  },
  {
    group: 'Machine connection',
    id: 'machine-updating',
    title: 'Updating',
    note: 'Nothing shows while it updates (older but compatible versions run on and show nothing too).',
    view: 'machines',
    data: 'offline',
    machine: 'updating',
  },
  {
    group: 'Machine connection',
    id: 'machine-unsupported',
    title: "Can't run there",
    note: 'Out of reach; the bar offers Details.',
    view: 'machines',
    data: 'offline',
    machine: 'unsupported',
  },
  {
    group: 'Machine connection',
    id: 'machine-removed',
    title: 'Removed, projects still listed',
    note: 'Header by host name, out of reach, until its projects are removed too.',
    view: 'machines',
    data: 'offline',
    machine: 'removed',
  },
  {
    group: 'Machine connection',
    scrollTo: '[data-row="o9"]',
    id: 'machine-offline-projects',
    title: 'Offline, in Projects',
    note: 'Same rule in every view: its rows at 45% (70% selected), order unchanged.',
    view: 'projects',
    data: 'offline',
    machine: 'unreachable',
  },
  {
    group: 'Machine connection',
    id: 'machine-offline-tags',
    title: 'Offline, in Tags',
    note: 'Same rule in every view: its rows at 45% (70% selected), order unchanged.',
    view: 'tags',
    data: 'offline',
    machine: 'unreachable',
  },
  {
    group: 'Machine connection',
    id: 'machine-offline-tasks',
    title: 'Offline, in Tasks',
    note: 'Same rule in every view: its rows at 45% (70% selected), order unchanged.',
    view: 'tasks',
    data: 'offline',
    machine: 'unreachable',
  },
  {
    group: 'Machine connection',
    id: 'machine-offline-inbox',
    title: 'Offline, in Inbox',
    note: 'Same rule in every view: its rows at 45% (70% selected), order unchanged.',
    view: 'inbox',
    data: 'offline',
    machine: 'unreachable',
  },
];

const PARAM = new URLSearchParams(location.search).get('scene');
export const SCENE: Scene | null = SCENES.find((s) => s.id === PARAM) ?? null;

export const sceneData: SceneData = SCENE?.data ?? 'real';
export const forcedHover = (key: string) => SCENE?.hover === key;
export const forcedRename = (key: string) => SCENE?.renaming === key;
export const forcedMenu = (key: string) => (SCENE?.menu?.target === key ? SCENE.menu : null);
