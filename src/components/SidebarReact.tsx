import { useDisplayFields } from '../stores/terminalSelectors';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useShallow } from 'zustand/react/shallow';
import { ProjectTile } from './ProjectTile';
import type { CloneJob, Project } from '../types';
import { SANDBOX_LABELS } from '../types';
import { loadProjectConfig, useProjectDataStore } from '../stores/projectDataStore';
import { useAppStore, isSettings, selectCloneJob, type ProjectPage } from '../stores/appStore';
import { useExperimentalStore, useProjectFlags } from '../stores/experimentalStore';
import {
  projectUnit,
  stackFrom,
  tagUnit,
  terminalUnit,
  useTerminalStore,
  type TerminalDisplayState,
} from '../stores/terminalStore';
import {
  useUIStore,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  type SidebarGroupMode,
} from '../stores/uiStore';
import { ResizeHandle } from './common/ResizeHandle';
import { Icon } from './terminal/Icon';
import { StatusGlyph } from './terminal/StatusDot';
import { Tooltip } from './ui/Tooltip';
import { HistoryArrows } from './HistoryArrows';
import { FadeLine } from './ui/FadeLine';
import {
  openProject,
  openProjectChat,
  openProjectPage,
  openShell,
  openTaskTerminal,
  reopenProjectChat,
} from './navigation';
import { closedChats, earlierChatsEntry } from './kanban/taskMenu';
import { loadCardChats, useChatStore } from '../stores/chatStore';
import { isModKey } from '../utils/modKey';
import { openTaskSheet } from '../utils/openTaskComposer';
import { ContextMenu, type ContextMenuEntry, type ContextMenuItem } from './ui/ContextMenu';
import { PAGE_TITLES } from './TitleBarReact';
import { LIST_TITLES, usePanelStore, type PanelList } from '../stores/panelStore';
import { groupByTag, groupByTask } from './sidebar/sidebarTree';
import { sidebarShownNow, useSidebarShown } from './sidebar/sidebarShown';
import { useHomeChatStore } from '../stores/homeChatStore';
import { machineHostOf, useMachineStore } from '../stores/machineStore';
import { openAddProject } from './projectSources';
import { MachineHeader, useMachineCollapsed } from './sidebar/MachineHeader';
import { openAppSettings } from './settings/SettingsView';
import { machineNameOf, otherMachines, useUnavailable } from './machines/machineState';
import { deleteHomeChat, newHomeChat, openHomeChat } from './chat/homeChatActions';
import { useWaitingCount } from './waiting/WaitingArea';
import {
  FadedRows,
  GroupDots,
  AddRow,
  GroupRows,
  ROW_IDLE,
  ROW_SELECTED,
  SidebarRow,
  fadeStyle,
  rowSelected,
  type Rename,
  homeRelative,
  useGroupCollapsed,
  showInListOrder,
  useShownPtyId,
} from './sidebar/SidebarRows';

// Off a Mac the window keeps its own title bar, so nothing here makes room for traffic lights.
const isMac = navigator.platform.toLowerCase().includes('mac');

function groupKeysOf(display: TerminalDisplayState): string[] {
  const tags = display.tags.length > 0 ? display.tags.map((tag) => `tag:${tag.toLowerCase()}`) : ['tag:'];
  return [display.projectPath, ...tags];
}

function useRevealShown(): void {
  const shown = useShownPtyId();
  useEffect(() => {
    const display = shown ? useTerminalStore.getState().displayStates[shown] : undefined;
    if (display) useUIStore.getState().expandGroups(groupKeysOf(display));
  }, [shown]);
}

interface SidebarProps {
  onAddProject: () => void;
  onCloneSelect: (projectPath: string) => void;
}

