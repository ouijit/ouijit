import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../stores/appStore';
import { stackFrom, stackMembers, stackOf, terminalUnit, useTerminalStore } from '../../stores/terminalStore';
import type { TerminalDisplayState } from '../../stores/terminalDisplay';
import type { Project, SandboxBackendId, TaskWithWorkspace } from '../../types';
import { useUIStore } from '../../stores/uiStore';
import { focusTerminal, openTaskChat, openTaskSession, openTaskTerminal } from '../navigation';
import { startTodo } from '../../services/taskStartService';
import { MenuItem, MenuPopover } from '../ui/Menu';
import { ContextMenu, type ContextMenuEntry } from '../ui/ContextMenu';
import { BranchFromTaskDialog } from '../dialogs/BranchFromTaskDialog';
import { useChatStore } from '../../stores/chatStore';
import { taskEntries } from '../kanban/taskMenu';
import { renameTerminal } from '../terminal/terminalActions';
import { trashProjectChat } from '../chat/chatActions';
import { BlockedGlyph, chatBlocked } from '../chat/ChatBlocked';
import { loadTasks, useProjectConfig } from '../../stores/projectDataStore';
import { useExperimentalStore } from '../../stores/experimentalStore';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import { machineNameOf, useUnavailable } from '../machines/machineState';

import { Icon } from '../terminal/Icon';
import { StatusGlyph } from '../terminal/StatusDot';
import { useAsking, useWantsYou, wantsYou } from '../terminal/wantsYou';
import { Tooltip } from '../ui/Tooltip';
import { FadeLine } from '../ui/FadeLine';
import { StageGlyph, StageIcon, TodoStackGlyph } from './StageIcon';
import { useDisplayFields, useStableIds } from '../../stores/terminalSelectors';
import { formatSince, groupByTask, listedOrder, unitsFor, type TaskGroup } from './sidebarTree';
import { isModKey } from '../../utils/modKey';
import { selectionEntries, TagPrompt } from './SelectionMenu';
import { openTaskSheet } from '../../utils/openTaskComposer';

const NO_BACKENDS: SandboxBackendId[] = [];

export const ROW =
  'w-full h-7 flex items-center gap-2 pl-2 pr-2.5 rounded-[7px] text-[13px] text-left whitespace-nowrap transition-colors duration-100';
export const ROW_IDLE = 'hover:bg-ink/5';
export const ROW_SELECTED = 'bg-accent/15';
const ROW_SELECTED_FADED = 'bg-ink/10';

/** Rows of a project on a machine out of reach. */
export const FadedRows = createContext(false);

export function rowSelected(selected: boolean, faded: boolean): string {
  if (!selected) return ROW_IDLE;
  return faded ? ROW_SELECTED_FADED : ROW_SELECTED;
}

export function fadeStyle(faded: boolean, selected = false): CSSProperties | undefined {
  return faded ? { opacity: selected ? 0.7 : 0.45 } : undefined;
}
const DIM = 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)';
/** A task with no terminal open: there, but nothing is happening in it. */
const FAINT = 'var(--color-text-tertiary)';

/** Ticks often enough for "4m" to stay true. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The front card of the stack on screen, whether or not the window has focus. */
export function useShownPtyId(): string | undefined {
  const stack = useAppStore((s) => (s.selection.kind === 'terminal' ? s.selection.stack : null));
  return useTerminalStore((s) => (stack ? stackMembers(s, stack)[0] : undefined));
}

/** Every terminal in the stack on screen. */
function useOnScreen(): string[] {
  const stack = useAppStore((s) => (s.selection.kind === 'terminal' ? s.selection.stack : null));
  return useTerminalStore(useShallow((s) => (stack ? stackMembers(s, stack) : [])));
}

export function homeRelative(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, '~');
}

function projectNameOf(projects: Project[], projectPath: string): string {
  return projects.find((p) => p.path === projectPath)?.name ?? homeRelative(projectPath);
}

function whereFrom(projectName: string, projectPath: string): string {
  return machineHostOf(projectPath)
    ? `${projectName} · ${machineNameOf(projectPath, useMachineStore.getState().machines)}`
    : projectName;
}

export function useProjectName(projectPath: string): string {
  return useAppStore((s) => projectNameOf(s.projects, projectPath));
}

function statusPhrase(display: Pick<TerminalDisplayState, 'status' | 'statusSince'>, now: number): string {
  const since = formatSince(now - display.statusSince);
  const duration = since === 'now' ? 'a moment' : since;
  return `${display.status === 'thinking' ? 'Working' : 'Ready'} for ${duration}`;
}

