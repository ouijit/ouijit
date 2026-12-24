import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Icon } from '../../../src/components/terminal/Icon';
import { ProjectIcon } from './avatar';
import { ThinkingTrail } from './thinking';
import { ChatTile, LoneBubble, PinMark, arrange } from './pins';
import { ViewIcon } from './structure';
import { AUTOMATIONS, inInbox, isFailing, isStandalone, timeLine, timeWords, type Automation } from './automations';
import { SCENE, forcedHover, forcedMenu, forcedRename, sceneData } from './scenes';
import { FadeLine } from '../../../src/components/ui/FadeLine';
import { TooltipButton } from '../../../src/components/ui/TooltipButton';
import { MenuItem, MenuPopover } from '../../../src/components/ui/Menu';
import { ContextMenu, type ContextMenuEntry } from '../../../src/components/ui/ContextMenu';
import { StageGlyph, TodoStackGlyph } from '../../../src/components/sidebar/StageIcon';
import {
  CHATS,
  CLONES,
  EARLIER_PROJECT_CHATS,
  MACHINES,
  PATHS,
  isAway,
  MACHINE_WORDS,
  LOCAL,
  CHAT_ON,
  PINNED,
  PROJECTS,
  SELECTED,
  STATE_COLLAPSED,
  ROWS,
  projectOf,
  type Session,
  type HomeChat,
  type Machine,
  type Project,
  type Row,
  type State,
} from './data';

export type View = 'projects' | 'inbox' | 'machines' | 'tags' | 'tasks' | 'chats' | 'automations';

export const VIEWS: { id: View; label: string }[] = [
  { id: 'projects', label: 'Projects' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'machines', label: 'Machines' },
  { id: 'tags', label: 'Tags' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'chats', label: 'Chats' },
  { id: 'automations', label: 'Automations' },
];

/** What the mock pretends exists, so empty states can be shown. */
export interface World {
  machines: Machine[];
  tagged: boolean;
}

// Row metrics and header buttons copied from src/components/sidebar/SidebarRows.tsx and SidebarReact.tsx.
const ROW = 'w-full h-7 flex items-center gap-2 pl-2 pr-2 rounded-[7px] text-[13px] text-left whitespace-nowrap';
const HOVER = 'hover:bg-ink/5 transition-colors duration-100';
const DIM = 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)';
const ROW_BUTTON =
  'w-6 h-6 flex items-center justify-center rounded-md text-text-secondary hover:text-text-primary hover:bg-ink/10 transition-colors duration-100';
const ARROW =
  'w-8 h-9 flex items-center justify-center rounded-[10px] [&>svg]:w-[18px] [&>svg]:h-[18px] text-text-secondary hover:bg-background-secondary hover:text-text-primary';
const HEADER_BUTTON =
  'w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary hover:bg-background-secondary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';

/** The only words a row carries: the two states that are a problem. Unread is bold; the rest says nothing. */
// As today (SidebarRows): bright and bold when a turn finished unseen or something waits on you; everything else dim.
// Today's dots (working, failed) show nothing for now.
const wantsYou = (state: State) => state === 'unread' || state === 'waiting';

function color(state: State, selected: boolean) {
  return selected || wantsYou(state) ? 'var(--color-text-primary)' : DIM;
}

type Menu = { x: number; y: number; items: ContextMenuEntry[] } | null;

/**
 * A row's or header's menu. With a scene key, the scene can open it on load (and one of its submenus),
 * as if right-clicked near the row's middle.
 */