export function Sidebar({ onAddProject, onCloneSelect }: SidebarProps) {
  const shown = useSidebarShown();
  const revealed = useUIStore((s) => s.sidebarRevealed);
  const width = useUIStore((s) => s.sidebarWidth);
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const settingsOpen = useAppStore((s) => isSettings(s.selection));
  const open = (shown || revealed) && !settingsOpen;
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useRevealShown();

  useEffect(() => {
    document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
  }, [width]);

  useEffect(() => {
    document.documentElement.style.setProperty('--sidebar-offset', open ? 'var(--sidebar-width)' : '0px');
  }, [open]);

  // Everything that follows the sidebar's edge eases after it; while dragged it should track the pointer.
  const resizing = (on: boolean) => document.documentElement.classList.toggle('sidebar-resizing', on);

  const clearTimers = () => {
    if (showTimer.current) clearTimeout(showTimer.current);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    showTimer.current = null;
    hideTimer.current = null;
  };
  useEffect(() => clearTimers, []);

  const hideRevealed = () => {
    if (sidebarShownNow()) return;
    hideTimer.current = setTimeout(() => useUIStore.getState().setSidebarRevealed(false), 300);
  };

  return (
    // Hidden rather than gone, so what it had open and where it was scrolled are there when settings close.
    <div className="contents" hidden={settingsOpen}>
      {!open && (
        <div
          className="fixed top-0 bottom-0 left-0 z-[10000]"
          style={{ width: 24 }}
          onMouseEnter={(e) => {
            if (e.buttons !== 0) return;
            showTimer.current = setTimeout(() => useUIStore.getState().setSidebarRevealed(true), 120);
          }}
          onMouseLeave={clearTimers}
        />
      )}

      <aside
        aria-label="Sidebar"
        className="fixed top-0 bottom-0 left-0 z-[10001] overflow-hidden"
        style={
          {
            '--sidebar-bg': 'color-mix(in srgb, var(--color-surface) 22%, var(--color-background))',
            width: open ? 'var(--sidebar-width)' : 0,
            transition: 'width 200ms ease-out',
            background: 'var(--sidebar-bg)',
          } as React.CSSProperties
        }
        onMouseEnter={clearTimers}
        onMouseLeave={hideRevealed}
      >
        <div className="h-full flex flex-col" style={{ width: 'var(--sidebar-width)' }}>
          {/* Electron sizes drag regions by layout, not by what is clipped, so a
              collapsed sidebar would still claim this strip over the title bar. */}
          <div
            className={`${isMac ? 'h-[72px]' : 'h-[52px]'} shrink-0 flex items-center justify-end gap-0.5 px-2.5 ${open ? '[-webkit-app-region:drag]' : ''}`}
          >
            <HistoryArrows />
            <SearchButton />
            <Tooltip text={shown ? 'Hide sidebar' : 'Keep sidebar open'} placement="bottom-end">
              <button
                type="button"
                aria-label={shown ? 'Hide sidebar' : 'Keep sidebar open'}
                className="w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [-webkit-app-region:no-drag] [&>svg]:w-5 [&>svg]:h-5"
                onClick={() => useUIStore.getState().setSidebarShown(!shown)}
              >
                <Icon name="sidebar-simple" />
              </button>
            </Tooltip>
          </div>

          <div
            data-sidebar-scroller
            className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 pt-1 pb-4 flex flex-col [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {chatEnabled && <ChatGroup />}
            <TreeSection onCloneSelect={onCloneSelect} />
          </div>

          <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top">
            <FooterButton icon="plus" label="Add project" onClick={onAddProject} />
            <FooterButton
              icon="hard-drives"
              label="Add machine…"
              onClick={() => {
                openAppSettings('Machines');
                useMachineStore.getState().requestAdd();
              }}
            />
            <FooterButton
              icon="gear"
              label="Settings"
              onClick={() => useAppStore.getState().select({ kind: 'app-settings' })}
            />
          </div>
        </div>
      </aside>

      {open && (
        <div
          className="fixed top-0 bottom-0 z-[10002] flex"
          style={{ left: 'calc(var(--sidebar-width) - 1px)' }}
          onMouseEnter={clearTimers}
          onMouseLeave={hideRevealed}
        >
          <ResizeHandle
            width={width}
            onWidth={useUIStore.getState().setSidebarWidth}
            min={SIDEBAR_MIN_WIDTH}
            max={SIDEBAR_MAX_WIDTH}
            defaultWidth={SIDEBAR_DEFAULT_WIDTH}
            label="Resize sidebar"
            onResizing={resizing}
          />
        </div>
      )}
    </div>
  );
}

function SearchButton() {
  const paletteOpen = useUIStore((s) => s.paletteOpen);
  return (
    <Tooltip text="Search" placement="bottom-end">
      <button
        type="button"
        aria-label="Toggle search"
        aria-expanded={paletteOpen}
        className={`w-9 h-9 flex items-center justify-center rounded-[10px] transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [-webkit-app-region:no-drag] [&>svg]:w-5 [&>svg]:h-5 ${
          paletteOpen ? 'bg-background-secondary text-text-primary' : 'text-text-secondary'
        }`}
        onClick={() => useUIStore.getState().togglePalette()}
      >
        <Icon name="magnifying-glass" />
      </button>
    </Tooltip>
  );
}

function FooterButton({
  icon,
  label,
  selected = false,
  onClick,
}: {
  icon: string;
  label: string;
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`w-full h-7 flex items-center gap-2.5 pl-1.5 rounded-[7px] text-[13px] text-text-secondary hover:text-text-primary ${selected ? ROW_SELECTED : ROW_IDLE}`}
      aria-current={selected ? 'page' : undefined}
      onClick={onClick}
    >
      <Icon name={icon} className="w-3.5 h-3.5" />
      <span>{label}</span>
    </button>
  );
}