function rowTooltip(title: string, projectName: string, status: string): ReactNode {
  return (
    <span className="flex flex-col">
      <span>{title}</span>
      <span className="font-normal text-text-secondary">
        {projectName} · {status}
      </span>
    </span>
  );
}

/**
 * Scrolls a row into view in the sidebar's own scroller when it becomes the one
 * on screen. scrollIntoView also scrolls every clipped ancestor, which pushes the
 * sidebar's header and the window's title bar out of view.
 */
function useRevealed(selected: boolean) {
  const ref = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const row = ref.current;
    if (!selected || !row) return;
    const scroller = row.closest<HTMLElement>('[data-sidebar-scroller]');
    if (!scroller) return;
    const rowBox = row.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    if (rowBox.top < box.top) scroller.scrollTop -= box.top - rowBox.top;
    else if (rowBox.bottom > box.bottom) scroller.scrollTop += rowBox.bottom - box.bottom;
  }, [selected]);
  return ref;
}

interface RowProps {
  icon: ReactNode;
  title: string;
  tooltip: ReactNode;
  bright: boolean;
  faint?: boolean;
  /** Set in weight too, so an unread row stands apart from the one on screen. */
  unread?: boolean;
  selected?: boolean;
  mono?: boolean;
  detail?: ReactNode;
  trailing?: ReactNode;
  /** At the row's end, outside the title's tooltip, for marks with a tooltip of their own. */
  end?: ReactNode;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Swaps the title for a field, prefilled, until committed or cancelled. */
  rename?: Rename;
  ptyId?: string;
  offline?: boolean;
}

export interface Rename {
  initial: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}

function RenameField({ initial, onCommit, onCancel }: Rename) {
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    if (value && value.trim() && value.trim() !== initial) onCommit(value.trim());
    else onCancel();
  };
  return (
    <input
      autoFocus
      defaultValue={initial}
      aria-label="Name"
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(null);
      }}
      className="flex-1 min-w-0 bg-transparent border-0 border-b border-accent p-0 text-[13px] text-text-primary outline-none"
    />
  );
}

/**
 * A row's menu from its "…", at the button rather than the pointer: the same
 * menu right-clicking it opens, whose handler reads only where to put it.
 */
function MoreButton({
  title,
  onMenu,
  open,
  setOpen,
}: {
  title: string;
  onMenu: (e: React.MouseEvent) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    // The menu closes on the next press anywhere, or Escape; the button stays lit until then.
    const id = setTimeout(() => {
      document.addEventListener('mousedown', close, { once: true });
      document.addEventListener('keydown', close, { once: true });
    }, 0);
    return () => {
      clearTimeout(id);
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open, setOpen]);
  return (
    <button
      type="button"
      aria-label={`More for ${title}`}
      aria-haspopup="menu"
      aria-expanded={open}
      className={`absolute right-1 top-0.5 w-6 h-6 items-center justify-center rounded-md transition-colors duration-100 ${
        open
          ? 'flex bg-ink/10 text-text-primary'
          : 'hidden group-hover/row:flex group-has-[:focus-visible]/row:flex text-text-secondary hover:text-text-primary hover:bg-ink/10'
      }`}
      onClick={(e) => {
        e.stopPropagation();
        const box = e.currentTarget.getBoundingClientRect();
        setOpen(true);
        onMenu({
          preventDefault: () => {},
          stopPropagation: () => {},
          clientX: box.left,
          clientY: box.bottom + 4,
        } as unknown as React.MouseEvent);
      }}
    >
      <Icon name="dots-three" className="w-3.5 h-3.5" />
    </button>
  );
}