function useMenu(
  key?: string,
  items?: ContextMenuEntry[],
): [Menu, (items: ContextMenuEntry[]) => (e: MouseEvent) => void, () => void, (el: HTMLElement | null) => void] {
  const [menu, setMenu] = useState<Menu>(null);
  const el = useRef<HTMLElement | null>(null);
  const forced = key ? forcedMenu(key) : null;
  useEffect(() => {
    if (!forced || !items || !el.current) return;
    const box = el.current.getBoundingClientRect();
    setMenu({ x: box.left + Math.min(150, box.width * 0.6), y: box.top + box.height / 2, items });
    if (!forced.submenu) return;
    const t = setTimeout(() => {
      const item = [...document.querySelectorAll('.context-menu .context-menu-item')].find(
        (n) => n.textContent?.trim() === forced.submenu,
      );
      item?.parentElement?.dispatchEvent(
        new globalThis.MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }),
      );
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const at = (items: ContextMenuEntry[]) => (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const fromButton = e.type === 'click';
    setMenu({ x: fromButton ? box.left : e.clientX, y: fromButton ? box.bottom + 4 : e.clientY, items });
  };
  return [menu, at, () => setMenu(null), (n) => (el.current = n)];
}

/** Today's inline rename (SidebarRows' RenameField): an underlined field in the title's place. */
function RenameField({ initial, placeholder, onDone }: { initial: string; placeholder?: string; onDone?: () => void }) {
  return (
    <input
      autoFocus
      defaultValue={initial}
      placeholder={placeholder}
      aria-label={placeholder ?? 'Name'}
      onBlur={onDone}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && onDone?.()}
      onFocus={(e) => e.currentTarget.select()}
      className="flex-1 min-w-0 bg-transparent border-0 border-b border-accent p-0 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary"
    />
  );
}

const noop = () => {};

/** Today's task menu (taskEntries), plus Tag: today tagging needs a multi-row selection or the terminal header. */
function taskMenu(row: Row, tagsInUse: string[]): ContextMenuEntry[] {
  const tag: ContextMenuEntry = {
    label: 'Tag',
    icon: 'tag',
    submenu: [
      ...tagsInUse.map((t) => ({ label: t, checked: row.tags.includes(t), onClick: noop })),
      ...(tagsInUse.length > 0 ? [{ separator: true as const }] : []),
      { label: 'New tag…', icon: 'plus', onClick: noop },
      ...(row.tags.length > 0 ? [{ label: 'Clear tags', icon: 'x', onClick: noop }] : []),
    ],
  };
  if (row.kind !== 'task') {
    // Today's shell menu: Rename, then selectionEntries for the one row (Tag, Close), then Delete for chats.
    return [
      { label: 'Rename', icon: 'pencil-simple', onClick: noop },
      tag,
      { separator: true },
      { label: 'Close', icon: 'x', onClick: noop },
      ...(row.kind === 'chat' ? [{ label: 'Delete', icon: 'trash', danger: true, onClick: noop }] : []),
    ];
  }
  return [
    { label: 'Open', icon: 'terminal-window', onClick: noop },
    { label: 'New chat', icon: 'chat-circle', onClick: noop },
    { label: 'New terminal', icon: 'terminal', onClick: noop },
    { label: 'In a sandbox', icon: 'shield-check', submenu: [{ label: 'Sandbox', onClick: noop }] },
    { separator: true },
    { label: 'Open with', icon: 'arrow-square-out', submenu: [{ label: 'Editor', icon: 'code', onClick: noop }] },
    { separator: true },
    { label: 'Create pull request', icon: 'git-pull-request', onClick: noop },
    { separator: true },
    tag,
    {
      label: 'Move to',
      icon: 'arrow-right',
      submenu: [
        { label: 'To do', onClick: noop },
        { label: 'In progress', onClick: noop },
        { label: 'In review', onClick: noop },
        { label: 'Done', onClick: noop },
        { separator: true },
        { label: 'Trash', icon: 'trash', danger: true, onClick: noop },
      ],
    },
    { label: 'Branch from this task', icon: 'git-branch', onClick: noop },
    { label: 'Rename', icon: 'pencil-simple', onClick: noop },
  ];
}

/** Today's SelectionMenu (selectionEntries): what a several-row selection can do at once. */
function selectionMenu(rows: Row[], tagsInUse: string[]): ContextMenuEntry[] {
  const tasks = rows.filter((r) => r.kind === 'task').length;
  return [
    ...(tasks > 0
      ? [
          {
            label: 'Move to',
            icon: 'arrow-right',
            submenu: [
              { label: 'To do', onClick: noop },
              { label: 'In progress', onClick: noop },
              { label: 'In review', onClick: noop },
              { label: 'Done', onClick: noop },
              { separator: true as const },
              { label: 'Trash', icon: 'trash', danger: true, onClick: noop },
            ],
          },
        ]
      : []),
    {
      label: 'Tag',
      icon: 'tag',
      submenu: [
        ...tagsInUse.map((t) => ({ label: t, checked: rows.every((r) => r.tags.includes(t)), onClick: noop })),
        ...(tagsInUse.length > 0 ? [{ separator: true as const }] : []),
        { label: 'New tag…', icon: 'plus', onClick: noop },
        { label: 'Clear tags', icon: 'x', onClick: noop },
      ],
    },
    { separator: true },
    { label: `Close ${rows.length} sessions`, icon: 'x', onClick: noop },
  ];
}

/** Picked with ⌘/Shift-click (today's pick in SidebarRows): on screen together, each with the selected fill. */
const MULTI = SCENE?.multi ?? [];
const isSelected = (id: string) => id === SELECTED || MULTI.includes(id);

/** Leading icon for a row with a tile: its project's avatar, or the terminal icon where no project is. */
function Tile({ row }: { row: Row }) {
  const p = projectOf(row);
  if (!p) {
    return (
      <span className="w-4 flex items-center justify-center shrink-0 text-text-tertiary">
        <Icon name="terminal-window" className="w-3.5 h-3.5" />
      </span>
    );
  }
  if (row.kind === 'chat') return <ChatTile icon={<ProjectIcon project={p} />} />;
  return (
    <span className="w-4 flex items-center justify-center shrink-0">
      <ProjectIcon project={p} />
    </span>
  );
}

/** Out of reach (T-660 fadeStyle): 45%, or 70% while selected. */
const awayStyle = (row: Row, selected: boolean): CSSProperties | undefined =>
  isAway(row) ? { opacity: selected ? 0.7 : 0.45 } : undefined;

/** A task, a project chat or a terminal, the same in every view. Under its project's header it drops the tile. */
function ItemRow({
  row,
  tile,
  tagsInUse,
  failedMark = false,
}: {
  row: Row;
  tile: boolean;
  tagsInUse: string[];
  /** Inbox only: a failed session says why it's listed with the failed mark in its end slot. */
  failedMark?: boolean;
}) {
  const weight = wantsYou(row.state) ? 600 : undefined;
  const selected = isSelected(row.id);
  // Right-click on a row in a several-row selection opens the selection's menu, as today.
  const items =
    MULTI.length > 1 && MULTI.includes(row.id)
      ? selectionMenu(
          ROWS.filter((r) => MULTI.includes(r.id)),
          tagsInUse,
        )
      : taskMenu(row, tagsInUse);
  const [menu, openMenu, close, anchor] = useMenu(`row:${row.id}`, items);
  const hov = forcedHover(`row:${row.id}`);
  const renaming = forcedRename(`row:${row.id}`);
  const working = row.state === 'working' || !!row.sessions?.some((x) => x.working);
  // Today: a task with no terminal open is faint (tertiary); its title says nothing else.
  const fg = row.closed && !selected ? 'var(--color-text-tertiary)' : color(row.state, selected);
  return (
    <>
      <div
        ref={anchor}
        className={`group/row relative ${ROW} ${selected ? 'bg-accent/15' : hov ? 'bg-ink/5' : HOVER} cursor-default select-none ${tile ? '' : 'pl-8'}`}
        data-row={row.id}
        style={awayStyle(row, selected)}
        onContextMenu={openMenu(items)}
      >
        {tile && <Tile row={row} />}
        {!tile && <PinMark row={row} />}
        {renaming ? (
          <RenameField initial={row.title} />
        ) : (
          <FadeLine className="flex-1" style={{ color: fg, fontWeight: weight }}>
            {row.title}
          </FadeLine>
        )}
        <span className={hov || renaming ? 'hidden' : 'flex group-hover/row:hidden'}>
          {failedMark && row.state === 'failed' ? (
            <FailedMark />
          ) : (
            <ThinkingTrail active={working} sandboxed={row.sandboxed} />
          )}
        </span>
        <button
          type="button"
          aria-label={`More for ${row.title}`}
          className={`${ROW_BUTTON} -my-1 ${hov ? 'flex' : 'hidden'} ${renaming ? '' : 'group-hover/row:flex'}`}
          onClick={openMenu(items)}
        >
          <Icon name="dots-three" className="w-3.5 h-3.5" />
        </button>
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={close} />}
      </div>
      {row.sessions?.map((x) => (
        <SessionRow key={x.id} session={x} row={row} tile={tile} />
      ))}
    </>
  );
}

/**
 * One of a task's several sessions, listed right under it as today (SidebarRows' child TerminalRows),
 * minus the mono "└": one step further in, quiet, its terminal's own title. Clicking shows just it.
 */
function SessionRow({ session, row, tile }: { session: Session; row: Row; tile: boolean }) {
  const selected = isSelected(session.id);
  return (
    <div
      className={`group/row ${ROW} ${selected ? 'bg-accent/15' : HOVER} cursor-default select-none ${tile ? 'pl-8' : 'pl-12'}`}
      data-row={session.id}
      style={awayStyle(row, selected)}
    >
      <FadeLine className="flex-1" style={{ color: selected ? 'var(--color-text-primary)' : DIM }}>
        {session.title}
      </FadeLine>
      <span className="flex">
        <ThinkingTrail active={!!session.working} sandboxed={row.sandboxed} />
      </span>
    </div>
  );
}