const CHAT_ROWS_SHOWN = 6;
const EDGE_FADE = 28;

/**
 * Which ends of a scrolled list have more past them, faded so a list left
 * scrolled down still shows there are newer rows above.
 */
function useScrollEdges(deps: unknown): {
  ref: (node: HTMLDivElement | null) => void;
  onScroll: () => void;
  style: React.CSSProperties | undefined;
} {
  const node = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ above: false, below: false });
  const measure = useCallback(() => {
    const el = node.current;
    if (!el) return;
    const above = el.scrollTop > 0;
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdges((was) => (was.above === above && was.below === below ? was : { above, below }));
  }, []);
  useEffect(measure, [measure, deps]);
  const ref = useCallback(
    (el: HTMLDivElement | null) => {
      node.current = el;
      measure();
    },
    [measure],
  );
  if (!edges.above && !edges.below) return { ref, onScroll: measure, style: undefined };
  const top = edges.above ? EDGE_FADE : 0;
  const bottom = edges.below ? EDGE_FADE : 0;
  const mask = `linear-gradient(to bottom, transparent, black ${top}px, black calc(100% - ${bottom}px), transparent)`;
  return { ref, onScroll: measure, style: { maskImage: mask, WebkitMaskImage: mask } };
}

/** Chat's conversations, above the projects they work across, newest started first. */
function ChatGroup() {
  const [collapsed, toggle] = useGroupCollapsed('home-chat');
  const currentId = useHomeChatStore((s) => s.currentId);
  const chats = useHomeChatStore((s) => s.chats);
  const inChat = useAppStore((s) => s.selection.kind === 'chat');
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const edges = useScrollEdges(chats.length);
  return (
    <div className="flex flex-col mb-2" data-group="home-chat">
      <div className={`group/header h-7 flex items-center gap-0.5 px-1 rounded-[7px] ${ROW_IDLE}`}>
        <button
          type="button"
          aria-label={collapsed ? 'Show chats' : 'Hide chats'}
          aria-expanded={!collapsed}
          className="w-5 h-5 flex items-center justify-center shrink-0 rounded-md text-text-secondary hover:text-text-primary hover:bg-ink/10"
          onClick={toggle}
        >
          <Icon
            name="caret-right"
            className="w-3 h-3 transition-transform duration-150 ease-out"
            style={{ transform: collapsed ? 'none' : 'rotate(90deg)' }}
          />
        </button>
        <button
          type="button"
          aria-label="Chat"
          className="flex-1 min-w-0 h-7 flex items-center pl-1 text-[13px] font-medium text-text-primary"
          onClick={() => void openHomeChat(currentId)}
        >
          Chats
        </button>
        <Tooltip text="New chat" placement="bottom">
          <button
            type="button"
            aria-label="New chat"
            className={`${ROW_BUTTON} ${rowButtonState(false)} opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100`}
            onClick={() => void newHomeChat()}
          >
            <Icon name="plus" className="w-3.5 h-3.5" />
          </button>
        </Tooltip>
      </div>
      {!collapsed && (
        <div className="relative">
          <div
            ref={edges.ref}
            onScroll={edges.onScroll}
            className="overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{ maxHeight: CHAT_ROWS_SHOWN * 28, ...edges.style }}
            data-chat-list
          >
            {chats.map((chat) => (
              <ChatRow
                key={chat.id}
                id={chat.id}
                title={chat.title}
                selected={inChat && chat.id === currentId}
                rename={
                  renaming === chat.id
                    ? {
                        initial: chat.title,
                        onCommit: (title) => {
                          void window.api.homeChat.rename(chat.id, title);
                          setRenaming(null);
                        },
                        onCancel: () => setRenaming(null),
                      }
                    : undefined
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, id: chat.id });
                }}
              />
            ))}
          </div>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            { label: 'Rename', icon: 'pencil-simple', onClick: () => setRenaming(menu.id) },
            { label: 'Delete', icon: 'trash', danger: true, onClick: () => void deleteHomeChat(menu.id) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function ChatRow({
  id,
  title,
  selected,
  rename,
  onContextMenu,
}: {
  id: string;
  title: string;
  selected: boolean;
  rename?: Rename;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const waiting = useWaitingCount(id);
  const working = useHomeChatStore((s) => s.chats.find((chat) => chat.id === id)?.working ?? false);
  const unread = useHomeChatStore((s) => !!s.unread[id]);
  useEffect(() => {
    if (selected) useHomeChatStore.getState().markRead(id);
  }, [selected, unread, id]);
  return (
    <SidebarRow
      icon={null}
      title={title}
      unread={unread}
      trailing={
        waiting > 0 ? (
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ background: 'var(--color-status-unread)' }}
            aria-label={`${waiting} waiting on you`}
          />
        ) : working ? (
          <span className="w-3.5 flex items-center justify-center shrink-0" aria-label="Working">
            <StatusGlyph status="thinking" />
          </span>
        ) : (
          unread && (
            <span className="w-3.5 flex items-center justify-center shrink-0" aria-label="Done, not yet read">
              <StatusGlyph status="ready" unread />
            </span>
          )
        )
      }
      tooltip={title}
      bright={selected}
      selected={selected}
      onClick={() => void openHomeChat(id)}
      onContextMenu={onContextMenu}
      rename={rename}
    />
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <div className="h-[26px] shrink-0 flex items-center pl-2.5 pr-0.5 text-[11.5px] font-semibold text-text-secondary">
      {children}
    </div>
  );
}

// ── Projects and tags ────────────────────────────────────────────────

function TreeSection({ onCloneSelect }: { onCloneSelect: (projectPath: string) => void }) {
  const mode = useUIStore((s) => s.sidebarGroupMode);
  const setMode = useUIStore((s) => s.setSidebarGroupMode);
  const tab = (value: SidebarGroupMode, label: string) => (
    <button
      type="button"
      role="tab"
      data-mode={value}
      aria-selected={mode === value}
      tabIndex={mode === value ? 0 : -1}
      className={`h-full transition-colors duration-100 ${
        mode === value ? 'text-text-secondary' : 'text-text-tertiary hover:text-text-secondary'
      }`}
      onClick={() => setMode(value)}
    >
      {label}
    </button>
  );

  return (
    <section aria-label={mode === 'project' ? 'Projects' : 'Tags'} className="flex flex-col">
      <SectionHeading>
        <div
          role="tablist"
          aria-label="Group by"
          className="h-full flex gap-3"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            const next = mode === 'project' ? 'tag' : 'project';
            setMode(next);
            e.currentTarget.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
          }}
        >
          {tab('project', 'Projects')}
          {tab('tag', 'Tags')}
        </div>
      </SectionHeading>
      {mode === 'project' ? <ProjectsTree onCloneSelect={onCloneSelect} /> : <TagsTree />}
    </section>
  );
}

