import { useEffect, useState } from 'react';
import { useAppStore, isSettings } from '../stores/appStore';
import { useExperimentalStore } from '../stores/experimentalStore';
import { useTerminalStore, type TerminalDisplayState } from '../stores/terminalStore';
import {
  useUIStore,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  type SidebarView,
} from '../stores/uiStore';
import { ResizeHandle } from './common/ResizeHandle';
import { Icon } from './terminal/Icon';
import { TooltipButton } from './ui/TooltipButton';
import { Tooltip } from './ui/Tooltip';
import { useSidebarShown } from './sidebar/sidebarShown';
import { useHomeChatStore } from '../stores/homeChatStore';
import { machineHostOf, useMachineStore } from '../stores/machineStore';
import { openAppSettings } from './settings/SettingsView';
import { unavailable } from './machines/machineState';
import { newHomeChat } from './chat/homeChatActions';
import { openTaskSheet } from '../utils/openTaskComposer';
import { ROW_BUTTON, ROW_IDLE, rowButtonState, useOnScreen, useShownPtyId } from './sidebar/SidebarRows';
import { PinnedChats, useShownPins } from './sidebar/PinnedChats';
import { VIEW_LABELS, ViewPicker } from './sidebar/ViewPicker';
import {
  AutomationsView,
  ChatsView,
  InboxView,
  MachinesView,
  ProjectsView,
  TagsView,
  TasksView,
} from './sidebar/SidebarViews';
import { openAutomationSheet } from './automations/AutomationSheet';

// Off a Mac the window keeps its own title bar, so nothing here makes room for traffic lights.
const isMac = navigator.platform.toLowerCase().includes('mac');

const HEADER_BUTTON =
  'w-9 h-9 flex items-center justify-center rounded-[10px] text-text-secondary transition-colors duration-150 hover:bg-background-secondary hover:text-text-primary [-webkit-app-region:no-drag] [&>svg]:w-5 [&>svg]:h-5';

function groupKeysOf(display: TerminalDisplayState): string[] {
  const tags = display.tags.length > 0 ? display.tags.map((tag) => `tag:${tag.toLowerCase()}`) : ['notag'];
  return [display.projectPath, `machine:${machineHostOf(display.projectPath) ?? 'local'}`, ...tags];
}

function useRevealShown(): void {
  const shown = useShownPtyId();
  useEffect(() => {
    const display = shown ? useTerminalStore.getState().displayStates[shown] : undefined;
    if (display) useUIStore.getState().expandGroups(groupKeysOf(display));
  }, [shown]);
}

function useProjectFlagsLoaded(): void {
  const projects = useAppStore((s) => s.projects);
  const loadedFlags = useExperimentalStore((s) => s.flagsByProject);
  useEffect(() => {
    for (const project of projects) {
      if (!loadedFlags[project.path]) void useExperimentalStore.getState().loadFor(project.path);
    }
  }, [projects, loadedFlags]);
}

interface SidebarProps {
  onAddProject: () => void;
  onCloneSelect: (projectPath: string) => void;
}

function SearchButton() {
  const paletteOpen = useUIStore((s) => s.paletteOpen);
  return (
    <Tooltip text="Search" placement="bottom">
      <button
        type="button"
        aria-label="Toggle search"
        aria-expanded={paletteOpen}
        className={`${HEADER_BUTTON} ${paletteOpen ? 'bg-background-secondary text-text-primary' : ''}`}
        onClick={() => useUIStore.getState().togglePalette()}
      >
        <Icon name="magnifying-glass" />
      </button>
    </Tooltip>
  );
}