/** Today's To do row (TodoMenuRow): first under its project, opening a menu of to-dos to start. No count pill. */
function TodoRow({ p }: { p: Project }) {
  const [open, setOpen] = useState(SCENE?.menu?.target === `todo:${p.name}`);
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-start"
      className="w-64"
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          data-todo={p.name}
          className={`relative ${ROW} pl-8 ${open ? 'bg-ink/[0.06]' : HOVER} cursor-default select-none`}
          onClick={() => setOpen(!open)}
        >
          <span className="absolute left-2 w-4 h-4 flex items-center justify-center text-text-tertiary">
            <TodoStackGlyph />
          </span>
          <span className="flex-1 min-w-0 truncate" style={{ color: open ? 'var(--color-text-primary)' : DIM }}>
            To do
          </span>
        </button>
      )}
    >
      {p.todos!.map((t) => (
        <MenuItem key={t} icon={<StageGlyph status="todo" />} label={t} onClick={() => setOpen(false)} />
      ))}
    </MenuPopover>
  );
}

/** Today's CloneRow: a project still arriving, its avatar at half opacity and progress in words. No drag, no menu. */
function CloneRow({ name, summary }: { name: string; summary: string }) {
  return (
    <div className={`${ROW} ${HOVER} cursor-default select-none`} data-clone={name}>
      <span className="w-4 flex items-center justify-center shrink-0 opacity-50">
        <ProjectIcon project={{ name }} />
      </span>
      <FadeLine className="flex-1" style={{ color: DIM }}>
        {name}
      </FadeLine>
      <span className="shrink-0 text-[12px] tabular-nums" style={{ color: DIM }}>
        {summary}
      </span>
    </div>
  );
}

/**
 * A group's header. Its icon turns into the fold caret under the pointer, so
 * the caret takes no column of its own.
 */
function Header({
  name,
  icon,
  actions,
  onContextMenu,
  pinned,
  defaultOpen = true,
  thinking = false,
  anchor,
  end,
  tooltip,
  style,
  children,
}: {
  /** The scene's handle on the header row, for opening its menu on load. */
  anchor?: (el: HTMLElement | null) => void;
  /** Words or a mark that stay in the end slot (an out-of-reach machine). */
  end?: ReactNode;
  /** Hover words (a machine's connection state, T-660 machineState). */
  tooltip?: string;
  style?: CSSProperties;
  pinned?: boolean;
  /** Something inside is thinking: shown, quietly, only while folded. */
  thinking?: boolean;
  defaultOpen?: boolean;
  name: string;
  icon: ReactNode;
  actions?: ReactNode;
  onContextMenu?: (e: MouseEvent) => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const hov = forcedHover(`header:${name}`);
  // One rhythm: only an expanded group's block gets space around it; folded and empty headers sit evenly.
  const expanded = open && !!children;
  const quiet = thinking && !open;
  return (
    <div
      data-open={expanded || undefined}
      className="flex flex-col data-[open]:mt-3 data-[open]:first:mt-0 [[data-open]+&]:mt-3"
      style={style}
    >
      <div
        ref={anchor}
        className={`group/header ${ROW} ${hov ? 'bg-ink/5' : HOVER} cursor-default select-none`}
        data-header={name}
        title={tooltip}
        onContextMenu={onContextMenu}
      >
        <button
          type="button"
          aria-label={open ? `Hide ${name}` : `Show ${name}`}
          className="w-4 h-4 flex items-center justify-center shrink-0"
          onClick={() => children && setOpen(!open)}
        >
          <span className={`${hov && children ? 'hidden' : 'flex'} ${children ? 'group-hover/header:hidden' : ''}`}>
            {icon}
          </span>
          {children && (
            <Icon
              name="caret-right"
              className={`w-3 h-3 ${hov ? 'block' : 'hidden'} group-hover/header:block text-text-secondary transition-transform duration-150`}
              style={{ transform: open ? 'rotate(90deg)' : 'none' }}
            />
          )}
        </button>
        <FadeLine className="flex-1 font-medium text-text-primary">{name}</FadeLine>
        <span className={`flex ${actions ? (pinned || hov ? 'hidden' : 'group-hover/header:hidden') : ''}`}>
          {end}
          <ThinkingTrail active={quiet} />
        </span>
        {actions && (
          <div className={`${pinned || hov ? 'flex' : 'hidden group-hover/header:flex'} gap-px -my-1 -mr-1`}>
            {actions}
          </div>
        )}
      </div>
      {open && children}
    </div>
  );
}

function projectMenu(p: Project): ContextMenuEntry[] {
  const earlier = EARLIER_PROJECT_CHATS[p.name] ?? [];
  return [
    { label: 'New terminal', icon: 'terminal', onClick: noop },
    { label: 'New sandbox terminal', icon: 'terminal', onClick: noop },
    { label: 'New chat', icon: 'chat-circle', onClick: noop },
    { label: 'New sandbox chat', icon: 'chat-circle', onClick: noop },
    ...(earlier.length > 0
      ? [
          {
            label: 'Earlier chats',
            icon: 'clock-counter-clockwise',
            submenu: earlier.map((label) => ({ label, onClick: noop })),
          },
        ]
      : []),
    { label: 'All terminals', icon: 'cards-three', onClick: noop },
    { separator: true },
    { label: 'Pull requests', icon: 'git-pull-request', onClick: noop },
    { label: 'Issues', icon: 'circle-dashed', onClick: noop },
    { label: 'Settings', icon: 'gear', onClick: noop },
  ];
}

/** Board, New task and More: today's hover buttons on a project, unchanged. */
function ProjectHeader({ p, thinking, children }: { p: Project; thinking?: boolean; children?: ReactNode }) {
  const items = projectMenu(p);
  const [menu, openMenu, close, anchor] = useMenu(`header:${p.name}`, items);
  // Reordering: the project being dragged is carried at half opacity, as today (dnd-kit in SidebarReact).
  const dragging = sceneData === 'drag' && p.name === 'meza';
  // A remote project names its machine at the header's end, with the out-of-reach mark when away (T-660's
  // machineLabel). Here the Projects view never splits into machine sections: that's the Machines view.
  const machine = MACHINES.find((m) => m.name === p.machine);
  return (
    <>
      <Header
        anchor={anchor}
        end={
          machine && (
            <span className="flex items-center gap-1 text-[12px]" style={{ color: DIM }}>
              {machine.away && <AwayMark />}
              {machine.name}
            </span>
          )
        }
        style={dragging ? { opacity: 0.5 } : undefined}
        name={p.name}
        icon={<ProjectIcon project={p} />}
        defaultOpen={!p.collapsed}
        thinking={thinking}
        pinned={menu !== null}
        onContextMenu={openMenu(items)}
        actions={
          <>
            <button type="button" aria-label="Board" className={ROW_BUTTON}>
              <Icon name="kanban" className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label={`New task in ${p.name}`}
              disabled={!!machine?.away}
              className={`${ROW_BUTTON} disabled:opacity-35 disabled:pointer-events-none`}
            >
              <Icon name="plus" className="w-3.5 h-3.5" />
            </button>
            <button type="button" aria-label={`More for ${p.name}`} className={ROW_BUTTON} onClick={openMenu(items)}>
              <Icon name="dots-three" className="w-3.5 h-3.5" />
            </button>
          </>
        }
      >
        {children}
      </Header>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={close} />}
    </>
  );
}

const tagsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => r.tags))].sort();

function ByProject({ rows }: { rows: Row[] }) {
  const tagsInUse = tagsOf(rows);
  // Today's words when there are no projects (SidebarReact).
  if (PROJECTS.length === 0) return <Note>No projects yet. Add one to list its tasks and terminals here.</Note>;
  // In the user's project order, as today; then projects still arriving; then folders with terminals but no
  // project (today's PathGroup), last.
  return (
    <div className="flex flex-col">
      {PROJECTS.map((p) => {
        const own = rows.filter((r) => r.project === p.name);
        const automations = AUTOMATIONS.filter((w) => w.project === p.name);
        // Nothing open: a bare header (decided). New task is the header's hover +; to-dos stay on the Board.
        if (own.length === 0 && automations.length === 0) return <ProjectHeader key={p.name} p={p} />;
        return (
          <ProjectHeader
            key={p.name}
            p={p}
            thinking={own.some((r) => r.state === 'working') || automations.some((w) => w.state === 'running')}
          >
            {/* Project chats first (decided), then today's To do row, then tasks and terminals as today. */}
            {arrange(own)
              .filter((r) => r.kind === 'chat')
              .map((r) => (
                <ItemRow key={r.id} row={r} tile={false} tagsInUse={tagsInUse} />
              ))}
            {automations.map((w) => (
              <AutomationRow key={w.id} w={w} tile={false} />
            ))}
            {!!p.todos?.length && <TodoRow p={p} />}
            {arrange(own)
              .filter((r) => r.kind !== 'chat')
              .map((r) => (
                <ItemRow key={r.id} row={r} tile={false} tagsInUse={tagsInUse} />
              ))}
          </ProjectHeader>
        );
      })}
      {CLONES.map((c) => (
        <CloneRow key={c.name} {...c} />
      ))}
      {PATHS.map((path) => (
        <Header key={path} name={path} icon={<span />}>
          {rows
            .filter((r) => r.project === path)
            .map((r) => (
              <ItemRow key={r.id} row={r} tile={false} tagsInUse={tagsInUse} />
            ))}
        </Header>
      ))}
    </div>
  );
}

/** T-660's out-of-reach mark: cloud-slash, tertiary. */
function AwayMark() {
  return (
    <span role="img" aria-label="Out of reach" className="flex w-3.5 justify-center text-text-tertiary">
      <ViewIcon view="cloud-slash" className="w-3 h-3" />
    </span>
  );
}

/** Inbox's failed mark: warning-circle, tertiary, the same weight as the out-of-reach mark. */
function FailedMark() {
  return (
    <span role="img" aria-label="Failed" className="flex w-3.5 justify-center text-text-tertiary">
      <Icon name="warning-circle" className="w-3 h-3" />
    </span>
  );
}

function AddRow({ label }: { label: string }) {
  return (
    <button type="button" className={`${ROW} ${HOVER} text-text-tertiary hover:text-text-secondary`}>
      <span className="w-4 flex items-center justify-center shrink-0">
        <Icon name="plus" className="w-3.5 h-3.5" />
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-[12.5px] leading-snug text-text-tertiary whitespace-normal">{children}</p>;
}

/** A project with nothing open, as a row of its machine: the tile and its name, quiet. */
function QuietProjectRow({ p, away }: { p: Project; away: boolean }) {
  return (
    <div
      className={`${ROW} ${HOVER} cursor-default select-none`}
      data-quiet={p.name}
      style={away ? { opacity: 0.45 } : undefined}
    >
      <span className="w-4 flex items-center justify-center shrink-0">
        <ProjectIcon project={p} />
      </span>
      <FadeLine className="flex-1" style={{ color: DIM }}>
        {p.name}
      </FadeLine>
    </div>
  );
}

function MachineGroup({ machine, rows }: { machine: Machine | null; rows: Row[] }) {
  const name = machine?.name ?? LOCAL;
  const machineItems: ContextMenuEntry[] = [
    ...(machine ? [{ label: 'Details', icon: 'desktop', onClick: noop }] : []),
    { label: 'Stop Sessions Here', icon: 'stop', onClick: noop },
  ];
  const [menu, openMenu, close, anchor] = useMenu(`header:${name}`, machineItems);
  // Out of reach, as 1.14 shows it (T-660 SidebarReact): its rows dimmed, the cloud-slash mark at the end.
  const away = !!machine?.away;
  const projects = PROJECTS.filter((p) => p.machine === name);
  // Terminals where no project is are on This Mac (remote paths always belong to a project).
  const own = rows.filter((r) => (projectOf(r)?.machine ?? LOCAL) === name);
  const quiet = projects.filter(
    (p) => !own.some((r) => r.project === p.name) && !AUTOMATIONS.some((a) => a.project === p.name),
  );
  const tagsInUse = tagsOf(rows);
  return (
    <>
      <Header
        name={name}
        icon={<Icon name="desktop" className="w-3.5 h-3.5 text-text-secondary" />}
        defaultOpen={!STATE_COLLAPSED.has(name)}
        thinking={own.some((r) => r.state === 'working') || AUTOMATIONS.some((a) => a.machine === name && a.state === 'running')}
        anchor={anchor}
        tooltip={machine ? MACHINE_WORDS[machine.status] : undefined}
        onContextMenu={openMenu(machineItems)}
        end={away && <AwayMark />}
      >
        <div className="flex flex-col" data-offline={away || undefined}>
          {/* Each project's items run together; standalone automations come last, as terminals with no project. */}
          {projects.flatMap((p) => {
            const mine = arrange(own.filter((r) => r.project === p.name));
            const item = (r: Row) => <ItemRow key={r.id} row={r} tile tagsInUse={tagsInUse} />;
            // As under a project header: its chats, then its automations, then the rest.
            return [
              ...mine.filter((r) => r.kind === 'chat').map(item),
              ...AUTOMATIONS.filter((a) => a.project === p.name).map((a) => <AutomationRow key={a.id} w={a} tile />),
              ...mine.filter((r) => r.kind !== 'chat').map(item),
            ];
          })}
          {own
            .filter((r) => !projectOf(r))
            .map((r) => (
              <ItemRow key={r.id} row={r} tile tagsInUse={tagsInUse} />
            ))}
          {quiet.map((p) => (
            <QuietProjectRow key={p.name} p={p} away={away} />
          ))}
          {AUTOMATIONS.filter((a) => a.project === null && a.machine === name && !a.pinned).map((a) => (
            <AutomationRow key={a.id} w={a} tile />
          ))}
          {!machine && CLONES.map((c) => <CloneRow key={c.name} {...c} />)}
          {projects.length === 0 && <AddRow label="New project" />}
        </div>
      </Header>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={close} />}
    </>
  );
}