function ProjectsTree({ onCloneSelect }: { onCloneSelect: (projectPath: string) => void }) {
  const projects = useAppStore((s) => s.projects);
  const cloningPaths = useAppStore(useShallow((s) => s.cloneJobs.map((job) => job.projectPath)));
  const unregistered = useTerminalStore(
    useShallow((s) => {
      const known = new Set([...projects.map((p) => p.path), ...cloningPaths]);
      const paths = new Set<string>();
      for (const id of s.order) {
        const path = s.displayStates[id]?.projectPath;
        if (path && !known.has(path)) paths.add(path);
      }
      return [...paths].sort();
    }),
  );

  const [orderedPaths, setOrderedPaths] = useState<string[]>([]);
  useEffect(() => setOrderedPaths(projects.map((p) => p.path)), [projects]);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.path, p])), [projects]);

  const loadedFlags = useExperimentalStore((s) => s.flagsByProject);
  useEffect(() => {
    for (const project of projects) {
      if (!loadedFlags[project.path]) void useExperimentalStore.getState().loadFor(project.path);
    }
  }, [projects, loadedFlags]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;
      // Each machine keeps the order of its own projects only.
      if (machineHostOf(active.id as string) !== machineHostOf(over.id as string)) return;
      const next = arrayMove(
        orderedPaths,
        orderedPaths.indexOf(active.id as string),
        orderedPaths.indexOf(over.id as string),
      );
      setOrderedPaths(next);
      void window.api.reorderProjects(next);
    },
    [orderedPaths],
  );

  const machines = useMachineStore((s) => s.machines);
  const others = useMemo(
    () => otherMachines([...orderedPaths, ...cloningPaths, ...unregistered], machines),
    [machines, orderedPaths, cloningPaths, unregistered],
  );
  const withHeaders = others.length > 1;
  const sections = useMemo(() => {
    const hosts: (string | null)[] = withHeaders ? [null, ...others] : [null];
    const byHost = new Map(
      hosts.map((host) => [host, { paths: [] as string[], cloning: [] as string[], unregistered: [] as string[] }]),
    );
    const section = (path: string) => byHost.get(withHeaders ? machineHostOf(path) : null)!;
    for (const path of orderedPaths) section(path).paths.push(path);
    for (const path of cloningPaths) section(path).cloning.push(path);
    for (const path of unregistered) section(path).unregistered.push(path);
    return hosts.map((host) => ({ host, ...byHost.get(host)! }));
  }, [others, withHeaders, orderedPaths, cloningPaths, unregistered]);

  return (
    <div className="flex flex-col gap-1.5">
      {orderedPaths.length === 0 && cloningPaths.length === 0 && unregistered.length === 0 && !withHeaders && (
        <p className="px-2.5 py-1 text-[12.5px] leading-snug text-text-tertiary">
          No projects yet. Add one to list its tasks and terminals here.
        </p>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        {sections.map(({ host, paths, cloning, unregistered: loose }) => (
          <MachineSection
            key={host ?? ''}
            host={host}
            headed={withHeaders}
            empty={paths.length + cloning.length + loose.length === 0}
          >
            <SortableContext items={paths} strategy={verticalListSortingStrategy}>
              {paths.map((path) => {
                const project = projectMap.get(path);
                const label = !withHeaders && machineHostOf(path) ? machineNameOf(path, machines) : undefined;
                return project ? <ProjectGroup key={path} project={project} machineLabel={label} /> : null;
              })}
            </SortableContext>
            {cloning.map((path) => (
              <CloneRow key={path} projectPath={path} onSelect={() => onCloneSelect(path)} />
            ))}
            {loose.map((path) => (
              <PathGroup key={path} path={path} />
            ))}
          </MachineSection>
        ))}
      </DndContext>
    </div>
  );
}

function MachineSection({
  host,
  headed,
  empty,
  children,
}: {
  host: string | null;
  headed: boolean;
  empty: boolean;
  children: ReactNode;
}) {
  const machine = useMachineStore((s) => (host ? s.machines.find((m) => m.host === host) : undefined));
  const [collapsed] = useMachineCollapsed(host);
  const offerNew = headed && !collapsed && empty && host && machine?.status === 'connected';
  return (
    <div
      className={`flex flex-col gap-1.5 ${headed ? 'mt-2.5 first:mt-0' : ''}`}
      data-machine-section={host ?? 'local'}
    >
      {headed && <MachineHeader host={host} machine={machine} />}
      {!(headed && collapsed) && children}
      {offerNew && <AddRow label="New project" onClick={() => openAddProject('create', host)} />}
    </div>
  );
}

/** In the order they were opened: the sidebar holds still while you move between terminals. */
function useTerminalsAt(projectPath: string): string[] {
  return useTerminalStore(useShallow((s) => s.terminalsByProject[projectPath] ?? []));
}

interface GroupHeaderProps {
  groupKey: string;
  name: string;
  ptyIds: string[];
  icon?: ReactNode;
  selected?: boolean;
  actions?: ReactNode;
  rowProps?: Record<string, unknown>;
  onContextMenu?: (e: React.MouseEvent) => void;
  projectPath?: string;
  /** What clicking the name does. Without it the name folds the group too. */
  onOpen?: () => void;
  /** Stacks every terminal in the group, on ⌘-clicking the name. */
  onOpenAll?: () => void;
  /** Dim text at the row's end, such as the machine a project is on, giving way to the actions under the pointer. */
  detail?: ReactNode;
  /** On a machine out of reach. */
  faded?: boolean;
}

function GroupHeader({
  groupKey,
  name,
  ptyIds,
  icon,
  selected,
  actions,
  rowProps,
  onContextMenu,
  projectPath,
  onOpen,
  onOpenAll,
  detail,
  faded = false,
}: GroupHeaderProps) {
  const [collapsed, toggle] = useGroupCollapsed(groupKey);
  return (
    <div
      {...rowProps}
      className={`group/header h-7 flex items-center gap-0.5 px-1 rounded-[7px] ${rowSelected(!!selected, faded)}`}
      style={fadeStyle(faded, selected)}
      data-selected={selected || undefined}
      data-project-path={projectPath}
      data-group={groupKey}
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        aria-label={collapsed ? `Show ${name}` : `Hide ${name}`}
        aria-expanded={!collapsed}
        className="w-5 h-5 flex items-center justify-center shrink-0 rounded-md text-text-secondary hover:text-text-primary hover:bg-ink/10"
        onClick={toggle}
      >
        <Icon
          name="caret-right"
          className="w-3 h-3 transition-transform duration-150 ease-out"
          style={{ transform: collapsed ? 'none' : 'rotate(90deg)' }}
        />
      </button>
      <button
        type="button"
        className="flex-1 min-w-0 h-7 flex items-center gap-2 pl-0.5 pr-1 text-left text-[13px] font-medium text-text-primary"
        onClick={(e) => {
          if (onOpenAll && isModKey(e)) onOpenAll();
          else (onOpen ?? toggle)();
        }}
      >
        {icon}
        <FadeLine className="flex-1">{name}</FadeLine>
        {detail && (
          <span className="shrink-0 flex items-center gap-1 text-[12px] font-normal text-text-tertiary group-hover/header:hidden group-focus-within/header:hidden">
            {detail}
          </span>
        )}
        {collapsed && (
          <span className="flex group-hover/header:hidden group-focus-within/header:hidden">
            <GroupDots ptyIds={ptyIds} />
          </span>
        )}
      </button>
      {actions}
    </div>
  );
}

const PAGE_ICONS: Record<ProjectPage, string> = {
  board: 'kanban',
  settings: 'gear',
  'pull-requests': 'git-pull-request',
  analysis: 'binoculars',
};

const LIST_ICONS: Record<PanelList, string> = {
  pulls: 'git-pull-request',
  issues: 'circle-dashed',
};

const ROW_BUTTON = 'w-6 h-6 flex items-center justify-center rounded-md transition-colors duration-100';
const rowButtonState = (active: boolean) =>
  active ? 'bg-ink/10 text-text-primary' : 'text-text-secondary hover:text-text-primary hover:bg-ink/10';

function ProjectGroup({ project, machineLabel }: { project: Project; machineLabel?: string }) {
  const ptyIds = useTerminalsAt(project.path);
  const [collapsed] = useGroupCollapsed(project.path);
  const openPage = useAppStore((s) =>
    s.selection.kind === 'page' && s.selection.projectPath === project.path ? s.selection.page : null,
  );
  const flags = useProjectFlags(project.path);
  const config = useProjectDataStore((s) => s.configByProject[project.path]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const earlierChats = useChatStore((s) => s.cardChats[project.path]);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: project.path });
  const away = useUnavailable(project.path);

  // Everything the row's own buttons do not: the other pages, a shell, and removal.
  const overflowPages: ProjectPage[] = [...(flags.analysis ? (['analysis'] as const) : []), 'settings'];
  const lists: PanelList[] = [
    ...(flags.github ? (['pulls'] as const) : []),
    ...(flags.tracker ? (['issues'] as const) : []),
  ];
  const trackerLists: ContextMenuItem[] = lists.map((list) => ({
    label: LIST_TITLES[list],
    icon: LIST_ICONS[list],
    onClick: () => {
      usePanelStore.getState().setListView(list);
      void openProjectPage(project.path, 'pull-requests');
    },
  }));
  const overflow: ContextMenuEntry[] = [
    { label: 'New terminal', icon: 'terminal', onClick: () => void openShell(project.path) },
    ...(config?.availableSandboxProviders ?? []).map((backend): ContextMenuItem => ({
      label: `New ${SANDBOX_LABELS[backend].toLowerCase()} terminal`,
      icon: 'terminal',
      onClick: () => void openShell(project.path, backend),
    })),
    ...(chatEnabled
      ? [
          { label: 'New chat', icon: 'chat-circle', onClick: () => void openProjectChat(project.path) },
          ...(config?.availableSandboxProviders ?? []).map((backend): ContextMenuItem => ({
            label: `New ${SANDBOX_LABELS[backend].toLowerCase()} chat`,
            icon: 'chat-circle',
            onClick: () => void openProjectChat(project.path, backend),
          })),
          ...earlierChatsEntry(closedChats(earlierChats, null), (chat) => void reopenProjectChat(project.path, chat)),
        ]
      : []),
    ...(ptyIds.length > 0
      ? [{ label: 'All terminals', icon: 'cards-three', onClick: () => showProject(project.path, ptyIds) }]
      : []),
    { separator: true },
    ...trackerLists,
    ...overflowPages.map((page): ContextMenuItem => ({
      label: PAGE_TITLES[page],
      icon: PAGE_ICONS[page],
      onClick: () => void openProjectPage(project.path, page),
    })),
  ];
  const openMenuAt = (x: number, y: number) => {
    if (!config) void loadProjectConfig(project.path);
    void loadCardChats(project.path);
    setMenu({ x, y });
  };

  return (
    <div
      ref={setNodeRef}
      className="flex flex-col"
      data-offline={away || undefined}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
    >
      <GroupHeader
        groupKey={project.path}
        name={project.name}
        ptyIds={ptyIds}
        projectPath={project.path}
        onOpen={() => void openProject(project.path)}
        onOpenAll={() => showProject(project.path, ptyIds)}
        icon={<ProjectTile project={project} />}
        selected={openPage !== null}
        detail={
          machineLabel && (
            <>
              {away && (
                <span role="img" aria-label="Out of reach" className="flex">
                  <Icon name="cloud-slash" className="w-3 h-3" />
                </span>
              )}
              {machineLabel}
            </>
          )
        }
        faded={away}
        rowProps={listeners}
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt(e.clientX, e.clientY);
        }}
        actions={
          <div
            // Hidden, they take no width either: the name has the whole row until they show.
            className={`flex gap-px shrink-0 overflow-hidden ${
              menu
                ? ''
                : 'max-w-0 group-hover/header:max-w-none focus-within:max-w-none opacity-0 group-hover/header:opacity-100 focus-within:opacity-100'
            }`}
          >
            <Tooltip text={PAGE_TITLES.board} placement="bottom">
              <button
                type="button"
                aria-label={PAGE_TITLES.board}
                aria-current={openPage === 'board' ? 'page' : undefined}
                className={`${ROW_BUTTON} ${rowButtonState(openPage === 'board')}`}
                onClick={() => void openProjectPage(project.path, 'board')}
              >
                <Icon name={PAGE_ICONS.board} className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
            <Tooltip text="New task" placement="bottom">
              <button
                type="button"
                aria-label={`New task in ${project.name}`}
                disabled={away}
                className={`${ROW_BUTTON} ${rowButtonState(false)} disabled:opacity-35 disabled:pointer-events-none`}
                onClick={() => openTaskSheet(project.path)}
              >
                <Icon name="plus" className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
            <Tooltip text="More" placement="bottom">
              <button
                type="button"
                aria-label={`More for ${project.name}`}
                aria-haspopup="menu"
                aria-expanded={menu !== null}
                className={`${ROW_BUTTON} ${rowButtonState(menu !== null || (openPage !== null && openPage !== 'board'))}`}
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  openMenuAt(box.left, box.bottom + 4);
                }}
              >
                <Icon name="dots-three" className="w-3.5 h-3.5" />
              </button>
            </Tooltip>
          </div>
        }
      />
      {!collapsed && (
        <FadedRows.Provider value={away}>
          <GroupRows ptyIds={ptyIds} idleIn={project.path} />
        </FadedRows.Provider>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={overflow} onClose={() => setMenu(null)} />}
    </div>
  );
}