export function SidebarRow({
  icon,
  title,
  tooltip,
  bright,
  faint = false,
  unread = false,
  selected = false,
  mono,
  detail,
  trailing,
  end,
  onClick,
  onContextMenu,
  rename,
  ptyId,
  offline = false,
}: RowProps) {
  const ref = useRevealed(selected);
  const [menuOpen, setMenuOpen] = useState(false);
  const faded = useContext(FadedRows) || offline;
  // The click is taken here rather than on the button so the icon, which has a
  // tooltip of its own, opens the row too; the button's click bubbles to it.
  return (
    <div
      className={`group/row relative ${ROW} ${rowSelected(selected, faded)} cursor-default select-none`}
      style={fadeStyle(faded, selected)}
      data-sidebar-row
      data-offline={offline || undefined}
      data-selected={selected || undefined}
      data-pty-id={ptyId}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      {icon != null && <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">{icon}</span>}
      {rename ? (
        <RenameField {...rename} />
      ) : (
        <Tooltip text={tooltip} placement="right" delay={500}>
          {(tipRef, tipProps) => (
            <button
              ref={(node) => {
                ref.current = node;
                tipRef(node);
              }}
              {...tipProps}
              type="button"
              className={`flex-1 min-w-0 h-full flex items-center gap-2 bg-transparent border-none p-0 text-left outline-none ${
                onContextMenu && !trailing
                  ? `group-hover/row:pr-5 group-has-[:focus-visible]/row:pr-5 ${menuOpen ? 'pr-5' : ''}`
                  : ''
              }`}
              aria-current={selected ? 'true' : undefined}
              data-bright={bright ? 'true' : undefined}
              data-faint={faint ? 'true' : undefined}
            >
              <FadeLine
                className={`flex-1 ${mono ? 'font-mono text-[11.5px]' : ''}`}
                style={{
                  color: bright ? 'var(--color-text-primary)' : faint ? FAINT : DIM,
                  fontWeight: unread ? 600 : undefined,
                }}
              >
                {title}
              </FadeLine>
              {detail && <span className="shrink-0 font-mono text-[10.5px] text-text-tertiary">{detail}</span>}
              {onContextMenu && trailing ? (
                // Hidden under the row's "…" while it can be pressed, and while its menu is open,
                // when the pointer has moved off the row into the menu.
                <span
                  className="flex shrink-0 group-hover/row:invisible group-has-[:focus-visible]/row:invisible group-has-[[aria-haspopup]:focus]/row:invisible"
                  style={menuOpen ? { visibility: 'hidden' } : undefined}
                >
                  {trailing}
                </span>
              ) : (
                trailing
              )}
            </button>
          )}
        </Tooltip>
      )}
      {end}
      {onContextMenu && !rename && (
        <MoreButton title={title} onMenu={onContextMenu} open={menuOpen} setOpen={setMenuOpen} />
      )}
    </div>
  );
}

type RowDisplay = Pick<
  TerminalDisplayState,
  'ptyId' | 'projectPath' | 'label' | 'lastOscTitle' | 'status' | 'statusSince' | 'surface' | 'sandboxProvider'
>;

/** What a row draws from its terminal, so a push of anything else leaves the row alone. */
function rowDisplay(d: TerminalDisplayState | undefined): RowDisplay | undefined {
  return (
    d && {
      ptyId: d.ptyId,
      projectPath: d.projectPath,
      label: d.label,
      lastOscTitle: d.lastOscTitle,
      status: d.status,
      statusSince: d.statusSince,
      surface: d.surface,
      sandboxProvider: d.sandboxProvider,
    }
  );
}

function StatusSlot({ display }: { display: RowDisplay }) {
  const unread = useWantsYou(display.ptyId);
  const blocked = useChatStore((s) => chatBlocked(s.sessions[display.ptyId]?.info));
  const unsandboxed = useChatStore((s) => !!s.sessions[display.ptyId]?.info.unsandboxed);
  // A chat is not a process to keep an eye on: like Chat's own rows, it shows only working, finished or failed.
  const quiet = display.surface === 'chat' && display.status !== 'thinking' && display.status !== 'error' && !unread;
  return (
    <span className="w-3.5 flex items-center justify-center shrink-0">
      {blocked ? (
        <BlockedGlyph blocked={blocked} />
      ) : (
        !quiet && (
          <StatusGlyph
            status={display.status}
            sandboxProvider={unsandboxed ? undefined : display.sandboxProvider}
            unread={unread}
          />
        )
      )}
    </span>
  );
}

interface TerminalRowProps {
  ptyId: string;
  title: (display: RowDisplay) => string;
  icon: ReactNode;
  mono?: boolean;
  detail?: string | null | ((display: RowDisplay) => string | null);
  shown: string | undefined;
  selected: boolean;
  now: number;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  rename?: Rename;
  offline?: boolean;
}

function TerminalRow({
  ptyId,
  title,
  icon,
  mono,
  detail,
  shown,
  selected,
  now,
  onClick,
  onContextMenu,
  rename,
  offline,
}: TerminalRowProps) {
  const display = useTerminalStore(useShallow((s) => rowDisplay(s.displayStates[ptyId])));
  const unread = useWantsYou(ptyId);
  const projectName = useProjectName(display?.projectPath ?? '');
  if (!display) return null;
  const text = title(display);
  return (
    <SidebarRow
      ptyId={ptyId}
      icon={icon}
      title={text}
      mono={mono}
      tooltip={rowTooltip(text, projectName, statusPhrase(display, now))}
      bright={unread || ptyId === shown}
      unread={unread}
      selected={selected}
      detail={typeof detail === 'function' ? detail(display) : detail}
      trailing={<StatusSlot display={display} />}
      onClick={onClick}
      onContextMenu={onContextMenu}
      rename={rename}
      offline={offline}
    />
  );
}

type MenuAt = { x: number; y: number; ptyId: string | null };

function useRowMenu(): [MenuAt | null, (ptyId: string | null) => (e: React.MouseEvent) => void, () => void] {
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const open = (ptyId: string | null) => (e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, ptyId });
  };
  return [menu, open, () => setMenu(null)];
}