export function Sidebar({ onAddProject, onCloneSelect }: SidebarProps) {
  const shown = useSidebarShown();
  const width = useUIStore((s) => s.sidebarWidth);
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const pins = useShownPins();
  const settingsOpen = useAppStore((s) => isSettings(s.selection));
  const fullscreen = useAppStore((s) => s.fullscreen);
  const open = shown && !settingsOpen;

  useRevealShown();
  useProjectFlagsLoaded();

  useEffect(() => {
    document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
  }, [width]);

  useEffect(() => {
    document.documentElement.style.setProperty('--sidebar-offset', open ? 'var(--sidebar-width)' : '0px');
  }, [open]);

  // Everything that follows the sidebar's edge eases after it; while dragged it should track the pointer.
  const resizing = (on: boolean) => document.documentElement.classList.toggle('sidebar-resizing', on);

  return (
    // Hidden rather than gone, so what it had open and where it was scrolled are there when settings close.
    <div className="contents" hidden={settingsOpen}>
      {!open && (
        <button
          type="button"
          aria-label="Open sidebar"
          className="group fixed top-0 bottom-0 left-0 z-[10000] w-2.5 cursor-pointer focus:outline-none [-webkit-app-region:no-drag]"
          onClick={() => useUIStore.getState().setSidebarShown(true)}
        >
          <span className="absolute inset-y-0 left-0 w-0.5 bg-accent/60 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </button>
      )}

      <aside
        aria-label="Sidebar"
        className="fixed top-0 bottom-0 left-0 z-[10001] overflow-hidden"
        style={
          {
            '--sidebar-bg': 'color-mix(in srgb, var(--color-surface) 22%, var(--color-background))',
            width: open ? 'var(--sidebar-width)' : 0,
            transition: 'width var(--sidebar-slide)',
            background: 'var(--sidebar-bg)',
          } as React.CSSProperties
        }
      >
        <div className="h-full flex flex-col" style={{ width: 'var(--sidebar-width)' }}>
          {/* Electron sizes drag regions by layout, not by what is clipped, so a
              collapsed sidebar would still claim this strip over the title bar. */}
          <div
            className={`${isMac ? 'h-[72px]' : 'h-[52px]'} shrink-0 flex items-center gap-0.5 px-2.5 ${open ? '[-webkit-app-region:drag]' : ''}`}
          >
            {/* Where the title bar's Show sidebar sits while the sidebar is hidden, so the toggle never moves. */}
            <span className={`flex ${isMac && !fullscreen ? 'ml-[78px]' : ''}`}>
              <TooltipButton
                text={shown ? 'Hide sidebar' : 'Keep sidebar open'}
                className={HEADER_BUTTON}
                onClick={() => useUIStore.getState().setSidebarShown(!shown)}
              >
                <Icon name="sidebar-simple" />
              </TooltipButton>
            </span>
            <span className="flex-1" />
            <SearchButton />
            {chatEnabled && (
              <TooltipButton text="New chat" className={HEADER_BUTTON} onClick={() => void newHomeChat()}>
                <Icon name="note-pencil" />
              </TooltipButton>
            )}
          </div>

          {pins.length > 0 && <PinnedChats ids={pins} />}

          <ViewArea banded={pins.length > 0} onAddProject={onAddProject} onCloneSelect={onCloneSelect} />

          <div className="shrink-0 px-2.5 pt-2 pb-3 pane-seam-top">
            <button
              type="button"
              className={`w-full h-7 flex items-center gap-2.5 pl-1.5 rounded-[7px] text-[13px] text-text-secondary hover:text-text-primary ${ROW_IDLE}`}
              onClick={() => useAppStore.getState().select({ kind: 'app-settings' })}
            >
              <Icon name="gear" className="w-3.5 h-3.5" />
              <span>Settings</span>
            </button>
          </div>
        </div>
      </aside>

      <div
        className="fixed top-0 bottom-0 z-[10002] flex"
        inert={!open}
        style={{
          left: open ? 'calc(var(--sidebar-width) - 1px)' : -1,
          // Hidden only once the slide back has ended, so the seam rides it in both directions.
          visibility: open ? 'visible' : 'hidden',
          transition: `left var(--sidebar-slide), visibility 0s linear ${open ? '0ms' : 'var(--sidebar-slide-duration)'}`,
        }}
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
    </div>
  );
}

