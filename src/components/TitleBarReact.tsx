import { useAutomationStore } from '../stores/automationStore';
import { useAppStore, selectIsCloning, type ProjectPage } from '../stores/appStore';
import { currentHomeChatTitle, useHomeChatStore } from '../stores/homeChatStore';
import { UNTITLED_CHAT } from '../chat/preferences';
import { useProjectStore } from '../stores/projectStore';
import { useUIStore } from '../stores/uiStore';
import { LIST_TITLES, usePanelStore } from '../stores/panelStore';
import { ProjectAvatar } from './ProjectAvatar';
import { Icon } from './terminal/Icon';
import { openProjectChat, openTaskSessionInView } from './navigation';
import { openTerminalIn, useFrontTask } from './terminal/frontTask';
import { useProjectFlags } from '../stores/experimentalStore';
import { openTaskComposer } from '../utils/openTaskComposer';
import { Tooltip } from './ui/Tooltip';
import { useShallow } from 'zustand/react/shallow';
import {
  projectUnit,
  stackFrom,
  stackMembers,
  stackOf,
  tagUnit,
  unitsOf,
  useTerminalStore,
} from '../stores/terminalStore';
import { showInListOrder } from './sidebar/SidebarRows';
import { useSidebarShown } from './sidebar/sidebarShown';
import { PanelsAway } from './terminal/PanelTabs';
import { HistoryArrows } from './HistoryArrows';
import { sessionCount } from './sessionCount';
import { machineHostOf, useMachineStore } from '../stores/machineStore';
import { machineNameOf, tildePath, useUnavailable } from './machines/machineState';

const isMac = navigator.platform.toLowerCase().includes('mac');

export const PAGE_TITLES: Record<ProjectPage, string> = {
  board: 'Board',
  settings: 'Settings',
  'pull-requests': 'Pull requests',
  analysis: 'Analysis',
};

const iconButton =
  'w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';
const raisedButton =
  'w-9 h-9 flex items-center justify-center bg-background-secondary glass-bevel relative border border-bezel rounded-[14px] text-text-secondary transition-all duration-150 ease-out ml-3 [-webkit-app-region:no-drag] hover:bg-background-tertiary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';

/** Two raised buttons as one, for actions that are the same thing in two forms. */
const raisedGroup =
  'h-9 flex items-center bg-background-secondary glass-bevel relative border border-bezel rounded-[14px] overflow-hidden ml-3 [-webkit-app-region:no-drag]';
const joinedButton =
  'w-9 h-full flex items-center justify-center text-text-secondary transition-all duration-150 ease-out hover:bg-background-tertiary hover:text-text-primary [&>svg]:w-5 [&>svg]:h-5';

/** What the stack on screen holds (one task by name, a whole project or tag, or a count), and the projects it spans. */
function useShownStack(): { name: string | null; projectPaths: string[] } {
  const stack = useAppStore((s) => (s.selection.kind === 'terminal' ? s.selection.stack : null));
  const shape = useTerminalStore(
    useShallow((s) => {
      if (!stack) return null;
      const members = stackMembers(s, stack).map((id) => s.displayStates[id]);
      const [front] = members;
      if (!front) return null;
      const [unit, ...more] = unitsOf(stack);
      // Spelled as the sidebar's tag group is: as the first terminal opened with it has it.
      const tag =
        more.length === 0 && unit.startsWith('tag:')
          ? Object.values(s.terminalsByProject)
              .flat()
              .flatMap((id) => s.displayStates[id]?.tags ?? [])
              .find((t) => tagUnit(t) === unit)
          : undefined;
      return {
        whole: more.length === 0 && unit.startsWith('project:') ? 'All terminals' : (tag ?? null),
        stacks: new Set(members.map(stackOf)).size,
        count: sessionCount(members.map((d) => d.surface)),
        shells: members.some((d) => d.taskId == null),
        projects: [...new Set(members.map((d) => d.projectPath))].join('\n'),
        projectPath: front.projectPath,
        taskId: front.taskId,
      };
    }),
  );
  const taskName = useAppStore((s) =>
    shape && shape.taskId != null
      ? (s.taskCacheByProject[shape.projectPath]?.find((t) => t.taskNumber === shape.taskId)?.name ?? null)
      : null,
  );
  if (!shape) return { name: null, projectPaths: [] };
  const name = shape.whole ?? (shape.stacks === 1 ? taskName : shape.shells ? shape.count : `${shape.stacks} tasks`);
  return { name, projectPaths: shape.projects.split('\n') };
}

/** The avatars of a stack's projects, overlapping as a pile. */
function ProjectPile({ paths }: { paths: string[] }) {
  const projects = useAppStore(
    useShallow((s) => paths.flatMap((path) => s.projects.find((p) => p.path === path) ?? [])),
  );
  return (
    <span className="flex items-center shrink-0">
      {projects.slice(0, 3).map((p, i) => (
        <span
          key={p.path}
          className={`flex rounded-[7px] bg-surface ring-2 ring-background ${i > 0 ? '-ml-2.5' : ''}`}
          style={{ zIndex: 3 - i }}
        >
          <ProjectAvatar project={p} size={24} />
        </span>
      ))}
    </span>
  );
}