function renameTask(projectPath: string, taskNumber: number, name: string): void {
  void window.api.task.setName(projectPath, taskNumber, name).then(() => loadTasks(projectPath));
}

/**
 * A row's key in its group, `at`, and what a plain click on it does. `pick`
 * wraps that click so a modifier adds the row to the stack on screen instead.
 */
type PickRow = (at: string, alone: () => void) => (e: React.MouseEvent) => void;
/** Likewise for right-click: a row of a stack of several gets the menu for all of it. */
type RowMenu = (at: string, own: (e: React.MouseEvent) => void) => (e: React.MouseEvent) => void;

interface PlacedRowProps {
  /** Under a tag a row names its project, and a task is picked terminal by terminal. */
  underTag: boolean;
  /** Only when it is one of this row's terminals. */
  shown: string | undefined;
  /** This row's terminals that are on screen. */
  onScreen: string[];
  now: number;
  pick: PickRow;
  rowMenu: RowMenu;
}

/** A task's rows, with the menu the board card and the terminal header give it. */
const TaskRows = memo(function TaskRows({
  group,
  underTag,
  shown,
  onScreen,
  now,
  pick,
  rowMenu,
}: PlacedRowProps & { group: TaskGroup }) {
  const at = group.key;
  const { projectPath, task } = group;
  const ownStack = stackOf({ ptyId: '', projectPath, taskId: group.taskId });
  const projectName = useProjectName(projectPath);
  const away = useUnavailable(projectPath);
  const fields = useDisplayFields(group.ptyIds, TASK_ROW_FIELDS);
  const displays = group.ptyIds.map((id) => fields[id]);
  const asking = useAsking();
  const anyUnread = useTerminalStore((s) => group.ptyIds.some((id) => wantsYou(s, id, asking)));
  const sandboxProviders = useProjectConfig(projectPath)?.availableSandboxProviders ?? NO_BACKENDS;
  const github = useExperimentalStore((s) => s.flagsByProject[projectPath]?.github ?? false);
  const linear = useExperimentalStore((s) => s.flagsByProject[projectPath]?.linear ?? false);
  const [menu, openMenu, closeMenu] = useRowMenu();
  const [renaming, setRenaming] = useState<'task' | string | null>(null);
  const [branchingFrom, setBranchingFrom] = useState(false);

  const taskTitle = task?.name || displays[0]?.label || 'Untitled';
  const icon = task ? <StageIcon status={task.status} /> : <Icon name="terminal-window" className="w-3.5 h-3.5" />;
  const detail = underTag ? whereFrom(projectName, projectPath) : null;
  const offline = underTag && away;

  const menuItems = (ptyId: string | null): ContextMenuEntry[] => {
    const items: ContextMenuEntry[] = task
      ? taskEntries({
          projectPath,
          task,
          sandboxProviders,
          terminals: group.ptyIds.flatMap((id) => {
            const display = useTerminalStore.getState().displayStates[id];
            return display && !display.isLoading ? [display] : [];
          }),
          trackers: { github, linear },
          openTerminal: (provider) => void openTaskTerminal(projectPath, task, provider),
          openSession: (surface, place) => void openTaskSession(projectPath, task, surface, place),
          chats: useChatStore.getState().cardChats[projectPath],
          openChat: (chat) => void openTaskChat(projectPath, task, chat),
          showTerminal: (id) => void focusTerminal(id),
          branchFrom: () => setBranchingFrom(true),
          rename: () => setRenaming('task'),
        })
      : [];
    if (ptyId) {
      items.push({
        label: task ? 'Rename terminal' : 'Rename',
        icon: 'pencil-simple',
        onClick: () => setRenaming(ptyId),
      });
    }
    return items;
  };

  const taskRename: Rename | undefined =
    renaming === 'task' && task
      ? {
          initial: task.name ?? '',
          onCommit: (name) => renameTask(projectPath, task.taskNumber, name),
          onCancel: () => setRenaming(null),
        }
      : undefined;
  const terminalRename = (ptyId: string): Rename | undefined =>
    renaming === ptyId
      ? {
          initial: useTerminalStore.getState().displayStates[ptyId]?.label ?? '',
          onCommit: (label) => renameTerminal(ptyId, label),
          onCancel: () => setRenaming(null),
        }
      : undefined;
  // Committing leaves the field to the store update that follows; the flag clears either way.
  const commitAndClose = (rename: Rename | undefined): Rename | undefined =>
    rename && {
      ...rename,
      onCommit: (value) => {
        rename.onCommit(value);
        setRenaming(null);
      },
    };

  const single = group.ptyIds.length === 1;
  const front = displays[0];

  return (
    <>
      {!front && task ? (
        <SidebarRow
          icon={icon}
          title={taskTitle}
          tooltip={rowTooltip(taskTitle, projectName, 'No terminal open')}
          bright={false}
          faint
          offline={offline}
          onClick={pick(at, () => void openTaskTerminal(projectPath, task, undefined, { stack: ownStack }))}
          onContextMenu={rowMenu(at, openMenu(null))}
          rename={commitAndClose(taskRename)}
        />
      ) : single ? (
        <TerminalRow
          ptyId={group.ptyIds[0]}
          title={() => taskTitle}
          icon={icon}
          detail={detail}
          offline={offline}
          shown={shown}
          selected={onScreen.includes(group.ptyIds[0])}
          now={now}
          onClick={pick(at, () => void focusTerminal(group.ptyIds[0], { stack: ownStack }))}
          onContextMenu={rowMenu(at, openMenu(group.ptyIds[0]))}
          rename={commitAndClose(taskRename ?? terminalRename(group.ptyIds[0]))}
        />
      ) : (
        <>
          {front && (
            <SidebarRow
              icon={icon}
              title={taskTitle}
              tooltip={rowTooltip(taskTitle, projectName, statusPhrase(front, now))}
              bright={anyUnread}
              unread={anyUnread}
              selected={group.ptyIds.every((id) => onScreen.includes(id))}
              detail={detail}
              offline={offline}
              onClick={pick(at, () => {
                const { order } = useTerminalStore.getState();
                const latest = order.find((id) => group.ptyIds.includes(id)) ?? group.ptyIds[0];
                void focusTerminal(latest, { stack: ownStack });
              })}
              onContextMenu={rowMenu(at, openMenu(null))}
              rename={commitAndClose(taskRename)}
            />
          )}
          {group.ptyIds.map((ptyId) => (
            <TerminalRow
              key={ptyId}
              ptyId={ptyId}
              title={(d) => d.lastOscTitle || d.label}
              mono
              icon={<span className="font-mono text-xs opacity-45">└</span>}
              offline={offline}
              shown={shown}
              selected={onScreen.includes(ptyId)}
              now={now}
              onClick={pick(
                terminalUnit(ptyId),
                () => void focusTerminal(ptyId, { stack: stackFrom([terminalUnit(ptyId)]) }),
              )}
              onContextMenu={rowMenu(terminalUnit(ptyId), openMenu(ptyId))}
              rename={commitAndClose(terminalRename(ptyId))}
            />
          ))}
        </>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.ptyId)} onClose={closeMenu} />}
      {branchingFrom && task && (
        <BranchFromTaskDialog
          projectPath={projectPath}
          parentTask={task}
          onClose={(created) => {
            setBranchingFrom(false);
            if (created) loadTasks(projectPath);
          }}
        />
      )}
    </>
  );
}, sameRowProps);

