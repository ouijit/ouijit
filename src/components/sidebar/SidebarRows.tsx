import {
  Fragment,
  memo,
  useCallback,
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
import { SANDBOX_LABELS, isActiveSandbox } from '../../types';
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
import { loadTasks, useProjectConfig } from '../../stores/projectDataStore';
import { useExperimentalStore } from '../../stores/experimentalStore';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import { machineNameOf, useUnavailable } from '../machines/machineState';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { UNTITLED_CHAT, titleFromMessage } from '../../chat/preferences';
import { deleteHomeChat, openHomeChat } from '../chat/homeChatActions';
import { useWaitingPlaces } from '../waiting/placement';
import { LoneBubble, Tile } from './ChatBubble';

import { Icon } from '../terminal/Icon';
import { StatusGlyph } from '../terminal/StatusDot';
import { useAsking, wantsYou } from '../terminal/wantsYou';
import { Tooltip } from '../ui/Tooltip';
import { FadeLine } from '../ui/FadeLine';
import { StageGlyph, TodoStackGlyph } from './StageIcon';
import { useDisplayFields, useStableIds } from '../../stores/terminalSelectors';
import {
  formatSince,
  groupByTask,
  groupedOf,
  listedOrder,
  unitsFor,
  type RowEntry,
  type TaskGroup,
} from './sidebarTree';
import { isModKey } from '../../utils/modKey';
import { selectionEntries, tagEntry, TagPrompt } from './SelectionMenu';

const NO_BACKENDS: SandboxBackendId[] = [];

export const ROW =
  'w-full h-7 flex items-center gap-2 pl-2 pr-2 rounded-[7px] text-[13px] text-left whitespace-nowrap transition-colors duration-100 motion-reduce:transition-none';
export const ROW_IDLE = 'hover:bg-ink/5';
export const ROW_SELECTED = 'bg-accent/15';
const ROW_SELECTED_FADED = 'bg-ink/10';
export const ROW_BUTTON =
  'w-6 h-6 flex items-center justify-center rounded-md transition-colors duration-100 motion-reduce:transition-none';
export const rowButtonState = (active: boolean) =>
  active ? 'bg-ink/10 text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-ink/10';

/** A row's padding when it has no leading icon: its title starts where a leading icon's row title would. */
const UNDER_HEADER = 'pl-8';
/** A task's session under it, one step further in. */
const SESSION_UNDER_HEADER = 'pl-12';

export function rowSelected(selected: boolean, faded: boolean): string {
  if (!selected) return ROW_IDLE;
  return faded ? ROW_SELECTED_FADED : ROW_SELECTED;
}

export function fadeStyle(faded: boolean, selected = false): CSSProperties | undefined {
  return faded ? { opacity: selected ? 0.7 : 0.45 } : undefined;
}
export const DIM = 'color-mix(in srgb, var(--color-text-primary) 62%, transparent)';
/** A task with no terminal open: there, but nothing is happening in it. */
const FAINT = 'var(--color-text-tertiary)';

/** Ticks often enough for "4m" to stay true. */
export function useNow(): number {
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
export function useOnScreen(): string[] {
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

function statusPhrase(
  display: Pick<TerminalDisplayState, 'status' | 'statusSince' | 'sandboxProvider'>,
  now: number,
): string {
  const since = formatSince(now - display.statusSince);
  const duration = since === 'now' ? 'a moment' : since;
  const phrase = `${display.status === 'thinking' ? 'Working' : 'Ready'} for ${duration}`;
  return isActiveSandbox(display.sandboxProvider) ? `${phrase} · ${SANDBOX_LABELS[display.sandboxProvider]}` : phrase;
}

function rowTooltip(title: string, where: string, status: string): ReactNode {
  return (
    <span className="flex flex-col">
      <span>{title}</span>
      <span className="font-normal text-text-secondary">
        {where} · {status}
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
    // The sticky picker row covers the scroller's top.
    const top = box.top + (scroller.querySelector<HTMLElement>('[data-picker-row]')?.offsetHeight ?? 0);
    if (rowBox.top < top) scroller.scrollTop -= top - rowBox.top;
    else if (rowBox.bottom > box.bottom) scroller.scrollTop += rowBox.bottom - box.bottom;
  }, [selected]);
  return ref;
}

interface RowProps {
  icon?: ReactNode;
  /** In place of `icon`, drawn as given: a 16px avatar, tile or bubble. */
  lead?: ReactNode;
  /** Padding at the row's start, where it differs from a row led by an icon. */
  pad?: string;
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
  /** Read after the title by assistive tech only, for what the row says by its look. */
  spoken?: string;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Swaps the title for a field, prefilled, until committed or cancelled. */
  rename?: Rename;
  ptyId?: string;
  offline?: boolean;
  rowProps?: Record<string, unknown>;
  style?: CSSProperties;
}

export interface Rename {
  initial: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}

export function RenameField({ initial, onCommit, onCancel, placeholder }: Rename & { placeholder?: string }) {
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
      placeholder={placeholder}
      aria-label={placeholder ?? 'Name'}
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value);
        if (e.key === 'Escape') finish(null);
      }}
      className="flex-1 min-w-0 bg-transparent border-0 border-b border-accent p-0 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary"
    />
  );
}