function ByMachine({ rows, world }: { rows: Row[]; world: World }) {
  return (
    <div className="flex flex-col">
      <MachineGroup machine={null} rows={rows} />
      {world.machines.map((m) => (
        <MachineGroup key={m.name} machine={m} rows={rows} />
      ))}
    </div>
  );
}

/**
 * The Tags view's +: a new tag's name field, first in the list. Enter tags what's on screen with it, and
 * it sorts into place as a group holding that item; Escape or an empty name cancels.
 */
function NewTagField({ onDone }: { onDone: () => void }) {
  return (
    <div className={`${ROW} mb-3`} data-new-tag>
      <span className="w-4 flex items-center justify-center shrink-0">
        <Icon name="tag" className="w-3.5 h-3.5 text-text-secondary" />
      </span>
      <RenameField initial="" placeholder="New tag" onDone={onDone} />
    </div>
  );
}

function ByTag({ rows, newTag, onNewTagDone }: { rows: Row[]; newTag: boolean; onNewTagDone: () => void }) {
  const tags = tagsOf(rows);
  const field = newTag && <NewTagField onDone={onNewTagDone} />;
  if (tags.length === 0) {
    return (
      <div className="flex flex-col">
        {field}
        <Note>No tags yet. Tag a terminal from its header to group it here.</Note>
      </div>
    );
  }
  const groups = [
    ...tags.map((t) => ({ name: t, tag: true, rows: rows.filter((r) => r.tags.includes(t)) })),
    { name: 'No tag', tag: false, rows: rows.filter((r) => r.tags.length === 0) },
  ];
  return (
    <div className="flex flex-col">
      {field}
      {groups.map((g) => (
        <Header
          key={g.name}
          name={g.name}
          icon={<Icon name="tag" className={`w-3.5 h-3.5 text-text-secondary ${g.tag ? '' : 'opacity-0'}`} />}
          thinking={g.rows.some((r) => r.state === 'working')}
          defaultOpen={!STATE_COLLAPSED.has(g.name)}
        >
          {arrange(g.rows).map((r) => (
            <ItemRow key={r.id} row={r} tile tagsInUse={tags} />
          ))}
        </Header>
      ))}
    </div>
  );
}

function Flat({ rows, empty, tagsInUse }: { rows: Row[]; empty: string; tagsInUse: string[] }) {
  if (rows.length === 0) return <Note>{empty}</Note>;
  return (
    <div className="flex flex-col">
      {rows.map((r) => (
        <ItemRow key={r.id} row={r} tile tagsInUse={tagsInUse} />
      ))}
    </div>
  );
}

function List({
  view,
  world,
  newTag,
  onNewTagDone,
}: {
  view: View;
  world: World;
  newTag: boolean;
  onNewTagDone: () => void;
}) {
  // A scene can scroll the view to something below the fold.
  useEffect(() => {
    const el = SCENE?.scrollTo ? document.querySelector<HTMLElement>(SCENE.scrollTo) : null;
    const box = el?.closest<HTMLElement>('[data-view-area]');
    if (el && box) box.scrollTop = el.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 16;
  }, []);
  const rows = world.tagged ? ROWS : ROWS.map((r) => ({ ...r, tags: [] }));
  const tagsInUse = tagsOf(rows);
  switch (view) {
    case 'projects':
      return <ByProject rows={rows} />;
    case 'inbox':
      // The rows drawn bold anywhere (unread or waiting), and failed sessions (decided). Pinned chats stay
      // in the band.
      return (
        <Mixed
          chats={CHATS.filter((c) => !PINNED.includes(c.id) && wantsYou(c.state))}
          rows={rows.filter((r) => wantsYou(r.state) || r.state === 'failed')}
          automations={AUTOMATIONS.filter(inInbox)}
          empty="Nothing needs you."
          tagsInUse={tagsInUse}
          failedMarks
        />
      );
    case 'automations':
      return <ByAutomationProject />;
    case 'machines':
      return <ByMachine rows={rows} world={world} />;
    case 'tags':
      // As today's tag groups: no faint idle tasks (those list only where their project does).
      return <ByTag rows={rows.filter((r) => !r.closed)} newTag={newTag} onNewTagDone={onNewTagDone} />;
    case 'tasks':
      return <Flat rows={rows.filter((r) => r.kind === 'task')} empty="No tasks in progress." tagsInUse={tagsInUse} />;
    case 'chats':
      return (
        <Mixed
          chats={CHATS.filter((c) => !PINNED.includes(c.id))}
          rows={rows.filter((r) => r.kind === 'chat')}
          empty="No chats yet."
          tagsInUse={tagsInUse}
        />
      );
  }
}

/**
 * Main chats (the bubble on its own) and rows (tasks, project chats with their project's icon and the
 * bubble), flat, most recently active first. Chats view: every chat; Inbox: whatever needs you.
 */
function Mixed({
  chats,
  rows,
  empty,
  tagsInUse,
  failedMarks = false,
  automations = [],
}: {
  chats: HomeChat[];
  rows: Row[];
  automations?: Automation[];
  empty: string;
  tagsInUse: string[];
  failedMarks?: boolean;
}) {
  const items = [
    ...chats.map((chat) => ({
      ago: chat.ago,
      key: `chat:${chat.id}`,
      node: <ChatRow key={chat.id} chat={chat} tile />,
    })),
    ...rows.map((r) => ({
      ago: r.ago,
      key: `row:${r.id}`,
      node: <ItemRow key={r.id} row={r} tile tagsInUse={tagsInUse} failedMark={failedMarks} />,
    })),
    // An automation reaches Inbox when it starts failing (9 minutes ago) or a run needs you (this morning).
    ...automations.map((w) => ({ ago: isFailing(w) ? 9 : 240, key: `automation:${w.id}`, node: <AutomationRow key={w.id} w={w} tile /> })),
  ].sort((a, b) => a.ago - b.ago);
  if (items.length === 0) return <Note>{empty}</Note>;
  return <div className="flex flex-col">{items.map((i) => i.node)}</div>;
}