/** A project's to-dos with no terminal open, in board order; one that has a terminal is listed as a task. */
function waitingTodos(projectTasks: TaskWithWorkspace[], listed: TaskGroup[]): TaskWithWorkspace[] {
  const open = new Set(listed.map((group) => group.taskId));
  return projectTasks
    .filter((task) => task.status === 'todo' && !open.has(task.taskNumber))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Past this many to-dos the menu gains a field to filter them. */
const FILTER_FROM = 8;

/** One row for a project's waiting to-dos, opening a menu that starts the one picked. */
function TodoMenuRow({ projectPath, todos }: { projectPath: string; todos: TaskWithWorkspace[] }) {
  const faded = useContext(FadedRows);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = todos.filter((task) => words.every((word) => (task.name ?? '').toLowerCase().includes(word)));

  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const start = (task: TaskWithWorkspace) => {
    close();
    startTodo(projectPath, task);
  };
  const walkRows = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    if (rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    rows[Math.max(0, Math.min(rows.length - 1, event.key === 'ArrowDown' ? at + 1 : at - 1))]?.focus();
  };

  return (
    <MenuPopover
      open={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      placement="bottom-start"
      className="w-64 max-h-[22rem]"
      header={
        todos.length > FILTER_FROM && (
          <label className="flex items-center gap-2 h-8 px-2.5 rounded-[7px] bg-ink/[0.05] focus-within:bg-ink/[0.08] transition-colors duration-150">
            <Icon name="magnifying-glass" className="w-3.5 h-3.5 shrink-0 text-text-tertiary" />
            <input
              autoFocus
              aria-label="Filter to-dos"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Escape clears the query first, and only then reaches the menu's own close.
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery('');
                }
                if (e.key === 'Enter' && shown.length > 0) start(shown[0]);
                walkRows(e);
              }}
              placeholder="Filter"
              className="flex-1 min-w-0 bg-transparent border-none outline-none text-sm text-text-primary placeholder:text-text-tertiary"
            />
          </label>
        )
      }
      trigger={(ref) => (
        <button
          ref={ref}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          className={`${ROW} ${open ? 'bg-ink/[0.06]' : ROW_IDLE} cursor-default select-none`}
          style={fadeStyle(faded)}
          onClick={() => (open ? close() : setOpen(true))}
          onKeyDown={(e) => open && walkRows(e)}
        >
          <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
            <TodoStackGlyph />
          </span>
          <span className="flex-1 min-w-0 truncate" style={{ color: open ? 'var(--color-text-primary)' : DIM }}>
            To do
          </span>
          <span className="shrink-0 min-w-[18px] h-[17px] px-1.5 rounded-full bg-ink/[0.07] flex items-center justify-center text-[11px] font-medium text-text-secondary">
            {todos.length}
          </span>
        </button>
      )}
    >
      <div ref={listRef} onKeyDown={walkRows}>
        {shown.map((task) => (
          <MenuItem
            key={task.taskNumber}
            icon={<StageGlyph status="todo" />}
            label={task.name || 'Untitled'}
            onClick={() => start(task)}
          />
        ))}
        {shown.length === 0 && <div className="px-2.5 py-1.5 text-sm text-text-tertiary">No match</div>}
      </div>
    </MenuPopover>
  );
}