/**
 * Stacks everything in a project, resuming its in-progress and in-review tasks
 * that have nothing open, as picking them in the tree does. With nothing to
 * stack, its board.
 */
function showProject(projectPath: string, ptyIds: string[]): void {
  const stack = stackFrom([projectUnit(projectPath)]);
  const { displayStates } = useTerminalStore.getState();
  const { taskCacheByProject } = useAppStore.getState();
  const sleeping = groupByTask(ptyIds, displayStates, taskCacheByProject, [], projectPath).tasks.flatMap((group) =>
    group.ptyIds.length === 0 && group.task ? [group.task] : [],
  );
  if (ptyIds.length === 0 && sleeping.length === 0) return void openProjectPage(projectPath, 'board');
  void Promise.all(sleeping.map((task) => openTaskTerminal(projectPath, task, undefined, { stack }))).then(() =>
    showInListOrder(stack, [], projectPath),
  );
}

function cloneSummary(job: CloneJob): string {
  if (job.status === 'failed') return 'Failed';
  return job.percent === null ? `${job.phase}…` : `${job.percent}%`;
}

/** A project that is still arriving: no drag, no context menu and nothing under it. */
function CloneRow({ projectPath, onSelect }: { projectPath: string; onSelect: () => void }) {
  const job = useAppStore(useMemo(() => selectCloneJob(projectPath), [projectPath]));
  const selected = useAppStore((s) => s.activeProjectPath === projectPath);
  if (!job) return null;
  return (
    <button
      type="button"
      className={`h-7 flex items-center gap-2 pl-[26px] pr-2.5 rounded-[7px] text-[13px] text-left ${selected ? ROW_SELECTED : ROW_IDLE}`}
      onClick={onSelect}
    >
      <span className="opacity-50">
        <ProjectTile project={{ name: job.name }} />
      </span>
      <FadeLine className="flex-1 font-medium text-text-secondary">{job.name}</FadeLine>
      <span
        className={`shrink-0 font-mono text-[10.5px] ${job.status === 'failed' ? 'text-error' : 'text-text-tertiary'}`}
      >
        {cloneSummary(job)}
      </span>
    </button>
  );
}