export function TitleBar() {
  const selection = useAppStore((s) => s.selection);
  const project = useAppStore((s) => s.activeProjectData);
  // A cloning project has no directory yet, so nothing here may act on its path.
  const cloning = useAppStore(selectIsCloning);
  const fullscreen = useAppStore((s) => s.fullscreen);
  const sidebarShown = useSidebarShown();
  const terminalLayout = useProjectStore((s) => s.terminalLayout);
  const flags = useProjectFlags(project && !cloning ? project.path : null);
  const away = useUnavailable(project?.path);
  const machines = useMachineStore((s) => s.machines);
  const machineName = useMachineStore((s) =>
    project && machineHostOf(project.path) ? machineNameOf(project.path, s.machines) : null,
  );

  const shownStack = useShownStack();
  const stackName = shownStack.name;
  const pile = selection.kind === 'terminal' && shownStack.projectPaths.length > 1 ? shownStack.projectPaths : null;
  const frontTask = useFrontTask();
  const openTerminal = () => openTerminalIn(frontTask);
  const terminalLabel = frontTask ? 'New task terminal' : project ? 'New project terminal' : 'New terminal';
  const chatLabel = frontTask ? 'New task chat' : 'New project chat';
  const listView = usePanelStore((s) => s.listView);
  const pageTitle = (page: ProjectPage) => (page === 'pull-requests' ? LIST_TITLES[listView] : PAGE_TITLES[page]);
  const automationName = useAutomationStore((s) =>
    selection.kind === 'automation' ? (s.automations.find((a) => a.folder === selection.folder)?.name ?? '') : null,
  );
  const page =
    selection.kind === 'page' && !cloning
      ? pageTitle(selection.page)
      : selection.kind === 'chat'
        ? 'Chat'
        : (automationName ?? stackName);
  const showsTerminal = selection.kind === 'terminal';
  const onBoard = selection.kind === 'page' && selection.page === 'board' && !cloning;
  const hasTerminals = useTerminalStore(
    (s) => project != null && (s.terminalsByProject[project.path]?.length ?? 0) > 0,
  );
  const onSettings = selection.kind === 'app-settings' || (selection.kind === 'page' && selection.page === 'settings');
  const onChat = selection.kind === 'chat';
  const chatTitle = useHomeChatStore((s) => currentHomeChatTitle(s)) ?? UNTITLED_CHAT;
  const currentChat = useHomeChatStore((s) => s.currentId);
  const offersCreation = !cloning && !onSettings && !onChat;
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  // With the sidebar out of the way the traffic lights sit over the title bar.
  // Settings takes the whole window, sidebar and all.
  const sidebarAway = onSettings || !sidebarShown;
  const leftPad = sidebarAway && isMac && !fullscreen ? 88 : 16;

  return (
    <header
      className="sticky top-0 relative z-[10000] [-webkit-app-region:drag]"
      style={
        {
          background: 'color-mix(in srgb, var(--color-background) 97%, transparent)',
          WebkitAppRegion: 'drag',
          paddingTop: 'env(titlebar-area-height, 0px)',
        } as React.CSSProperties
      }
    >
      <div
        className={`box-content h-9 flex items-center gap-2 ${isMac ? 'pt-4' : 'pt-2'} pb-2 pr-4 [transition:padding-left_var(--sidebar-slide)]`}
        style={{ paddingLeft: `calc(var(--sidebar-offset, 0px) + ${leftPad}px)` }}
      >
        {!sidebarShown && !onSettings && (
          <div className="flex items-center h-9 shrink-0 [-webkit-app-region:no-drag]">
            <Tooltip text="Show sidebar" placement="bottom-start">
              <button
                type="button"
                className={iconButton}
                aria-label="Show sidebar"
                onClick={() => useUIStore.getState().setSidebarShown(true)}
              >
                <Icon name="sidebar-simple" />
              </button>
            </Tooltip>
          </div>
        )}
        <HistoryArrows />
        {onChat && (
          <div className="flex items-center ml-1.5 min-w-0">
            <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
              {chatTitle}
            </span>
          </div>
        )}
        {automationName !== null && !project && (
          <div className="flex items-center ml-1.5 min-w-0">
            <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
              {automationName}
            </span>
          </div>
        )}
        {onSettings && (
          <div className="flex items-center ml-1.5 min-w-0">
            <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight">Settings</span>
          </div>
        )}
        {project && !onChat && !onSettings && (
          <div className="flex items-center gap-3 ml-1.5 min-w-0">
            {pile ? (
              <ProjectPile paths={pile} />
            ) : (
              <span className={away ? 'opacity-55' : undefined}>
                <ProjectAvatar project={project} size={32} />
              </span>
            )}
            <div className="flex flex-col gap-[2px] min-w-0">
              <span className="text-[15px] font-semibold text-text-primary leading-none tracking-tight truncate">
                {pile ? `${pile.length} projects` : project.name}
                {page && (
                  <>
                    <Icon name="caret-right" className="inline-block w-3 h-3 mx-1.5 align-[-1px] text-text-tertiary" />
                    <span className="font-normal text-text-tertiary">{page}</span>
                  </>
                )}
              </span>
              {!pile && (
                <span className="flex items-center gap-1.5 text-[11px] font-mono text-text-tertiary leading-[1.3] min-w-0">
                  {machineName && (
                    <>
                      <Icon name="hard-drives" className="w-[11px] h-[11px] shrink-0" />
                      <span className="shrink-0 text-text-secondary">{machineName}</span>
                    </>
                  )}
                  <span className="truncate">{tildePath(project.path, machines)}</span>
                </span>
              )}
            </div>
          </div>
        )}
        <div className="flex-1" />
        {onChat && currentChat && (
          <div className="flex items-center [-webkit-app-region:no-drag]">
            <PanelsAway ptyId={currentChat} />
          </div>
        )}
        {showsTerminal && flags.canvas && (
          <Tooltip text={terminalLayout === 'canvas' ? 'Stack' : 'Canvas'} placement="bottom">
            <button
              className={raisedButton}
              aria-label="Canvas"
              aria-pressed={terminalLayout === 'canvas'}
              onClick={() => useProjectStore.getState().toggleTerminalLayout()}
            >
              {terminalLayout === 'canvas' ? <Icon name="cards-three" /> : <CanvasIcon />}
            </button>
          </Tooltip>
        )}
        {project && onBoard && hasTerminals && (
          <Tooltip text="Terminals" placement="bottom">
            <button
              className={raisedButton}
              aria-label="Terminals"
              onClick={() => showInListOrder(stackFrom([projectUnit(project.path)]))}
            >
              <Icon name="cards-three" />
            </button>
          </Tooltip>
        )}
        {offersCreation &&
          (project && chatEnabled ? (
            <div className={raisedGroup}>
              <Tooltip text={chatLabel} placement="bottom" referenceClassName="h-full flex">
                <button
                  className={`${joinedButton} disabled:opacity-35 disabled:pointer-events-none`}
                  aria-label={chatLabel}
                  disabled={away}
                  onClick={() =>
                    void (frontTask
                      ? openTaskSessionInView(frontTask.projectPath, frontTask.task, 'chat')
                      : openProjectChat(project.path))
                  }
                >
                  <Icon name="chat-circle" />
                </button>
              </Tooltip>
              <div aria-hidden className="w-px h-4 bg-ink/10" />
              <Tooltip text={terminalLabel} placement="bottom" referenceClassName="h-full flex">
                <button
                  className={`${joinedButton} disabled:opacity-35 disabled:pointer-events-none`}
                  aria-label={terminalLabel}
                  disabled={away}
                  onClick={openTerminal}
                >
                  <Icon name="terminal" />
                </button>
              </Tooltip>
            </div>
          ) : (
            <Tooltip text={terminalLabel} placement="bottom">
              <button
                className={`${raisedButton} disabled:opacity-35 disabled:pointer-events-none`}
                aria-label={terminalLabel}
                disabled={away}
                onClick={openTerminal}
              >
                <Icon name="terminal" />
              </button>
            </Tooltip>
          ))}
        {project && offersCreation && (
          <Tooltip text="New task" placement="bottom">
            <button
              className={`${raisedButton} disabled:opacity-35 disabled:pointer-events-none`}
              aria-label="New task"
              disabled={away}
              onClick={() => openTaskComposer()}
            >
              <Icon name="plus" />
            </button>
          </Tooltip>
        )}
        {project && offersCreation && (
          <Tooltip text="Project settings" placement="bottom-end">
            <button
              className={raisedButton}
              aria-label="Project settings"
              onClick={() => useAppStore.getState().openPage(project.path, 'settings')}
            >
              <Icon name="gear" />
            </button>
          </Tooltip>
        )}
        {onSettings && (
          <Tooltip text="Close settings" placement="bottom-end">
            <button
              className={raisedButton}
              aria-label="Close settings"
              onClick={() => useAppStore.getState().leaveSettings()}
            >
              <Icon name="x" />
            </button>
          </Tooltip>
        )}
      </div>
    </header>
  );
}

/** Inline canvas/artboard icon — no Phosphor equivalent available. */
function CanvasIcon() {
  return (
    <svg viewBox="0 0 256 256" fill="currentColor" className="w-5 h-5 shrink-0">
      <rect x="40" y="40" width="72" height="72" rx="8" opacity="0.9" />
      <rect x="144" y="40" width="72" height="52" rx="8" opacity="0.7" />
      <rect x="40" y="144" width="72" height="52" rx="8" opacity="0.7" />
      <rect x="144" y="124" width="72" height="72" rx="8" opacity="0.9" />
    </svg>
  );
}