export function AddRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`${ROW} ${ROW_IDLE} text-text-tertiary hover:text-text-secondary`}
      style={fadeStyle(useContext(FadedRows))}
      onClick={onClick}
    >
      <Icon name="plus" className="w-3.5 h-3.5" />
      <span className="truncate">{label}</span>
    </button>
  );
}

const ShellRow = memo(function ShellRow({
  ptyId,
  underTag,
  shown,
  onScreen,
  now,
  pick,
  rowMenu,
}: PlacedRowProps & { ptyId: string }) {
  const at = terminalUnit(ptyId);
  const [menu, openMenu, closeMenu] = useRowMenu();
  const [renaming, setRenaming] = useState(false);
  const [tagging, setTagging] = useState<{ x: number; y: number } | null>(null);
  const chat = useTerminalStore((s) => s.displayStates[ptyId]?.surface === 'chat');
  const away = useUnavailable(useTerminalStore((s) => s.displayStates[ptyId]?.projectPath));
  return (
    <>
      <TerminalRow
        ptyId={ptyId}
        title={(d) => d.label || 'Shell'}
        icon={<Icon name={chat ? 'chat-circle' : 'terminal-window'} className="w-3.5 h-3.5 text-text-tertiary" />}
        detail={
          underTag
            ? (d) => whereFrom(projectNameOf(useAppStore.getState().projects, d.projectPath), d.projectPath)
            : undefined
        }
        offline={underTag && away}
        shown={shown}
        selected={onScreen.includes(ptyId)}
        now={now}
        onClick={pick(
          at,
          () => void focusTerminal(ptyId, { stack: stackOf({ ptyId, projectPath: '', taskId: null }) }),
        )}
        onContextMenu={rowMenu(at, openMenu(ptyId))}
        rename={
          renaming
            ? {
                initial: useTerminalStore.getState().displayStates[ptyId]?.label ?? '',
                onCommit: (label) => {
                  renameTerminal(ptyId, label);
                  setRenaming(false);
                },
                onCancel: () => setRenaming(false),
              }
            : undefined
        }
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            { label: 'Rename', icon: 'pencil-simple', onClick: () => setRenaming(true) },
            ...selectionEntries([ptyId], () => setTagging({ x: menu.x, y: menu.y })),
            ...(chat
              ? [{ label: 'Delete', icon: 'trash', danger: true, onClick: () => void trashProjectChat(ptyId) }]
              : []),
          ]}
          onClose={closeMenu}
        />
      )}
      {tagging && <TagPrompt {...tagging} ptyIds={[ptyId]} onClose={() => setTagging(null)} />}
    </>
  );
}, sameRowProps);

/** Props equal when each is the same value, or an array or object holding the same values. */
function sameRowProps<P extends object>(a: P, b: P): boolean {
  const keys = Object.keys(a) as (keyof P)[];
  return keys.length === Object.keys(b).length && keys.every((key) => sameShallow(a[key], b[key], 1));
}