/** A row's menu closes on the next press anywhere, or a key; `open` stays set until then. */
function useMenuOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const id = setTimeout(() => {
      document.addEventListener('mousedown', close, { once: true });
      document.addEventListener('keydown', close, { once: true });
    }, 0);
    return () => {
      clearTimeout(id);
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  return [open, setOpen];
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
  return (
    <button
      type="button"
      aria-label={`More for ${title}`}
      aria-haspopup="menu"
      aria-expanded={open}
      className={`${ROW_BUTTON} -my-1 shrink-0 ${
        open
          ? 'flex bg-ink/10 text-text-primary'
          : `hidden group-hover/row:flex group-has-[:focus-visible]/row:flex ${rowButtonState(false)}`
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
  lead,
  pad,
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
  spoken,
  onClick,
  onContextMenu,
  rename,
  ptyId,
  offline = false,
  rowProps,
  style,
}: RowProps) {
  const ref = useRevealed(selected);
  const [menuOpen, setMenuOpen] = useMenuOpen();
  const [contextOpen, setContextOpen] = useMenuOpen();
  const [rowNode, setRowNode] = useState<HTMLDivElement | null>(null);
  // The click is taken here rather than on the button so the icon, which has a
  // tooltip of its own, opens the row too; the button's click bubbles to it.
  return (
    <div
      {...rowProps}
      ref={setRowNode}
      className={`group/row relative ${ROW} ${pad ?? ''} ${rowSelected(selected, offline)} cursor-default select-none`}
      style={{ ...fadeStyle(offline, selected), ...style }}
      data-sidebar-row
      data-offline={offline || undefined}
      data-selected={selected || undefined}
      data-pty-id={ptyId}
      onClick={onClick}
      onContextMenu={
        onContextMenu &&
        ((e) => {
          setContextOpen(true);
          onContextMenu(e);
        })
      }
    >
      {lead}
      {icon != null && <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">{icon}</span>}
      {rename ? (
        <RenameField {...rename} />
      ) : (
        <Tooltip
          text={tooltip}
          disabled={menuOpen || contextOpen}
          positionReference={rowNode}
          placement="right"
          delay={500}
        >
          {(tipRef, tipProps) => (
            <button
              ref={(node) => {
                ref.current = node;
                tipRef(node);
              }}
              {...tipProps}
              type="button"
              className="flex-1 min-w-0 h-full flex items-center gap-2 bg-transparent border-none p-0 text-left outline-none"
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
                {spoken && <span className="sr-only">{spoken}</span>}
              </FadeLine>
              {detail && <span className="shrink-0 font-mono text-[10.5px] text-text-tertiary">{detail}</span>}
              {onContextMenu && trailing ? (
                // Gives way to the row's "…" while it can be pressed, and while its menu is open,
                // when the pointer has moved off the row into the menu.
                <span
                  className="flex shrink-0 group-hover/row:hidden group-has-[:focus-visible]/row:hidden"
                  style={menuOpen ? { display: 'none' } : undefined}
                >
                  {trailing}
                </span>
              ) : (
                trailing || <span className="shrink-0" />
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

/** The thinking glyph in its 14px slot, ringed when the agent runs sandboxed. */
export function ThinkingMark({ sandboxProvider }: { sandboxProvider?: TerminalDisplayState['sandboxProvider'] }) {
  return (
    <span role="img" aria-label="Thinking" className="w-3.5 flex items-center justify-center shrink-0">
      <StatusGlyph status="thinking" sandboxProvider={sandboxProvider} />
    </span>
  );
}

/** Inbox's reason for listing a session that failed, which elsewhere shows nothing. */
export function FailedMark() {
  return (
    <span role="img" aria-label="Failed" className="flex w-3.5 justify-center shrink-0 text-text-tertiary">
      <Icon name="warning-circle" className="w-3 h-3" />
    </span>
  );
}

/** What a row draws from its terminal, so a push of anything else leaves the row alone. */
type RowDisplay = Pick<
  TerminalDisplayState,
  | 'ptyId'
  | 'projectPath'
  | 'label'
  | 'lastOscTitle'
  | 'status'
  | 'statusSince'
  | 'lastViewedAt'
  | 'surface'
  | 'sandboxProvider'
>;

function rowDisplay(d: TerminalDisplayState | undefined): RowDisplay | undefined {
  return (
    d && {
      ptyId: d.ptyId,
      projectPath: d.projectPath,
      label: d.label,
      lastOscTitle: d.lastOscTitle,
      status: d.status,
      statusSince: d.statusSince,
      lastViewedAt: d.lastViewedAt,
      surface: d.surface,
      sandboxProvider: d.sandboxProvider,
    }
  );
}

/** A chat that runs outside the sandbox its card names wears no ring. */
function useRingedProvider(ptyId: string, provider: TerminalDisplayState['sandboxProvider']) {
  const unsandboxed = useChatStore((s) => !!s.sessions[ptyId]?.info.unsandboxed);
  return unsandboxed ? undefined : provider;
}

/** Whether a terminal wants the user, and how: for the words assistive tech reads in place of the bold. */
function useWanting(ptyIds: string[]): 'waiting' | 'unread' | null {
  const asking = useAsking();
  return useTerminalStore((s) => {
    const wanting = ptyIds.filter((id) => wantsYou(s, id, asking));
    if (wanting.length === 0) return null;
    return wanting.some((id) => asking.includes(id)) ? 'waiting' : 'unread';
  });
}

const SPOKEN = { waiting: ', waiting on you', unread: ', unread' } as const;

function spokenFor(chat: boolean, wanting: 'waiting' | 'unread' | null): string | undefined {
  const words = `${chat ? ', chat' : ''}${wanting ? SPOKEN[wanting] : ''}`;
  return words || undefined;
}

interface TerminalRowProps {
  ptyId: string;
  title: (display: RowDisplay) => string;
  lead?: ReactNode;
  pad?: string;
  chat?: boolean;
  failedMark: boolean;
  selected: boolean;
  now: number;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  rename?: Rename;
}

function TerminalRow({
  ptyId,
  title,
  lead,
  pad,
  chat = false,
  failedMark,
  selected,
  now,
  onClick,
  onContextMenu,
  rename,
}: TerminalRowProps) {
  const display = useTerminalStore(useShallow((s) => rowDisplay(s.displayStates[ptyId])));
  const wanting = useWanting(useMemo(() => [ptyId], [ptyId]));
  const projectName = useProjectName(display?.projectPath ?? '');
  const away = useUnavailable(display?.projectPath);
  const provider = useRingedProvider(ptyId, display?.sandboxProvider);
  if (!display) return null;
  const text = title(display);
  return (
    <SidebarRow
      ptyId={ptyId}
      lead={lead}
      pad={pad}
      title={text}
      tooltip={rowTooltip(text, whereFrom(projectName, display.projectPath), statusPhrase(display, now))}
      bright={!!wanting || selected}
      unread={!!wanting}
      spoken={spokenFor(chat, wanting)}
      selected={selected}
      trailing={
        failedMark && display.status === 'error' ? (
          <FailedMark />
        ) : (
          display.status === 'thinking' && <ThinkingMark sandboxProvider={provider} />
        )
      }
      onClick={onClick}
      onContextMenu={onContextMenu}
      rename={rename}
      offline={away}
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
  /** Led by its project's avatar, rather than indented under its project's header. */
  tiled: boolean;
  /** Inbox's: a failed session carries the failed mark. */
  failedMark: boolean;
  /** This row's terminals that are on screen. */
  onScreen: string[];
  now: number;
  pick: PickRow;
  rowMenu: RowMenu;
}

function withTag(items: ContextMenuEntry[], tag: ContextMenuEntry): ContextMenuEntry[] {
  const at = items.findIndex((item) => 'label' in item && item.label === 'Move to');
  if (at < 0) return [...items, tag];
  return [...items.slice(0, at), tag, ...items.slice(at)];
}

/** A task's rows, with the menu the board card and the terminal header give it. */
const TaskRows = memo(function TaskRows({
  group,
  tiled,
  failedMark,
  sessions,
  onScreen,
  now,
  pick,
  rowMenu,
}: PlacedRowProps & { group: TaskGroup; sessions: boolean }) {
  const at = group.key;
  const { projectPath, task } = group;
  const ownStack = stackOf({ ptyId: '', projectPath, taskId: group.taskId });
  const fields = useDisplayFields(group.ptyIds, TASK_ROW_FIELDS);
  const displays = group.ptyIds.map((id) => fields[id]);
  const sandboxProviders = useProjectConfig(projectPath)?.availableSandboxProviders ?? NO_BACKENDS;
  const github = useExperimentalStore((s) => s.flagsByProject[projectPath]?.github ?? false);
  const linear = useExperimentalStore((s) => s.flagsByProject[projectPath]?.linear ?? false);
  const [menu, openMenu, closeMenu] = useRowMenu();
  const [renaming, setRenaming] = useState<'task' | string | null>(null);
  const [branchingFrom, setBranchingFrom] = useState(false);
  const [tagging, setTagging] = useState<{ x: number; y: number } | null>(null);

  const taskTitle = task?.name || displays[0]?.label || 'Untitled';
  const lead = tiled ? <Tile projectPath={projectPath} chat={false} /> : undefined;
  const pad = tiled ? undefined : UNDER_HEADER;
  const sessionPad = tiled ? UNDER_HEADER : SESSION_UNDER_HEADER;

  const menuItems = (ptyId: string | null, x: number, y: number): ContextMenuEntry[] => {
    const terminals = group.ptyIds.flatMap((id) => {
      const display = useTerminalStore.getState().displayStates[id];
      return display && !display.isLoading ? [display] : [];
    });
    let items: ContextMenuEntry[] = task
      ? taskEntries({
          projectPath,
          task,
          sandboxProviders,
          terminals,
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
    const tagged = ptyId ? [ptyId] : group.ptyIds;
    if (tagged.length > 0)
      items = withTag(
        items,
        tagEntry(tagged, () => setTagging({ x, y })),
      );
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

  return (
    <>
      {(task || displays[0]) && (
        <ItemRow
          projectPath={projectPath}
          ptyIds={group.ptyIds}
          title={taskTitle}
          lead={lead}
          pad={pad}
          failedMark={failedMark}
          onScreen={onScreen}
          now={now}
          onClick={pick(at, () => {
            if (group.ptyIds.length === 0) {
              if (task) void openTaskTerminal(projectPath, task, undefined, { stack: ownStack });
              return;
            }
            const { order } = useTerminalStore.getState();
            const latest = order.find((id) => group.ptyIds.includes(id)) ?? group.ptyIds[0];
            void focusTerminal(latest, { stack: ownStack });
          })}
          onContextMenu={rowMenu(at, openMenu(single ? group.ptyIds[0] : null))}
          rename={commitAndClose(single ? (taskRename ?? terminalRename(group.ptyIds[0])) : taskRename)}
        />
      )}
      {!single && (
        <>
          {sessions &&
            group.ptyIds.map((ptyId) => (
              <NestedSessionRow
                key={ptyId}
                ptyId={ptyId}
                taskTitle={taskTitle}
                pad={sessionPad}
                failedMark={false}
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
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.ptyId, menu.x, menu.y)} onClose={closeMenu} />}
      {tagging && (
        <TagPrompt {...tagging} ptyIds={menu?.ptyId ? [menu.ptyId] : group.ptyIds} onClose={() => setTagging(null)} />
      )}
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

/** The row a task's several sessions hang from. */
function TaskHead({
  wanting,
  selected,
  ...rest
}: Omit<RowProps, 'bright' | 'unread' | 'spoken'> & { wanting: 'waiting' | 'unread' | null; selected: boolean }) {
  return (
    <SidebarRow
      {...rest}
      bright={!!wanting || selected}
      unread={!!wanting}
      spoken={spokenFor(false, wanting)}
      selected={selected}
    />
  );
}

/**
 * The one row standing for a task or chat and its sessions: faint with none
 * open, the session itself with one, and with several a head marked by
 * whichever is thinking. Wherever such an item is listed, so the rules stay one.
 */
export function ItemRow({
  projectPath,
  ptyIds,
  title,
  chat = false,
  lead,
  pad,
  failedMark = false,
  onScreen,
  now,
  onClick,
  onContextMenu,
  rename,
}: {
  projectPath: string;
  ptyIds: string[];
  title: string;
  chat?: boolean;
  lead?: ReactNode;
  pad?: string;
  failedMark?: boolean;
  onScreen: string[];
  now: number;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  rename?: Rename;
}) {
  const projectName = useProjectName(projectPath);
  const away = useUnavailable(projectPath);
  const fields = useDisplayFields(ptyIds, TASK_ROW_FIELDS);
  const wanting = useWanting(ptyIds);
  const displays = ptyIds.map((id) => fields[id]);
  const front = displays[0];
  const where = whereFrom(projectName, projectPath);
  if (!front) {
    return (
      <SidebarRow
        lead={lead}
        pad={pad}
        title={title}
        tooltip={rowTooltip(title, where, 'No terminal open')}
        bright={false}
        faint
        selected={false}
        offline={away}
        onClick={onClick}
        onContextMenu={onContextMenu}
        rename={rename}
      />
    );
  }
  if (ptyIds.length === 1) {
    return (
      <TerminalRow
        ptyId={ptyIds[0]}
        title={() => title}
        lead={lead}
        pad={pad}
        chat={chat}
        failedMark={failedMark}
        selected={onScreen.includes(ptyIds[0])}
        now={now}
        onClick={onClick}
        onContextMenu={onContextMenu}
        rename={rename}
      />
    );
  }
  const thinking = displays.find((display) => display?.status === 'thinking');
  const failed = failedMark && displays.some((display) => display?.status === 'error');
  return (
    <TaskHead
      lead={lead}
      pad={pad}
      title={title}
      tooltip={rowTooltip(title, where, statusPhrase(thinking ?? front, now))}
      wanting={wanting}
      selected={ptyIds.every((id) => onScreen.includes(id))}
      offline={away}
      trailing={failed ? <FailedMark /> : thinking && <ThinkingMark sandboxProvider={thinking.sandboxProvider} />}
      onClick={onClick}
      onContextMenu={onContextMenu}
      rename={rename}
    />
  );
}

/** A project's to-dos with no terminal open, in board order; one that has a terminal is listed as a task. */
export function waitingTodos(projectTasks: TaskWithWorkspace[], listed: TaskGroup[]): TaskWithWorkspace[] {
  const open = new Set(listed.map((group) => group.taskId));
  return projectTasks
    .filter((task) => task.status === 'todo' && !open.has(task.taskNumber))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/** Past this many to-dos the menu gains a field to filter them. */
const FILTER_FROM = 8;

/** One row for a project's waiting to-dos, opening a menu that starts the one picked. */
export function TodoMenuRow({ projectPath, todos }: { projectPath: string; todos: TaskWithWorkspace[] }) {
  const faded = useUnavailable(projectPath);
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
          className={`relative ${ROW} ${UNDER_HEADER} ${open ? 'bg-ink/[0.06]' : ROW_IDLE} cursor-default select-none`}
          style={fadeStyle(faded)}
          onClick={() => (open ? close() : setOpen(true))}
          onKeyDown={(e) => open && walkRows(e)}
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
      onClick={onClick}
    >
      <span className="w-4 flex items-center justify-center shrink-0">
        <Icon name="plus" className="w-3.5 h-3.5" />
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

const ShellRow = memo(function ShellRow({
  ptyId,
  tiled,
  failedMark,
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
  const projectPath = useTerminalStore((s) => s.displayStates[ptyId]?.projectPath ?? '');
  const lead = tiled ? <Tile projectPath={projectPath} chat={chat} /> : chat ? <LoneBubble /> : undefined;
  const pinnable = usePinnable(ptyId);
  return (
    <>
      <TerminalRow
        ptyId={ptyId}
        title={(d) => d.label || (chat ? UNTITLED_CHAT : 'Shell')}
        lead={lead}
        pad={lead ? undefined : UNDER_HEADER}
        chat={chat}
        failedMark={failedMark}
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
            ...(pinnable ? pinEntries(ptyId, false) : []),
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

function pinEntries(id: string, pinned: boolean): ContextMenuEntry[] {
  return [
    pinned
      ? { label: 'Unpin', icon: 'x', onClick: () => void window.api.homeChat.unpin(id) }
      : { label: 'Pin to top', icon: 'arrow-up', onClick: () => void window.api.homeChat.pin(id) },
    { separator: true },
  ];
}

/** Pins are kept by this computer's server, so a project chat on another machine has none. */
function usePinnable(ptyId: string): boolean {
  const enabled = useHomeChatStore((s) => s.enabled);
  return useTerminalStore((s) => {
    const display = s.displayStates[ptyId];
    return enabled && display?.surface === 'chat' && display.taskId == null && !machineHostOf(display.projectPath);
  });
}

/** A project chat pinned to the band: led by its project's avatar under the bubble, as in the icon-led views. */
export function PinnedProjectChatRow({
  ptyId,
  rowProps,
  style,
}: {
  ptyId: string;
  rowProps?: Record<string, unknown>;
  style?: CSSProperties;
}) {
  const projectPath = useTerminalStore((s) => s.displayStates[ptyId]?.projectPath ?? '');
  const selected = useOnScreen().includes(ptyId);
  const now = useNow();
  const [menu, openMenu, closeMenu] = useRowMenu();
  const [renaming, setRenaming] = useState(false);
  return (
    <div {...rowProps} style={style} data-chat={ptyId} data-pinned>
      <TerminalRow
        ptyId={ptyId}
        title={(d) => d.label || UNTITLED_CHAT}
        lead={<Tile projectPath={projectPath} chat />}
        chat
        failedMark={false}
        selected={selected}
        now={now}
        onClick={() => void focusTerminal(ptyId, { stack: stackOf({ ptyId, projectPath: '', taskId: null }) })}
        onContextMenu={openMenu(ptyId)}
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
            ...pinEntries(ptyId, true),
            { label: 'Rename', icon: 'pencil-simple', onClick: () => setRenaming(true) },
            { label: 'Delete', icon: 'trash', danger: true, onClick: () => void trashProjectChat(ptyId) },
          ]}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

/** One of a task's several sessions: a chat still named for its task goes by the first thing asked in it. */
function NestedSessionRow({ taskTitle, ...props }: Omit<TerminalRowProps, 'title'> & { taskTitle: string }) {
  const asked = useChatStore((s) => {
    const first = s.sessions[props.ptyId]?.nodes?.find((node) => node.kind === 'user_message' && !node.wake);
    return first?.kind === 'user_message' ? first.text : null;
  });
  return (
    <TerminalRow
      {...props}
      title={(d) =>
        d.surface === 'chat' && (!d.label || d.label === taskTitle)
          ? asked
            ? titleFromMessage(asked)
            : UNTITLED_CHAT
          : d.lastOscTitle || d.label
      }
    />
  );
}

/** One of Chat's conversations: the bubble, its title, and its own menu. */
export function HomeChatRow({
  id,
  pinned = false,
  rowProps,
  style,
}: {
  id: string;
  pinned?: boolean;
  rowProps?: Record<string, unknown>;
  style?: CSSProperties;
}) {
  const title = useHomeChatStore((s) => s.chats.find((chat) => chat.id === id)?.title) || UNTITLED_CHAT;
  const working = useHomeChatStore((s) => s.chats.find((chat) => chat.id === id)?.working ?? false);
  const unread = useHomeChatStore((s) => !!s.unread[id]);
  const waiting = useWaitingPlaces().includes(id);
  const selected = useAppStore((s) => s.selection.kind === 'chat') && useHomeChatStore.getState().currentId === id;
  const current = useHomeChatStore((s) => s.currentId === id);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const shown = selected && current;
  useEffect(() => {
    if (shown) useHomeChatStore.getState().markRead(id);
  }, [shown, unread, id]);
  const bold = unread || waiting;
  const items: ContextMenuEntry[] = [
    ...pinEntries(id, pinned),
    { label: 'Rename', icon: 'pencil-simple', onClick: () => setRenaming(true) },
    { label: 'Delete', icon: 'trash', danger: true, onClick: () => void deleteHomeChat(id) },
  ];
  const openMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  return (
    <>
      <SidebarRow
        lead={<LoneBubble />}
        title={title}
        tooltip={title}
        bright={bold || shown}
        unread={bold}
        spoken={waiting ? SPOKEN.waiting : unread ? SPOKEN.unread : undefined}
        selected={shown}
        trailing={working && <ThinkingMark />}
        rowProps={{ ...rowProps, 'data-chat': id, 'data-pinned': pinned || undefined }}
        style={style}
        onClick={() => void openHomeChat(id)}
        onContextMenu={openMenu}
        rename={
          renaming
            ? {
                initial: title,
                onCommit: (value) => {
                  void window.api.homeChat.rename(id, value);
                  setRenaming(false);
                },
                onCancel: () => setRenaming(false),
              }
            : undefined
        }
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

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

const TASK_ROW_FIELDS = ['label', 'status', 'statusSince', 'sandboxProvider'] as const;

/**
 * A group's rows, in the order given. Clicking one shows it; ⌘-click and
 * Shift-click gather several of the group's rows into one stack.
 */
export function GroupRows({
  entries,
  tiled,
  byTerminal = false,
  sessions = true,
  failedMarks = false,
  todoRow,
  projectOrder,
  idleIn,
}: {
  entries: RowEntry[];
  tiled: boolean;
  /** A task's terminals are named one by one, as under a tag, where its others are elsewhere. */
  byTerminal?: boolean;
  /** Whether a task's several sessions are listed under it. */
  sessions?: boolean;
  failedMarks?: boolean;
  /** Placed after the project's chats. */
  todoRow?: ReactNode;
  projectOrder?: string[];
  /** The projects whose idle tasks are listed, so a stack gathered here lines up with them. */
  idleIn?: string | string[];
}) {
  const onScreen = useOnScreen();
  const now = useNow();
  const anchor = useRef<string | null>(null);
  const [selectionMenu, setSelectionMenu] = useState<{ x: number; y: number; ptyIds: string[] } | null>(null);
  const [tagging, setTagging] = useState<{ x: number; y: number; ptyIds: string[] } | null>(null);
  const grouped = useMemo(() => groupedOf(entries), [entries]);
  const ids = useStableIds(useMemo(() => [...grouped.tasks.flatMap((g) => g.ptyIds), ...grouped.shells], [grouped]));

  // Every row in the order drawn, each with the terminals clicking it picks.
  const rows = useMemo(() => {
    const out: { key: string; ptyIds: string[]; idle?: TaskGroup }[] = [];
    for (const entry of entries) {
      if (entry.kind === 'home') continue;
      if (entry.kind === 'shell') {
        out.push({ key: terminalUnit(entry.ptyId), ptyIds: [entry.ptyId] });
        continue;
      }
      const group = entry.group;
      if (group.ptyIds.length === 0) out.push({ key: group.key, ptyIds: [], idle: group });
      else out.push({ key: group.key, ptyIds: group.ptyIds });
      if (sessions && group.ptyIds.length > 1)
        out.push(...group.ptyIds.map((id) => ({ key: terminalUnit(id), ptyIds: [id] })));
    }
    return out;
  }, [entries, sessions]);

  // Rows are memoized, so these stay the same functions and read the group as it is at the click.
  const latest = useRef({ ids, rows, grouped, byTerminal, projectOrder, idleIn });
  latest.current = { ids, rows, grouped, byTerminal, projectOrder, idleIn };

  const pick: PickRow = useCallback(
    (key, alone) => (e) => {
      const { ids, rows, grouped, byTerminal, projectOrder, idleIn } = latest.current;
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
      const units = unitsFor(next, grouped, !byTerminal);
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

  const placed = { tiled, now, pick, rowMenu, failedMark: failedMarks };
  const visible = (members: string[]) => onScreen.filter((id) => members.includes(id));
  const todoAt = todoRow ? entries.findIndex((entry) => !isChatShell(entry)) : -1;
  const drawn = entries.map((entry) => {
    if (entry.kind === 'home') return <HomeChatRow key={`home:${entry.id}`} id={entry.id} />;
    if (entry.kind === 'shell')
      return <ShellRow key={entry.ptyId} ptyId={entry.ptyId} onScreen={visible([entry.ptyId])} {...placed} />;
    return (
      <TaskRows
        key={entry.group.key}
        group={entry.group}
        sessions={sessions}
        onScreen={visible(entry.group.ptyIds)}
        {...placed}
      />
    );
  });
  if (todoRow) drawn.splice(todoAt < 0 ? drawn.length : todoAt, 0, <Fragment key="todo">{todoRow}</Fragment>);
  return (
    <>
      {drawn}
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

function isChatShell(entry: RowEntry): boolean {
  return entry.kind === 'shell' && useTerminalStore.getState().displayStates[entry.ptyId]?.surface === 'chat';
}

/**
 * Shows `stack` with its cards in the order the sidebar lists them. The front
 * card sits lowest, so it is the last one listed and the rest peek out above it
 * the way the list runs; ⌘W then walks up the list.
 */
export function showInListOrder(stack: string, projectOrder?: string[], idleIn?: string | string[]): void {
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

/** The part of the stack on screen that is in this group. */
function onScreenHere(ptyIds: string[]): string[] {
  const { selection } = useAppStore.getState();
  if (selection.kind !== 'terminal') return [];
  return stackMembers(useTerminalStore.getState(), selection.stack).filter((id) => ptyIds.includes(id));
}

/** A failed session the user has not looked at since. */
export function failedUnseen(display: TerminalDisplayState, viewed: string | undefined): boolean {
  return display.status === 'error' && display.statusSince > display.lastViewedAt && display.ptyId !== viewed;
}

/** For a group folded away: the thinking glyph while anything in it is working. */
export function GroupThinking({ ptyIds }: { ptyIds: string[] }) {
  const thinking = useTerminalStore((s) => ptyIds.some((id) => s.displayStates[id]?.status === 'thinking'));
  return thinking ? <ThinkingMark /> : null;
}

export function useGroupCollapsed(key: string): [boolean, () => void] {
  const collapsed = useUIStore((s) => !!s.collapsedGroups[key]);
  return [collapsed, () => useUIStore.getState().toggleGroupCollapsed(key)];
}
