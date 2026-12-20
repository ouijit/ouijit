import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DndContext, closestCenter, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useShallow } from 'zustand/react/shallow';
import { ProjectAvatar } from '../ProjectAvatar';
import type { CloneJob, MachineInfo, Project } from '../../types';
import { SANDBOX_LABELS } from '../../types';
import { loadProjectConfig, useProjectDataStore } from '../../stores/projectDataStore';
import { useAppStore, selectCloneJob, type ProjectPage } from '../../stores/appStore';
import { useProjectFlags } from '../../stores/experimentalStore';
import {
  projectUnit,
  stackFrom,
  tagUnit,
  terminalUnit,
  useTerminalStore,
  viewedPtyId,
} from '../../stores/terminalStore';
import type { TerminalDisplayState } from '../../stores/terminalDisplay';
import { Icon } from '../terminal/Icon';
import { FadeLine } from '../ui/FadeLine';
import { Tooltip } from '../ui/Tooltip';
import { ContextMenu, type ContextMenuEntry, type ContextMenuItem } from '../ui/ContextMenu';
import {
  openProject,
  openProjectChat,
  openProjectPage,
  openShell,
  openTaskTerminal,
  reopenProjectChat,
} from '../navigation';
import { closedChats, earlierChatsEntry } from '../kanban/taskMenu';
import { loadCardChats, useChatStore } from '../../stores/chatStore';
import { openTaskSheet } from '../../utils/openTaskComposer';
import { PAGE_TITLES } from '../TitleBarReact';
import { LIST_TITLES, usePanelStore, type PanelList } from '../../stores/panelStore';
import { byProject, byRecency, groupByTag, groupByTask, type RowEntry } from './sidebarTree';
import { useHomeChatStore } from '../../stores/homeChatStore';
import { isUntitledChat, type HomeChatSummary } from '../../chat/preferences';
import { machineHostOf, useMachineStore } from '../../stores/machineStore';
import { openAddProject } from '../projectSources';
import { LOCAL_NAME, machineNameOf, otherMachines, useHostUnavailable, useUnavailable } from '../machines/machineState';
import { machineState } from '../machines/machineStatus';
import { THIS_MACHINE, useStopAllStore } from '../../stores/stopAllStore';
import { useAsking, wantsYou } from '../terminal/wantsYou';
import { useWaitingPlaces } from '../waiting/placement';
import { useDisplayFields } from '../../stores/terminalSelectors';
import { SidebarHeader } from './SidebarHeader';
import { useShownPins } from './PinnedChats';
import { AutomationRow } from './AutomationRow';
import { inInbox, useAutomationStore } from '../../stores/automationStore';
import { automationPin } from '../../chat/preferences';
import type { AutomationSummary } from '../../automations/types';
import { openAutomationSheet } from '../automations/AutomationSheet';
import { addTag } from './SelectionMenu';
import {
  AddRow,
  DIM,
  GroupRows,
  GroupThinking,
  ROW,
  ROW_BUTTON,
  ROW_IDLE,
  ROW_SELECTED,
  RenameField,
  TodoMenuRow,
  failedUnseen,
  fadeStyle,
  homeRelative,
  rowButtonState,
  showInListOrder,
  useOnScreen,
  waitingTodos,
} from './SidebarRows';

const FIELDS = ['projectPath', 'taskId', 'surface', 'statusSince', 'tags'] as const;
type Fields = Record<string, Pick<TerminalDisplayState, (typeof FIELDS)[number]>>;

/** Every open terminal and chat with something in it and not pinned to the band, in the order each was opened within its project. */
function useOpened(): string[] {
  const pins = useShownPins();
  const opened = useTerminalStore(
    useShallow((s) =>
      Object.values(s.terminalsByProject)
        .flat()
        .filter((id) => {
          const display = s.displayStates[id];
          return !(display?.surface === 'chat' && display.taskId == null && isUntitledChat(display.label));
        }),
    ),
  );
  return useMemo(() => opened.filter((id) => !pins.includes(id)), [opened, pins]);
}

/** Chat's conversations listed in a view: the pinned ones are in the band, and an empty one is not listed. */
function useListedHomeChats(): HomeChatSummary[] {
  const enabled = useHomeChatStore((s) => s.enabled);
  const chats = useHomeChatStore((s) => s.chats);
  const pinned = useHomeChatStore((s) => s.pinnedIds);
  return useMemo(
    () => (enabled ? chats.filter((chat) => !pinned.includes(chat.id) && !isUntitledChat(chat.title)) : []),
    [enabled, chats, pinned],
  );
}