function sameShallow(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  if (depth === 0 || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      sameShallow((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth - 1),
    )
  );
}

const GROUPING = ['projectPath', 'taskId'] as const;
const TASK_ROW_FIELDS = ['label', 'status', 'statusSince'] as const;

/** A group's tasks in board order, then its shells. */
export function GroupRows({
  ptyIds,
  underTag = false,
  projectOrder,
  idleIn,
}: {
  ptyIds: string[];
  underTag?: boolean;
  projectOrder?: string[];
  /** The project whose in-progress and in-review tasks stay listed with no terminal open. */
  idleIn?: string;
}) {
  const ids = useStableIds(ptyIds);
  const displays = useDisplayFields(ids, GROUPING);
  const tasksByProject = useAppStore((s) => s.taskCacheByProject);
  const shown = useShownPtyId();
  const onScreen = useOnScreen();
  const now = useNow();
  const anchor = useRef<string | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number; ptyIds: string[] } | null>(null);
  const [tagging, setTagging] = useState<{ x: number; y: number; ptyIds: string[] } | null>(null);
  const grouped = useMemo(
    () => groupByTask(ids, displays, tasksByProject, projectOrder, idleIn),
    [ids, displays, tasksByProject, projectOrder, idleIn],
  );
  const { tasks, shells } = grouped;

  const todos = idleIn ? waitingTodos(tasksByProject[idleIn] ?? [], tasks) : [];
  const todoRow = idleIn && todos.length > 0 && <TodoMenuRow projectPath={idleIn} todos={todos} />;

  // Every row in the order drawn, each with the terminals clicking it picks.
  const rows = useMemo(() => {
    const out: { key: string; ptyIds: string[]; idle?: TaskGroup }[] = [];
    for (const group of tasks) {
      if (group.ptyIds.length === 0) out.push({ key: group.key, ptyIds: [], idle: group });
      else out.push({ key: group.key, ptyIds: group.ptyIds });
      if (group.ptyIds.length > 1) out.push(...group.ptyIds.map((id) => ({ key: terminalUnit(id), ptyIds: [id] })));
    }
    out.push(...shells.map((id) => ({ key: terminalUnit(id), ptyIds: [id] })));
    return out;
  }, [tasks, shells]);

  // Rows are memoized, so these stay the same functions and read the group as it is at the click.
  const latest = useRef({ ids, rows, grouped, underTag, projectOrder, idleIn });
  latest.current = { ids, rows, grouped, underTag, projectOrder, idleIn };

  const pick: PickRow = useCallback(
    (key, alone) => (e) => {
      const { ids, rows, grouped, underTag, projectOrder, idleIn } = latest.current;
      const at = rows.findIndex((row) => row.key === key);
      const toggling = isModKey(e);
      const ranging = e.shiftKey && anchor.current !== null;
      const members = onScreenHere(ids);
      if ((!toggling && !ranging) || members.length === 0 || at < 0) {
        anchor.current = key;
        alone();
        return;
      }
      const row = rows[at];
      const next = new Set(members);
      let picked = [row];
      if (ranging) {
        const from = Math.max(
          0,
          rows.findIndex((r) => r.key === anchor.current),
        );
        const [lo, hi] = [from, at].sort((a, b) => a - b);
        picked = rows.slice(lo, hi + 1);
        for (const id of picked.flatMap((r) => r.ptyIds)) next.add(id);
      } else {
        anchor.current = key;
        const leaving = row.ptyIds.length > 0 && row.ptyIds.every((id) => next.has(id));
        for (const id of row.ptyIds) {
          if (leaving) next.delete(id);
          else next.add(id);
        }
      }
      // Picking a task with nothing open resumes it, as clicking it alone does.
      const waking = picked.flatMap((r) => (r.idle?.task ? [{ ...r.idle, task: r.idle.task }] : []));
      const units = unitsFor(next, grouped, !underTag);
      for (const idle of waking) units.push(stackOf({ ptyId: '', projectPath: idle.projectPath, taskId: idle.taskId }));
      if (units.length === 0) return;
      const stack = stackFrom(units);
      void Promise.all(waking.map((idle) => openTaskTerminal(idle.projectPath, idle.task, undefined, { stack }))).then(
        () => showInListOrder(stack, projectOrder, idleIn),
      );
    },
    [],
  );

  const rowMenu: RowMenu = useCallback(
    (key, own) => (e) => {
      const { ids, rows } = latest.current;
      const members = onScreenHere(ids);
      const { selection } = useAppStore.getState();
      const front = useTerminalStore.getState().displayStates[members[0]];
      const many = front !== undefined && selection.kind === 'terminal' && stackOf(front) !== selection.stack;
      const row = rows.find((r) => r.key === key);
      if (!many || !row?.ptyIds.some((id) => members.includes(id))) return own(e);
      e.preventDefault();
      setSelectionMenu({ x: e.clientX, y: e.clientY, ptyIds: members });
    },
    [],
  );

  if (idleIn && tasks.length === 0 && shells.length === 0) {
    return (
      <>
        {todoRow}
        <AddRow label="New task" onClick={() => openTaskSheet(idleIn)} />
      </>
    );
  }

  const placed = { underTag, now, pick, rowMenu };
  const visible = (members: string[]) => onScreen.filter((id) => members.includes(id));
  return (
    <>
      {todoRow}
      {tasks.map((group) => (
        <TaskRows
          key={group.key}
          group={group}
          shown={shown && group.ptyIds.includes(shown) ? shown : undefined}
          onScreen={visible(group.ptyIds)}
          {...placed}
        />
      ))}
      {shells.map((ptyId) => (
        <ShellRow
          key={ptyId}
          ptyId={ptyId}
          shown={shown === ptyId ? shown : undefined}
          onScreen={visible([ptyId])}
          {...placed}
        />
      ))}
      {selectionMenu && (
        <ContextMenu
          x={selectionMenu.x}
          y={selectionMenu.y}
          items={selectionEntries(selectionMenu.ptyIds, () => setTagging(selectionMenu))}
          onClose={() => setSelectionMenu(null)}
        />
      )}
      {tagging && <TagPrompt {...tagging} onClose={() => setTagging(null)} />}
    </>
  );
}