// ── Automations ─────────────────────────────────────────────────────────

/**
 * An automation's mark, in the column a chat's bubble takes: the Automations view's icon, the same for every
 * trigger and every state. State is told the way every row tells it, never by the mark.
 */
export function AutomationMark({ w }: { w: Automation }) {
  const stopped = w.state === 'paused' || w.state === 'failed';
  return (
    <span
      aria-hidden="true"
      className="w-4 h-4 flex items-center justify-center shrink-0"
      style={{ color: stopped ? 'var(--color-text-tertiary)' : DIM }}
    >
      <ViewIcon view="automations" />
    </span>
  );
}

/** In views that lead with project tiles (Inbox), an automation leads with its project's, as a task does. */
function AutomationTile({ w }: { w: Automation }) {
  const p = PROJECTS.find((x) => x.name === w.project);
  return (
    <span className="w-4 h-4 flex items-center justify-center shrink-0">
      {p ? <ProjectIcon project={p} /> : <AutomationMark w={w} />}
    </span>
  );
}

function automationMenu(w: Automation): ContextMenuEntry[] {
  const stopped = w.state === 'paused' || w.state === 'failed';
  // A standalone automation pins to the band as a main chat does; a project's has its place under the project.
  const pin: ContextMenuEntry[] = isStandalone(w)
    ? [
        w.pinned ? { label: 'Unpin', icon: 'x', onClick: noop } : { label: 'Pin to top', icon: 'arrow-up', onClick: noop },
        { separator: true },
      ]
    : [];
  return [
    ...pin,
    { label: 'Run now', icon: 'play', onClick: noop },
    stopped ? { label: 'Resume', icon: 'play', onClick: noop } : { label: 'Pause', icon: 'pause', onClick: noop },
    { label: 'Edit', icon: 'pencil-simple', onClick: noop },
    { separator: true },
    { label: 'Delete', icon: 'trash', danger: true, onClick: noop },
  ];
}

/**
 * An automation, told in the sidebar's own words: the thinking glyph while it runs, bold when a run needs
 * you, Inbox's failed mark when degraded or failed, faint when paused. The only text beyond its name is a
 * time that means something: the next run on a schedule, else the last run.
 */
function AutomationRow({ w, tile }: { w: Automation; tile: boolean }) {
  const items = automationMenu(w);
  const [menu, openMenu, close, anchor] = useMenu(`automation:${w.id}`, items);
  const selected = w.id === SELECTED;
  const stopped = w.state === 'paused' || w.state === 'failed';
  const fg =
    selected || w.needsYou
      ? 'var(--color-text-primary)'
      : stopped
        ? 'var(--color-text-tertiary)'
        : DIM;
  const time = timeLine(w);
  return (
    <div
      ref={anchor}
      title={[w.title, isStandalone(w) ? w.machine : null, timeWords(w)].filter(Boolean).join('\n')}
      data-automation={w.id}
      className={`group/row relative ${ROW} ${selected ? 'bg-accent/15' : HOVER} cursor-default select-none ${tile ? '' : 'pl-8'}`}
      onContextMenu={openMenu(items)}
    >
      <span className={tile ? 'flex' : 'absolute left-2 inset-y-0 flex items-center'}>
        {tile ? <AutomationTile w={w} /> : <AutomationMark w={w} />}
      </span>
      <FadeLine className="flex-1" style={{ color: fg, fontWeight: w.needsYou ? 600 : undefined }}>
        {w.title}
      </FadeLine>
      <span className="flex items-center gap-1.5 group-hover/row:hidden">
        {time && (
          <span className="shrink-0 text-[12px] tabular-nums" style={{ color: DIM }}>
            {time}
          </span>
        )}
        {isFailing(w) && <FailedMark />}
        <ThinkingTrail active={w.state === 'running'} />
      </span>
      <button
        type="button"
        aria-label={`More for ${w.title}`}
        className={`${ROW_BUTTON} -my-1 hidden group-hover/row:flex`}
        onClick={openMenu(items)}
      >
        <Icon name="dots-three" className="w-3.5 h-3.5" />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={close} />}
    </div>
  );
}

/**
 * Every automation on every machine. Standalone ones first, flat, as main chats lead the Chats view
 * (pinned ones stay in the band); then each project's under its header, which names a remote machine.
 */
function ByAutomationProject() {
  const standalone = AUTOMATIONS.filter((a) => isStandalone(a) && !a.pinned);
  const projects = PROJECTS.filter((p) => AUTOMATIONS.some((a) => a.project === p.name));
  if (standalone.length + projects.length === 0) return <Note>No automations yet.</Note>;
  return (
    <div className="flex flex-col">
      {standalone.length > 0 && (
        <div className="flex flex-col" data-standalone>
          {standalone.map((a) => (
            <AutomationRow key={a.id} w={a} tile />
          ))}
        </div>
      )}
      {projects.map((p) => (
        <ProjectHeader key={p.name} p={p} thinking={AUTOMATIONS.some((a) => a.project === p.name && a.state === 'running')}>
          {AUTOMATIONS.filter((a) => a.project === p.name).map((a) => (
            <AutomationRow key={a.id} w={a} tile={false} />
          ))}
        </ProjectHeader>
      ))}
    </div>
  );
}

// ── Chat's conversations ───────────────────────────────────────────────

/** Pinned chats the band shows before its list scrolls. */
const PINS_SHOWN = 5;