/** Automations listed in a view: a pinned one is in the band. */
function useListedAutomations(): AutomationSummary[] {
  const pins = useShownPins();
  const automations = useAutomationStore((s) => s.automations);
  return useMemo(() => automations.filter((a) => !pins.includes(automationPin(a.folder))), [automations, pins]);
}

function useProjectOrder(): string[] {
  return useAppStore(useShallow((s) => s.projects.map((p) => p.path)));
}

function Note({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-[12.5px] leading-snug text-text-tertiary whitespace-normal">{children}</p>;
}

/** A machine out of reach. */
function AwayMark() {
  return (
    <span role="img" aria-label="Out of reach" className="flex w-3.5 justify-center text-text-tertiary">
      <Icon name="cloud-slash" className="w-3 h-3" />
    </span>
  );
}

export function ProjectsView({ onCloneSelect }: { onCloneSelect: (projectPath: string) => void }) {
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

  if (orderedPaths.length === 0 && cloningPaths.length === 0 && unregistered.length === 0) {
    return <Note>No projects yet. Add one to list its tasks and terminals here.</Note>;
  }
  return (
    <div className="flex flex-col">
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={orderedPaths} strategy={verticalListSortingStrategy}>
          {orderedPaths.map((path) => {
            const project = projectMap.get(path);
            return project ? <ProjectGroup key={path} project={project} /> : null;
          })}
        </SortableContext>
      </DndContext>
      {cloningPaths.map((path) => (
        <CloneRow key={path} projectPath={path} onSelect={() => onCloneSelect(path)} />
      ))}
      {unregistered.map((path) => (
        <PathGroup key={path} path={path} />
      ))}
    </div>
  );
}

/** In the order they were opened: the sidebar holds still while you move between terminals. Pinned chats are in the band. */
function useTerminalsAt(projectPath: string): string[] {
  const pins = useShownPins();
  const ids = useTerminalStore(useShallow((s) => s.terminalsByProject[projectPath] ?? []));
  return useMemo(() => ids.filter((id) => !pins.includes(id)), [ids, pins]);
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

function ProjectGroup({ project }: { project: Project }) {
  const ptyIds = useTerminalsAt(project.path);
  const displays = useDisplayFields(ptyIds, FIELDS);
  const projectTasks = useAppStore((s) => s.taskCacheByProject[project.path]);
  const openPage = useAppStore((s) =>
    s.selection.kind === 'page' && s.selection.projectPath === project.path ? s.selection.page : null,
  );
  const flags = useProjectFlags(project.path);
  const config = useProjectDataStore((s) => s.configByProject[project.path]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const earlierChats = useChatStore((s) => s.cardChats[project.path]);
  const machines = useMachineStore((s) => s.machines);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: project.path });
  const away = useUnavailable(project.path);
  const allAutomations = useListedAutomations();
  const automations = useMemo(
    () => allAutomations.filter((a) => a.project === project.path),
    [allAutomations, project.path],
  );

  const grouped = useMemo(
    () => groupByTask(ptyIds, displays, { [project.path]: projectTasks ?? [] }, [], project.path),
    [ptyIds, displays, projectTasks, project.path],
  );
  const entries = useMemo(() => byProject(grouped, displays), [grouped, displays]);
  const todos = waitingTodos(projectTasks ?? [], grouped.tasks);

  const overflowPages: ProjectPage[] = [...(flags.analysis ? (['analysis'] as const) : []), 'settings'];
  const lists: PanelList[] = [
    ...(flags.github ? (['pulls'] as const) : []),
    ...(flags.tracker ? (['issues'] as const) : []),
  ];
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
    { label: 'New automation', icon: 'lightning', onClick: () => openAutomationSheet({ project: project.path }) },
    ...(ptyIds.length > 0
      ? [{ label: 'All terminals', icon: 'cards-three', onClick: () => showProject(project.path, ptyIds) }]
      : []),
    { separator: true },
    ...lists.map((list): ContextMenuItem => ({
      label: LIST_TITLES[list],
      icon: LIST_ICONS[list],
      onClick: () => {
        usePanelStore.getState().setListView(list);
        void openProjectPage(project.path, 'pull-requests');
      },
    })),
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
  const remote = machineHostOf(project.path) !== null;

  return (
    <>
      <SidebarHeader
        groupKey={project.path}
        name={project.name}
        icon={<ProjectAvatar project={project} />}
        onOpen={() => void openProject(project.path)}
        onOpenAll={() => showProject(project.path, ptyIds)}
        selected={openPage !== null}
        faded={away}
        nodeRef={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : undefined }}
        rowProps={listeners}
        data={{ 'data-project-path': project.path, 'data-offline': away || undefined }}
        pinned={menu !== null}
        folded={<GroupThinking ptyIds={ptyIds} />}
        end={
          remote && (
            <span className="flex items-center gap-1 text-[12px] font-normal" style={{ color: DIM }}>
              {away && <AwayMark />}
              {machineNameOf(project.path, machines)}
            </span>
          )
        }
        onContextMenu={(e) => {
          e.preventDefault();
          openMenuAt(e.clientX, e.clientY);
        }}
        actions={
          <>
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
          </>
        }
      >
        {(entries.length > 0 || automations.length > 0) && (
          <GroupRows
            entries={entries}
            tiled={false}
            idleIn={project.path}
            todoRow={
              <>
                {automations.map((a) => (
                  <AutomationRow key={a.folder} a={a} tiled={false} />
                ))}
                {todos.length > 0 && <TodoMenuRow projectPath={project.path} todos={todos} />}
              </>
            }
          />
        )}
      </SidebarHeader>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={overflow} onClose={() => setMenu(null)} />}
    </>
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
      className={`${ROW} ${selected ? ROW_SELECTED : ROW_IDLE} cursor-default select-none`}
      data-clone={job.name}
      onClick={onSelect}
    >
      <span className="w-4 flex items-center justify-center shrink-0 opacity-50">
        <ProjectAvatar project={{ name: job.name }} />
      </span>
      <FadeLine className="flex-1" style={{ color: selected ? 'var(--color-text-primary)' : DIM }}>
        {job.name}
      </FadeLine>
      <span className="shrink-0 text-[12px] tabular-nums" style={{ color: DIM }}>
        {cloneSummary(job)}
      </span>
    </button>
  );
}