/**
 * The part of the stack on screen that is in this group. A task's stack can
 * hold terminals listed elsewhere, under another tag; picking more here leaves
 * those behind, since a stack stays in one group.
 */
/**
 * Shows `stack` with its cards in the order the sidebar lists them. The front
 * card sits lowest, so it is the last one listed and the rest peek out above it
 * the way the list runs; ⌘W then walks up the list.
 */
export function showInListOrder(stack: string, projectOrder?: string[], idleIn?: string): void {
  const terminals = useTerminalStore.getState();
  const members = new Set(stackMembers(terminals, stack));
  // In the order the sidebar's groups are fed, so a task's terminals line up with its rows.
  const listedIds = Object.values(terminals.terminalsByProject)
    .flat()
    .filter((id) => members.has(id));
  const tasks = useAppStore.getState().taskCacheByProject;
  const grouped = groupByTask(listedIds, terminals.displayStates, tasks, projectOrder, idleIn);
  const frontFirst = listedOrder(grouped).reverse();
  if (frontFirst.length === 0) return;
  useTerminalStore.getState().restoreOrder(frontFirst);
  void focusTerminal(frontFirst[0], { stack });
}

function onScreenHere(ptyIds: string[]): string[] {
  const { selection } = useAppStore.getState();
  if (selection.kind !== 'terminal') return [];
  return stackMembers(useTerminalStore.getState(), selection.stack).filter((id) => ptyIds.includes(id));
}

/** A group's state, for a line that stands for several: what most needs the user, then what is still going. */
export type GroupState = 'unread' | 'thinking' | 'ready';

export function mostUrgent(states: GroupState[]): GroupState | null {
  if (states.includes('unread')) return 'unread';
  if (states.includes('thinking')) return 'thinking';
  return states.includes('ready') ? 'ready' : null;
}

export function GroupMark({ state }: { state: GroupState | null }) {
  if (!state) return null;
  return (
    <span className="w-3.5 flex items-center justify-center shrink-0" data-testid="group-mark" data-state={state}>
      <StatusGlyph status={state === 'thinking' ? 'thinking' : 'ready'} unread={state === 'unread'} />
    </span>
  );
}

/** For a group folded away: whether any of its terminals wants the user, or failing that is working. */
export function GroupDots({ ptyIds }: { ptyIds: string[] }) {
  const asking = useAsking();
  const state = useTerminalStore((s) =>
    mostUrgent(
      ptyIds.flatMap((id): GroupState[] => {
        // Before thinking: an agent waiting on an ask is still working, as far as its status says.
        if (wantsYou(s, id, asking)) return ['unread'];
        return s.displayStates[id]?.status === 'thinking' ? ['thinking'] : [];
      }),
    ),
  );
  return <GroupMark state={state} />;
}

export function useGroupCollapsed(key: string): [boolean, () => void] {
  const collapsed = useUIStore((s) => !!s.collapsedGroups[key]);
  return [collapsed, () => useUIStore.getState().toggleGroupCollapsed(key)];
}