function ViewArea({
  banded,
  onAddProject,
  onCloneSelect,
}: {
  banded: boolean;
  onAddProject: () => void;
  onCloneSelect: (projectPath: string) => void;
}) {
  const view = useUIStore((s) => s.sidebarView);
  const [picking, setPicking] = useState(false);
  const [newTag, setNewTag] = useState(false);
  const plus = useViewPlus(view, onAddProject, () => setNewTag(true));
  return (
    <div
      data-sidebar-scroller
      data-view-area
      className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 pb-4 flex flex-col [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <div
        data-picker-row
        className={`sticky top-0 z-[1] shrink-0 -mx-2.5 px-2.5 pb-3 ${banded ? 'pt-3 pane-seam-top' : 'pt-1'}`}
        style={{ background: 'var(--sidebar-bg)' }}
      >
        <div className="flex items-center pl-1">
          <ViewPicker
            view={view}
            open={picking}
            setOpen={setPicking}
            onPick={(next) => {
              setNewTag(false);
              useUIStore.getState().setSidebarView(next);
            }}
          />
          {plus && (
            <span className="ml-auto mr-1 flex" data-view-plus={view}>
              <TooltipButton text={plus.label} className={`${ROW_BUTTON} ${rowButtonState(false)}`} onClick={plus.run}>
                <Icon name="plus" className="w-3.5 h-3.5" />
              </TooltipButton>
            </span>
          )}
        </div>
      </div>
      <section aria-label={VIEW_LABELS[view]} className="flex flex-col" key={view}>
        {view === 'projects' && <ProjectsView onCloneSelect={onCloneSelect} />}
        {view === 'inbox' && <InboxView />}
        {view === 'machines' && <MachinesView onCloneSelect={onCloneSelect} />}
        {view === 'tags' && <TagsView newTag={newTag} onNewTagDone={() => setNewTag(false)} />}
        {view === 'tasks' && <TasksView />}
        {view === 'chats' && <ChatsView />}
        {view === 'automations' && <AutomationsView />}
      </section>
    </div>
  );
}

/** What the + on the picker's line makes in each view, if anything. */
function useViewPlus(
  view: SidebarView,
  onAddProject: () => void,
  onNewTag: () => void,
): { label: string; run: () => void } | null {
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  const onScreen = useOnScreen();
  const taskProject = useNewTaskProject();
  switch (view) {
    case 'projects':
      return { label: 'Add project', run: onAddProject };
    case 'inbox':
      return null;
    case 'machines':
      return {
        label: 'Add machine',
        run: () => {
          openAppSettings('Machines');
          useMachineStore.getState().requestAdd();
        },
      };
    case 'tags':
      return onScreen.length > 0 ? { label: 'New tag', run: onNewTag } : null;
    case 'tasks':
      return taskProject
        ? { label: `New task in ${taskProject.name}`, run: () => openTaskSheet(taskProject.path) }
        : null;
    case 'chats':
      return chatEnabled ? { label: 'New chat', run: () => void newHomeChat() } : null;
    case 'automations':
      return { label: 'New automation', run: () => openAutomationSheet() };
  }
}

/** The project of what is on screen, else the one a task was last made in; never one out of reach. */
function useNewTaskProject(): { name: string; path: string } | null {
  const projects = useAppStore((s) => s.projects);
  const tasks = useAppStore((s) => s.taskCacheByProject);
  const onScreenPath = useAppStore((s) =>
    s.selection.kind === 'chat' || s.selection.kind === 'app-settings' ? null : s.activeProjectPath,
  );
  const machines = useMachineStore((s) => s.machines);
  const reachable = (path: string) => {
    const host = machineHostOf(path);
    return (
      !host ||
      !unavailable(
        machines.find((m) => m.host === host),
        Date.now(),
      )
    );
  };
  const candidates = projects.filter((p) => reachable(p.path));
  const here = candidates.find((p) => p.path === onScreenPath);
  if (here) return here;
  const newest = (path: string) => Math.max(0, ...(tasks[path] ?? []).map((t) => Date.parse(t.createdAt) || 0));
  return [...candidates].sort((a, b) => newest(b.path) - newest(a.path))[0] ?? null;
}