/** Terminals opened somewhere no project is registered, such as a shell in the home directory. */
function PathGroup({ path }: { path: string }) {
  const ptyIds = useTerminalsAt(path);
  const displays = useDisplayFields(ptyIds, FIELDS);
  const away = useUnavailable(path);
  const entries = useMemo(() => byProject(groupByTask(ptyIds, displays, {}), displays), [ptyIds, displays]);
  return (
    <SidebarHeader
      groupKey={path}
      name={homeRelative(path)}
      icon={<span className="w-4 h-4" />}
      onOpenAll={() => showInListOrder(stackFrom([projectUnit(path)]))}
      faded={away}
      folded={<GroupThinking ptyIds={ptyIds} />}
    >
      {entries.length > 0 && <GroupRows entries={entries} tiled={false} />}
    </SidebarHeader>
  );
}

export function MachinesView({ onCloneSelect }: { onCloneSelect: (projectPath: string) => void }) {
  const projects = useAppStore((s) => s.projects);
  const opened = useOpened();
  const paths = useTerminalStore(useShallow((s) => opened.map((id) => s.displayStates[id]?.projectPath ?? '')));
  const machines = useMachineStore((s) => s.machines);
  const others = useMemo(
    () => otherMachines([...projects.map((p) => p.path), ...paths], machines),
    [projects, paths, machines],
  );
  return (
    <div className="flex flex-col">
      <MachineGroup host={null} onCloneSelect={onCloneSelect} />
      {others.map((host) => (
        <MachineGroup key={host} host={host} machine={machines.find((m) => m.host === host)} />
      ))}
    </div>
  );
}