/** Terminals opened somewhere no project is registered, such as a shell in the home directory. */
function PathGroup({ path }: { path: string }) {
  const ptyIds = useTerminalsAt(path);
  const [collapsed] = useGroupCollapsed(path);
  const away = useUnavailable(path);
  return (
    <div className="flex flex-col" data-offline={away || undefined}>
      <GroupHeader
        groupKey={path}
        name={homeRelative(path)}
        ptyIds={ptyIds}
        onOpenAll={() => showInListOrder(stackFrom([projectUnit(path)]))}
        faded={away}
      />
      {!collapsed && (
        <FadedRows.Provider value={away}>
          <GroupRows ptyIds={ptyIds} />
        </FadedRows.Provider>
      )}
    </div>
  );
}

const TAGS = ['tags'] as const;

function TagsTree() {
  const opened = useTerminalStore(useShallow((s) => Object.values(s.terminalsByProject).flat()));
  const displays = useDisplayFields(opened, TAGS);
  const projectOrder = useAppStore(useShallow((s) => s.projects.map((p) => p.path)));
  const groups = useMemo(() => groupByTag(opened, displays), [opened, displays]);
  const tagged = groups.some((group) => group.tag !== null);
  return (
    <div className="flex flex-col gap-1.5">
      {!tagged && (
        <p className="px-2.5 py-1 text-[12.5px] leading-snug text-text-tertiary">
          No tags yet. Tag a terminal from its header to group it here.
        </p>
      )}
      {groups.map((group) => (
        <TagGroup
          key={group.key}
          groupKey={group.key}
          tag={group.tag}
          ptyIds={group.ptyIds}
          projectOrder={projectOrder}
        />
      ))}
    </div>
  );
}

function TagGroup({
  groupKey,
  tag,
  ptyIds,
  projectOrder,
}: {
  groupKey: string;
  tag: string | null;
  ptyIds: string[];
  projectOrder: string[];
}) {
  const [collapsed] = useGroupCollapsed(groupKey);
  const wholeStack = tag ? stackFrom([tagUnit(tag)]) : null;
  return (
    <div className="flex flex-col">
      <GroupHeader
        groupKey={groupKey}
        name={tag ?? 'No tag'}
        ptyIds={ptyIds}
        icon={tag ? <Icon name="tag" className="w-3.5 h-3.5 text-text-secondary" /> : undefined}
        onOpen={wholeStack ? () => showInListOrder(wholeStack, projectOrder) : undefined}
        onOpenAll={() => showInListOrder(wholeStack ?? stackFrom(ptyIds.map(terminalUnit)), projectOrder)}
      />
      {!collapsed && <GroupRows ptyIds={ptyIds} underTag projectOrder={projectOrder} />}
    </div>
  );
}