function ChatRow({
  chat,
  tile = false,
  pinned = false,
  dragging = false,
}: {
  chat: HomeChat;
  tile?: boolean;
  pinned?: boolean;
  /** Being dragged to a new place in the band: half opacity, as project reorder today. */
  dragging?: boolean;
}) {
  const key = pinned ? `pinned:${chat.id}` : `chat:${chat.id}`;
  const items: ContextMenuEntry[] = [
    pinned ? { label: 'Unpin', icon: 'x', onClick: noop } : { label: 'Pin to top', icon: 'arrow-up', onClick: noop },
    { separator: true },
    { label: 'Rename', icon: 'pencil-simple', onClick: noop },
    { label: 'Delete', icon: 'trash', danger: true, onClick: noop },
  ];
  const [menu, openMenu, close, anchor] = useMenu(key, items);
  const selected = chat.id === SELECTED;
  const hov = forcedHover(key);
  return (
    <div
      ref={anchor}
      className={`group/row relative ${ROW} ${tile ? '' : 'pl-8'} ${selected ? 'bg-accent/15' : hov ? 'bg-ink/5' : HOVER} cursor-default select-none`}
      data-chat={chat.id}
      data-pinned={pinned || undefined}
      style={dragging ? { opacity: 0.5 } : undefined}
      onContextMenu={openMenu(items)}
    >
      {tile && (
        <span className="w-4 h-4 flex items-center justify-center shrink-0">
          <LoneBubble />
        </span>
      )}
      <FadeLine
        className="flex-1"
        style={{
          color: selected ? 'var(--color-text-primary)' : color(chat.state, false),
          fontWeight: wantsYou(chat.state) ? 600 : undefined,
        }}
      >
        {chat.title}
      </FadeLine>
      <span className={hov ? 'hidden' : 'flex group-hover/row:hidden'}>
        <ThinkingTrail active={chat.state === 'working'} />
      </span>
      <div className={`${hov ? 'flex' : 'hidden group-hover/row:flex'} gap-px -my-1 -mr-1`}>
        <button type="button" aria-label={`More for ${chat.title}`} className={ROW_BUTTON} onClick={openMenu(items)}>
          <Icon name="dots-three" className="w-3.5 h-3.5" />
        </button>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={close} />}
    </div>
  );
}