function MachineGroup({
  host,
  machine,
  onCloneSelect,
}: {
  host: string | null;
  machine?: MachineInfo;
  onCloneSelect?: (projectPath: string) => void;
}) {
  const projects = useAppStore((s) => s.projects);
  const tasksByProject = useAppStore((s) => s.taskCacheByProject);
  const cloningPaths = useAppStore(useShallow((s) => s.cloneJobs.map((job) => job.projectPath)));
  const away = useHostUnavailable(host);
  const opened = useOpened();
  const ptyIds = useTerminalStore(
    useShallow((s) => opened.filter((id) => machineHostOf(s.displayStates[id]?.projectPath) === host)),
  );
  const displays = useDisplayFields(ptyIds, FIELDS);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const allAutomations = useListedAutomations();
  const automations = useMemo(
    () => allAutomations.filter((a) => a.project === null && machineHostOf(a.folder) === host),
    [allAutomations, host],
  );
  const own = useMemo(() => projects.filter((p) => machineHostOf(p.path) === host), [projects, host]);
  const order = useMemo(() => own.map((p) => p.path), [own]);
  const registered = useMemo(() => new Set(order), [order]);

  const entries = useMemo(() => {
    const listed = ptyIds.filter((id) => registered.has(displays[id]?.projectPath));
    return byProject(groupByTask(listed, displays, tasksByProject, order, order), displays);
  }, [ptyIds, displays, tasksByProject, order, registered]);
  const loose = useMemo(() => {
    const unlisted = ptyIds.filter((id) => !registered.has(displays[id]?.projectPath));
    return byProject(groupByTask(unlisted, displays, tasksByProject), displays);
  }, [ptyIds, displays, tasksByProject, registered]);
  const busy = new Set(entries.map((entry) => entryProject(entry, displays)));
  const quiet = own.filter((p) => !busy.has(p.path));
  const name = host ? (machine?.name ?? host) : LOCAL_NAME;
  const items: ContextMenuEntry[] = host
    ? [
        { label: 'Details', icon: 'desktop', onClick: () => useMachineStore.getState().openSheet(host) },
        { label: 'Stop Sessions Here', icon: 'stop', onClick: () => useStopAllStore.getState().open(host) },
      ]
    : [{ label: 'Stop Sessions Here', icon: 'stop', onClick: () => useStopAllStore.getState().open(THIS_MACHINE) }];
  const offerNew = host !== null && machine?.status === 'connected' && own.length === 0;

  return (
    <>
      <SidebarHeader
        groupKey={`machine:${host ?? 'local'}`}
        name={name}
        icon={<Icon name="desktop" className="w-3.5 h-3.5 text-text-secondary" />}
        tooltip={machine ? machineState(machine, 'row') : undefined}
        end={away && <AwayMark />}
        folded={<GroupThinking ptyIds={ptyIds} />}
        data={{ 'data-machine': host ?? 'local', 'data-unavailable': away || undefined }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        <div className="flex flex-col" data-offline={away || undefined}>
          <GroupRows entries={entries} tiled projectOrder={order} idleIn={order} />
          {quiet.map((project) => (
            <QuietProjectRow key={project.path} project={project} away={away} />
          ))}
          {host === null &&
            cloningPaths.map((path) => (
              <CloneRow key={path} projectPath={path} onSelect={() => onCloneSelect?.(path)} />
            ))}
          {automations.map((a) => (
            <AutomationRow key={a.folder} a={a} tiled />
          ))}
          {loose.length > 0 && <GroupRows entries={loose} tiled />}
          {offerNew && <AddRow label="New project" onClick={() => openAddProject('create', host)} />}
        </div>
      </SidebarHeader>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

function entryProject(entry: RowEntry, displays: Fields): string {
  if (entry.kind === 'task') return entry.group.projectPath;
  if (entry.kind === 'shell') return displays[entry.ptyId]?.projectPath ?? '';
  return '';
}

/** A project with nothing open, as a row of its machine. */
function QuietProjectRow({ project, away }: { project: Project; away: boolean }) {
  return (
    <button
      type="button"
      className={`${ROW} ${ROW_IDLE} cursor-default select-none`}
      data-quiet={project.name}
      style={fadeStyle(away)}
      onClick={() => void openProject(project.path)}
    >
      <span className="w-4 h-4 flex items-center justify-center shrink-0">
        <ProjectAvatar project={project} />
      </span>
      <FadeLine className="flex-1" style={{ color: DIM }}>
        {project.name}
      </FadeLine>
    </button>
  );
}

export function TagsView({ newTag, onNewTagDone }: { newTag: boolean; onNewTagDone: () => void }) {
  const opened = useOpened();
  const displays = useDisplayFields(opened, FIELDS);
  const projectOrder = useProjectOrder();
  const groups = useMemo(() => groupByTag(opened, displays), [opened, displays]);
  const tagged = groups.some((group) => group.tag !== null);
  const field = newTag && <NewTagField onDone={onNewTagDone} />;
  if (!tagged) {
    return (
      <div className="flex flex-col">
        {field}
        <Note>No tags yet. Tag a terminal from its header to group it here.</Note>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {field}
      {groups.map((group) => (
        <TagGroup
          key={group.key}
          tag={group.tag}
          ptyIds={group.ptyIds}
          displays={displays}
          projectOrder={projectOrder}
        />
      ))}
    </div>
  );
}

/** Names a new tag for what is on screen, first in the Tags view. */
function NewTagField({ onDone }: { onDone: () => void }) {
  const onScreen = useOnScreen();
  return (
    <div className={`${ROW} mb-3`} data-new-tag>
      <span className="w-4 flex items-center justify-center shrink-0">
        <Icon name="tag" className="w-3.5 h-3.5 text-text-secondary" />
      </span>
      <RenameField
        initial=""
        placeholder="New tag"
        onCommit={(name) => {
          addTag(onScreen, name);
          onDone();
        }}
        onCancel={onDone}
      />
    </div>
  );
}

function TagGroup({
  tag,
  ptyIds,
  displays,
  projectOrder,
}: {
  tag: string | null;
  ptyIds: string[];
  displays: Fields;
  projectOrder: string[];
}) {
  const tasks = useAppStore((s) => s.taskCacheByProject);
  const entries = useMemo(
    () => byProject(groupByTask(ptyIds, displays, tasks, projectOrder), displays),
    [ptyIds, displays, tasks, projectOrder],
  );
  const wholeStack = tag ? stackFrom([tagUnit(tag)]) : null;
  return (
    <SidebarHeader
      groupKey={tag ? `tag:${tag.toLowerCase()}` : 'notag'}
      name={tag ?? 'No tag'}
      icon={<Icon name="tag" className={`w-3.5 h-3.5 text-text-secondary ${tag ? '' : 'opacity-0'}`} />}
      onOpen={wholeStack ? () => showInListOrder(wholeStack, projectOrder) : undefined}
      onOpenAll={() => showInListOrder(wholeStack ?? stackFrom(ptyIds.map(terminalUnit)), projectOrder)}
      folded={<GroupThinking ptyIds={ptyIds} />}
    >
      <GroupRows entries={entries} tiled byTerminal projectOrder={projectOrder} />
    </SidebarHeader>
  );
}

function useHomeActiveAt(): (id: string) => number {
  const chats = useHomeChatStore((s) => s.chats);
  return useCallback((id: string) => chats.find((chat) => chat.id === id)?.activeAt ?? 0, [chats]);
}

export function TasksView() {
  const opened = useOpened();
  const displays = useDisplayFields(opened, FIELDS);
  const tasks = useAppStore((s) => s.taskCacheByProject);
  const projectOrder = useProjectOrder();
  const activeAt = useHomeActiveAt();
  const entries = useMemo(() => {
    const withTask = opened.filter((id) => displays[id]?.taskId != null);
    const grouped = groupByTask(withTask, displays, tasks, projectOrder, projectOrder);
    return byRecency(
      grouped.tasks.map((group): RowEntry => ({ kind: 'task', group })),
      displays,
      activeAt,
    );
  }, [opened, displays, tasks, projectOrder, activeAt]);
  if (entries.length === 0) return <Note>No tasks in progress.</Note>;
  return (
    <div className="flex flex-col">
      <GroupRows entries={entries} tiled projectOrder={projectOrder} idleIn={projectOrder} />
    </div>
  );
}

export function ChatsView() {
  const opened = useOpened();
  const displays = useDisplayFields(opened, FIELDS);
  const chats = useListedHomeChats();
  const activeAt = useHomeActiveAt();
  const entries = useMemo(() => {
    const home = chats.map((chat): RowEntry => ({ kind: 'home', id: chat.id }));
    const projectChats = opened
      .filter((id) => displays[id]?.surface === 'chat' && displays[id]?.taskId == null)
      .map((ptyId): RowEntry => ({ kind: 'shell', ptyId }));
    return byRecency([...home, ...projectChats], displays, activeAt);
  }, [chats, opened, displays, activeAt]);
  if (entries.length === 0) return <Note>No chats yet.</Note>;
  return (
    <div className="flex flex-col">
      <GroupRows entries={entries} tiled />
    </div>
  );
}

function entryKey(entry: RowEntry): string {
  if (entry.kind === 'task') return entry.group.key;
  if (entry.kind === 'shell') return entry.ptyId;
  return `home:${entry.id}`;
}

/** What wants the user anywhere, and sessions that failed unseen, most recent first. */
export function InboxView() {
  const opened = useOpened();
  const displays = useDisplayFields(opened, FIELDS);
  const tasks = useAppStore((s) => s.taskCacheByProject);
  const asking = useAsking();
  const wanted = useTerminalStore(
    useShallow((s) => {
      const viewed = viewedPtyId(s);
      return opened.filter((id) => {
        const display = s.displayStates[id];
        return display && (wantsYou(s, id, asking) || failedUnseen(display, viewed));
      });
    }),
  );
  const chats = useListedHomeChats();
  const unread = useHomeChatStore((s) => s.unread);
  const currentId = useHomeChatStore((s) => s.currentId);
  const onChat = useAppStore((s) => s.selection.kind === 'chat');
  const waiting = useWaitingPlaces();
  const onScreen = useOnScreen();
  const activeAt = useHomeActiveAt();
  const kept = useRef<Set<string>>(new Set());
  const allAutomations = useListedAutomations();
  const automations = useMemo(() => allAutomations.filter(inInbox), [allAutomations]);

  const entries = useMemo(() => {
    const grouped = groupByTask(opened, displays, tasks);
    const all: RowEntry[] = [
      ...grouped.tasks.map((group): RowEntry => ({ kind: 'task', group })),
      ...grouped.shells.map((ptyId): RowEntry => ({ kind: 'shell', ptyId })),
      ...chats.map((chat): RowEntry => ({ kind: 'home', id: chat.id })),
    ];
    const wants = (entry: RowEntry): boolean => {
      if (entry.kind === 'home') return !!unread[entry.id] || waiting.includes(entry.id);
      const ids = entry.kind === 'task' ? entry.group.ptyIds : [entry.ptyId];
      return ids.some((id) => wanted.includes(id));
    };
    // The row on screen stays listed until something else is, so it does not slip from under the pointer.
    const shown = (entry: RowEntry): boolean => {
      if (entry.kind === 'home') return onChat && entry.id === currentId;
      const ids = entry.kind === 'task' ? entry.group.ptyIds : [entry.ptyId];
      return ids.some((id) => onScreen.includes(id));
    };
    const listed = all.filter((entry) => wants(entry) || (kept.current.has(entryKey(entry)) && shown(entry)));
    return byRecency(listed, displays, activeAt);
  }, [opened, displays, tasks, chats, unread, waiting, wanted, onChat, currentId, onScreen, activeAt]);

  useEffect(() => {
    kept.current = new Set(entries.map(entryKey));
  }, [entries]);

  if (entries.length === 0 && automations.length === 0) return <Note>Nothing needs you.</Note>;
  return (
    <div className="flex flex-col">
      <GroupRows entries={entries} tiled sessions={false} failedMarks />
      {automations.map((a) => (
        <AutomationRow key={a.folder} a={a} tiled />
      ))}
    </div>
  );
}

export function AutomationsView() {
  const automations = useListedAutomations();
  const projects = useAppStore((s) => s.projects);
  const standalone = automations.filter((a) => a.project === null);
  const grouped = projects.flatMap((project) => {
    const own = automations.filter((a) => a.project === project.path);
    return own.length > 0 ? [{ project, own }] : [];
  });
  if (automations.length === 0) return <Note>No automations yet.</Note>;
  return (
    <div className="flex flex-col">
      {standalone.map((a) => (
        <AutomationRow key={a.folder} a={a} tiled />
      ))}
      {grouped.map(({ project, own }) => (
        <SidebarHeader
          key={project.path}
          groupKey={`automations:${project.path}`}
          name={project.name}
          icon={<ProjectAvatar project={project} />}
          onOpen={() => void openProject(project.path)}
        >
          {own.map((a) => (
            <AutomationRow key={a.folder} a={a} tiled={false} />
          ))}
        </SidebarHeader>
      ))}
    </div>
  );
}