/** The project settings dropdown: SettingsTrigger opening MenuPopover's MenuItems. */
function ViewPicker({
  view,
  setView,
  open,
  setOpen,
}: {
  view: View;
  setView: (v: View) => void;
  open: boolean;
  setOpen: (o: boolean) => void;
}) {
  // Keyboard: Space or Enter on the trigger opens it with focus on the current view; ↑/↓ move, Enter
  // picks, Escape closes (MenuPopover). A scene can open it with focus on a given item.
  const byKey = useRef(false);
  useEffect(() => {
    if (!open || !(byKey.current || SCENE?.pickerFocus)) return;
    const t = setTimeout(() => {
      const want = SCENE?.pickerFocus ?? view;
      document.querySelector<HTMLElement>(`[data-view-wrap="${want}"] > button`)?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [open, view]);
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...document.querySelectorAll<HTMLElement>('[data-view-wrap] > button')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };
  return (
    <MenuPopover
      open={open}
      onOpenChange={setOpen}
      placement="bottom-start"
      className="w-44"
      trigger={(ref) => (
        // SettingsTrigger's button, with the view's icon before its name.
        <button
          ref={ref}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="View"
          className="btn-secondary btn-compact shrink-0 max-w-[14rem] flex items-center gap-1.5"
          onKeyDown={(e) => {
            if (e.key === ' ' || e.key === 'Enter') byKey.current = true;
          }}
          onClick={() => {
            if (!open) setTimeout(() => (byKey.current = false), 50);
            setOpen(!open);
          }}
        >
          <ViewIcon view={view} />
          <span className="truncate">{VIEWS.find((v) => v.id === view)!.label}</span>
          <Icon name="caret-down" className="w-3 h-3 shrink-0" />
        </button>
      )}
    >
      <div className="flex flex-col" onKeyDown={onMenuKey}>
        {VIEWS.map((v) => (
          <span key={v.id} className="contents" data-view-wrap={v.id}>
            <MenuItem
              icon={<ViewIcon view={v.id} />}
              label={v.label}
              selected={v.id === view}
              onClick={() => {
                setOpen(false);
                setView(v.id);
              }}
            />
          </span>
        ))}
      </div>
    </MenuPopover>
  );
}

/**
 * The pinned chats. Past five the list scrolls inside the band with its last 20px fading. The selected
 * pin is always scrolled into sight. A bold (unread or waiting) pin out of sight below turns the fade into
 * the words "Unread below", which scroll to it when clicked.
 */
function PinList({ pins }: { pins: HomeChat[] }) {
  const list = useRef<HTMLDivElement>(null);
  const [hiddenBold, setHiddenBold] = useState<number | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const capped = pins.length > PINS_SHOWN;
  const measure = () => {
    const el = list.current;
    if (!el || !capped) return setHiddenBold(null);
    setScrolled(el.scrollTop > 0);
    const bottom = el.scrollTop + el.clientHeight - 20;
    const i = pins.findIndex((c, i) => wantsYou(c.state) && i * 28 + 14 > bottom);
    setHiddenBold(i < 0 ? null : i);
  };
  useEffect(() => {
    const i = pins.findIndex((c) => c.id === SELECTED);
    // Scrolled within the band only (scrollIntoView would move the window too).
    const el = list.current;
    if (el && capped && i >= 0) el.scrollTop = Math.max(0, (i + 1) * 28 - el.clientHeight + 20);
    measure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Scrolled down, the top edge fades too (as today's Chats box: whichever end has more past it).
  const fade = `linear-gradient(to bottom, ${scrolled ? 'transparent, #000 20px' : '#000'}, #000 calc(100% - 20px), transparent)`;
  return (
    <div className="relative">
      <div
        ref={list}
        onScroll={measure}
        className="flex flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0"
        style={capped ? { maxHeight: PINS_SHOWN * 28 + 14, maskImage: fade, WebkitMaskImage: fade } : undefined}
      >
        {pins.map((chat, i) => (
          <ChatRow
            key={chat.id}
            chat={chat}
            tile
            pinned
            dragging={sceneData === 'drag-pinned' && i === 1}
          />
        ))}
        {AUTOMATIONS.filter((a) => a.pinned).map((a) => (
          <AutomationRow key={a.id} w={a} tile />
        ))}
      </div>

      {hiddenBold !== null && (
        <button
          type="button"
          data-unread-below
          className="absolute inset-x-0 bottom-0 h-5 pl-8 text-left text-[12px] font-semibold text-text-primary"
          onClick={() => {
            const el = list.current;
            if (el) el.scrollTo({ top: (hiddenBold + 1) * 28 - el.clientHeight + 20, behavior: 'smooth' });
          }}
        >
          Unread below
        </button>
      )}
    </div>
  );
}

/**
 * What the + on the picker's line does in each view; undefined hides it. Its words are its tooltip and
 * its accessible name.
 */
function viewPlus(view: View): string | undefined {
  // Tasks: New task in the project of what's on screen, else the last one a task was made in (the mock's
  // stand-in: the first reachable project). The sheet's project picker can change it.
  const onScreen = ROWS.find((r) => r.id === SELECTED || r.sessions?.some((x) => x.id === SELECTED));
  const reachable = (p: Project) => !MACHINES.find((m) => m.name === p.machine)?.away;
  const own = onScreen && projectOf(onScreen);
  const target = own && reachable(own) ? own : PROJECTS.find(reachable);
  switch (view) {
    case 'projects':
      // Today's Add project flow (the footer button it replaces). New tasks stay on each header's hover +.
      return 'Add project';
    case 'tasks':
      // No reachable project: nothing to make a task in (Add project is the Projects view's +).
      return target && `New task in ${target.name}`;
    case 'inbox':
      // Nothing is made in Inbox.
      return undefined;
    case 'machines':
      return 'Add machine';
    case 'tags':
      // Tags what's on screen; hidden when that can't be tagged (a main chat, or nothing).
      return onScreen ? 'New tag' : undefined;
    case 'chats':
      // A new main chat, unpinned, first in this view. With Chat off there are no main chats to make.
      return CHAT_ON ? 'New chat' : undefined;
    case 'automations':
      return 'New automation';
  }
}

/**
 * The window's two title bars, laid out as one (`?scene=toolbar-*`). C, the default: the sidebar's row holds
 * what belongs to the sidebar (Hide sidebar beside the traffic lights, Search and New chat at its end); Back
 * and Forward sit on the content's bar, where today's app already puts the arrows when the sidebar is hidden.
 * A: everything but the toggle moves right in the sidebar, arrows to the content.
 */
export const TOOLBAR: 'a' | 'c' = SCENE?.toolbar ?? 'c';

function HideSidebar() {
  return (
    <TooltipButton text="Hide sidebar" className={HEADER_BUTTON}>
      <Icon name="sidebar-simple" />
    </TooltipButton>
  );
}

function SearchButton() {
  return (
    <span className="flex" data-search>
      <TooltipButton text="Search" className={HEADER_BUTTON}>
        <Icon name="magnifying-glass" />
      </TooltipButton>
    </span>
  );
}

function NewChatButton() {
  // Hidden with Chat off; the new chat is on screen, unpinned, first in Chats.
  if (!CHAT_ON) return null;
  return (
    <span className="flex" data-new-chat>
      <TooltipButton text="New chat" className={HEADER_BUTTON}>
        <ViewIcon view="note-pencil" className="" />
      </TooltipButton>
    </span>
  );
}

/** The sidebar's title bar row: 72px, under the traffic lights. */
function SidebarToolbar() {
  // C: Hide sidebar at 88px from the window's edge, the same spot as today's Show sidebar on the
  // content bar when the sidebar is hidden (TitleBarReact leftPad 88), so it never moves.
  const toggleFirst = TOOLBAR !== 'a';
  return (
    <div className="h-[72px] shrink-0 flex items-center gap-0.5 px-2.5" data-toolbar={TOOLBAR}>
      {toggleFirst && (
        <span className="flex ml-[78px]">
          <HideSidebar />
        </span>
      )}
      <span className="flex-1" />
      {TOOLBAR === 'a' && (
        <>
          <NewChatButton />
          <SearchButton />
          <HideSidebar />
        </>
      )}
      {TOOLBAR === 'c' && (
        <>
          <SearchButton />
          <NewChatButton />
        </>
      )}
    </div>
  );
}

/** Back and Forward on the content's bar, before its title, as today's HistoryArrows when the sidebar is away. */
export function ContentArrows() {
  return (
    <div className="flex items-center shrink-0" data-arrows>
      <TooltipButton text="Back" className={ARROW}>
        <Icon name="caret-left" />
      </TooltipButton>
      <TooltipButton text="Forward" className={ARROW}>
        <Icon name="caret-right" />
      </TooltipButton>
    </div>
  );
}

function FooterButton({ icon, label }: { icon: string; label: string }) {
  return (
    <button
      type="button"
      className={`w-full h-7 flex items-center gap-2.5 pl-1.5 rounded-[7px] text-[13px] text-text-secondary hover:text-text-primary ${HOVER}`}
    >
      <Icon name={icon} className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}

export function Sidebar({
  view,
  setView,
  world,
  menu,
  setMenu,
}: {
  view: View;
  setView: (v: View) => void;
  world: World;
  menu: string | null;
  setMenu: (m: string | null) => void;
}) {
  const pins = PINNED.map((id) => CHATS.find((c) => c.id === id)!);
  const [newTag, setNewTag] = useState(!!SCENE?.newTag);
  const plus = viewPlus(view);
  const picker = (
    <ViewPicker view={view} setView={setView} open={menu === 'view'} setOpen={(o) => setMenu(o ? 'view' : null)} />
  );
  return (
    <aside
      data-sidebar
      className="h-full shrink-0 flex flex-col"
      style={
        {
          width: SCENE?.width ?? 264,
          '--sidebar-bg': 'color-mix(in srgb, var(--color-surface) 22%, var(--color-background))',
          background: 'var(--sidebar-bg)',
        } as CSSProperties
      }
    >
      <SidebarToolbar />

      {/* The band: the pinned chats only, fixed. Past five pins its list scrolls inside it (as today's Chats
          box caps its rows). No pins, or Chat off: no band at all. */}
      {pins.length > 0 && (
        <div className="shrink-0 px-2.5 pt-1 pb-3 flex flex-col" data-band>
          <PinList pins={pins} />
        </div>
      )}
      <div
        data-view-area
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 pb-4 flex flex-col [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {/* The view's first row, sticky: the picker and the view's +, which belong to the view. The list
            scrolls under it; its fill is the sidebar's, so rows don't show through. Under the band it carries
            the seam at its top; with no band it sits right under the title bar row, with no seam. */}
        <div
          data-picker-row
          className={`sticky top-0 z-[1] shrink-0 -mx-2.5 px-2.5 pb-3 ${pins.length > 0 ? 'pt-3 pane-seam-top' : 'pt-1'}`}
          style={{ background: 'var(--sidebar-bg)' }}
        >
          <div className="flex items-center pl-1">
            {picker}
            {/* The view's +: on the picker's line, so it belongs to the view showing (decided). */}
            {plus && (
              <span className="ml-auto mr-1 flex" data-view-plus={view}>
                <TooltipButton text={plus} className={ROW_BUTTON} onClick={() => view === 'tags' && setNewTag(true)}>
                  <Icon name="plus" className="w-3.5 h-3.5" />
                </TooltipButton>
              </span>
            )}
          </div>
        </div>
        <List key={view} view={view} world={world} newTag={newTag} onNewTagDone={() => setNewTag(false)} />
      </div>

      <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top">
        <FooterButton icon="gear" label="Settings" />
      </div>
    </aside>
  );
}
