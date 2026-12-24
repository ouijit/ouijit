import { useEffect } from 'react';
import { useAppStore, selectIsCloning, type Selection } from '../stores/appStore';
import { useHomeChatStore } from '../stores/homeChatStore';
import { useProjectStore } from '../stores/projectStore';
import { stackMembers, useTerminalStore } from '../stores/terminalStore';
import { useCanvasStore, persistCanvas, selectedNodeId } from '../stores/canvasStore';
import { useProjectFlags } from '../stores/experimentalStore';
import { useAnalysisStore } from '../stores/analysisStore';
import { loadProjectConfig, loadScripts } from '../stores/projectDataStore';
import { TerminalCardStack } from './terminal/TerminalCardStack';
import { TerminalCanvas } from './canvas/TerminalCanvas';
import { KanbanBoard } from './kanban/KanbanBoard';
import { PullRequestsPanel } from './github/PullRequestsPanel';
import { AnalysisPanel } from './analysis/AnalysisPanel';
import { StandaloneComposerSheet } from './kanban/StandaloneComposerSheet';
import { SettingsView } from './settings/SettingsView';
import { HomeChatView } from './chat/HomeChatView';
import { AutomationPage } from './automations/AutomationPage';
import { AutomationRun } from './automations/AutomationRun';
import { CloningProjectView } from './CloningProjectView';
import { ProjectSourceList, openAddProject } from './projectSources';
import { RecentTasksPanel } from './RecentTasksPanel';
import { openProjectPage, openShell } from './navigation';
import { showAdjacentTask } from './sidebar/adjacentTask';
import { usePanelStore } from '../stores/panelStore';
import { useShortcutText } from '../stores/shortcutStore';
import { useShortcuts } from '../hooks/useShortcuts';
import { openTaskComposer } from '../utils/openTaskComposer';
import { useComposerStore } from '../stores/composerStore';
import { useTerminalView, useViewKeys } from './terminal/terminalShortcuts';
import { openTerminalIn, useFrontTask, useOnCanvas } from './terminal/frontTask';
import { terminalInstances } from './terminal/terminalRegistry';
import { detectPullRequestsForProject } from '../services/githubTaskActions';

const PROJECT_REFRESH_INTERVAL = 30000;

function selectCanvasNode(projectPath: string, ptyId: string): void {
  const canvas = useCanvasStore.getState().canvasByProject[projectPath];
  if (canvas) {
    const nodes = canvas.nodes.map((n) => ({ ...n, selected: n.id === ptyId }));
    useCanvasStore.getState().loadCanvas(projectPath, { ...canvas, nodes });
  }
  const instance = terminalInstances.get(ptyId);
  if (instance) requestAnimationFrame(() => instance.focus());
}

/** PR detection and analysis for the project on screen, paused while the window is hidden. */
function useProjectRefresh(projectPath: string | null, github: boolean, analysis: boolean): void {
  useEffect(() => {
    if (!projectPath) return;
    loadProjectConfig(projectPath);
    loadScripts(projectPath);
  }, [projectPath]);

  useEffect(() => {
    if (!projectPath) return;
    let interval: ReturnType<typeof setInterval> | null = null;
    const refresh = () => {
      if (github) void detectPullRequestsForProject(projectPath);
      if (analysis) void useAnalysisStore.getState().refresh(projectPath);
    };
    const start = () => {
      if (interval != null || document.hidden) return;
      // Catches a pull request opened while the window was hidden; the service
      // rate-limits, so an alt-tab back costs nothing.
      refresh();
      interval = setInterval(refresh, PROJECT_REFRESH_INTERVAL);
    };
    const stop = () => {
      if (interval != null) clearInterval(interval);
      interval = null;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
    };
  }, [projectPath, github, analysis]);
}

/** The terminal, project page or empty state the sidebar has picked. */
export function MainView() {
  const selection = useAppStore((s) => s.selection);
  const projectPath = useAppStore((s) => s.activeProjectPath);
  const cloning = useAppStore(selectIsCloning);
  const terminalLayout = useProjectStore((s) => s.terminalLayout);
  const frontTask = useFrontTask();
  const sheetProject = useComposerStore((s) => s.sheetProjectPath) ?? (cloning ? null : projectPath);
  const flags = useProjectFlags(cloning ? null : projectPath);
  const stack = selection.kind === 'terminal' ? selection.stack : '';
  const onCanvas = useOnCanvas();

  useProjectRefresh(cloning ? null : projectPath, flags.github, flags.analysis);

  // The canvas keeps its own selection, so the shortcuts act on that there.
  useTerminalView({
    stack,
    openTerminal: () => openTerminalIn(frontTask),
    activeTerminal: onCanvas && projectPath ? () => selectedNodeId(useCanvasStore.getState(), projectPath) : undefined,
    select: onCanvas && projectPath ? (ptyId) => selectCanvasNode(projectPath, ptyId) : undefined,
    onScreen: () =>
      onCanvas && projectPath
        ? (useTerminalStore.getState().terminalsByProject[projectPath] ?? [])
        : stackMembers(useTerminalStore.getState(), stack),
  });

  useShortcuts({
    'new-task': () => {
      if (!projectPath || cloning) return false;
      openTaskComposer();
    },
    board: () => {
      if (!projectPath || cloning) return false;
      void openProjectPage(projectPath, 'board');
    },
    'pull-requests': () => {
      if (!projectPath || !flags.github) return false;
      usePanelStore.getState().setListView('pulls');
      void openProjectPage(projectPath, 'pull-requests');
    },
    settings: () => useAppStore.getState().select({ kind: 'app-settings' }),
    'next-task': () => showAdjacentTask(1),
    'previous-task': () => showAdjacentTask(-1),
    'new-project-terminal': () => {
      if (cloning) return false;
      void Promise.resolve(projectPath ?? window.api.homePath()).then((path) => openShell(path));
    },
  });

  useViewKeys({
    l: () => flags.canvas && useProjectStore.getState().toggleTerminalLayout(),
    g: (e) => {
      if (!projectPath || !onCanvas) return false;
      if (e.shiftKey) useCanvasStore.getState().ungroupSelected(projectPath);
      else useCanvasStore.getState().groupSelected(projectPath);
      persistCanvas(projectPath);
    },
  });

  // Turning a flag off must not leave the user on a page whose way in has just disappeared.
  useEffect(() => {
    if (!flags.canvas && terminalLayout === 'canvas') useProjectStore.getState().setTerminalLayout('stack');
  }, [flags.canvas, terminalLayout]);
  const page = selection.kind === 'page' ? selection.page : null;
  useEffect(() => {
    if (!projectPath || cloning) return;
    if ((page === 'pull-requests' && !flags.tracker) || (page === 'analysis' && !flags.analysis)) {
      useAppStore.getState().openPage(projectPath, 'board');
    }
  }, [projectPath, cloning, page, flags.tracker, flags.analysis]);

  return (
    <div className="h-full">
      {cloning ? (
        <CloningProjectView />
      ) : (
        <Selected selection={selection} projectPath={projectPath} onCanvas={onCanvas} />
      )}
      {sheetProject && <StandaloneComposerSheet projectPath={sheetProject} />}
    </div>
  );
}

function Selected({
  selection,
  projectPath,
  onCanvas,
}: {
  selection: Selection;
  projectPath: string | null;
  onCanvas: boolean;
}) {
  const chatEnabled = useHomeChatStore((s) => s.enabled);
  if (selection.kind === 'app-settings') return <SettingsView projectPath={null} />;
  if (selection.kind === 'chat' && chatEnabled) {
    return <HomeChatView />;
  }
  if (selection.kind === 'automation') {
    return (
      <div
        className="h-full [transition:margin-left_var(--sidebar-slide)]"
        style={{ marginLeft: 'var(--sidebar-offset, 0px)' }}
      >
        {selection.run ? (
          <AutomationRun key={selection.run} folder={selection.folder} runId={selection.run} />
        ) : (
          <AutomationPage key={selection.folder} folder={selection.folder} />
        )}
      </div>
    );
  }
  if (selection.kind === 'terminal') {
    return onCanvas && projectPath ? (
      <TerminalCanvas projectPath={projectPath} />
    ) : (
      <TerminalCardStack stack={selection.stack} />
    );
  }
  if (selection.kind === 'page' && projectPath) {
    switch (selection.page) {
      case 'board':
        return (
          <KanbanBoard
            projectPath={projectPath}
            onTerminalOpened={() => useAppStore.getState().showProjectTerminals(projectPath)}
          />
        );
      case 'settings':
        return <SettingsView projectPath={projectPath} />;
      case 'pull-requests':
        return <PullRequestsPanel projectPath={projectPath} />;
      case 'analysis':
        return <AnalysisPanel projectPath={projectPath} />;
    }
  }
  return <NothingSelected />;
}

function NothingSelected() {
  const projects = useAppStore((s) => s.projects);
  const homeRecents = useAppStore((s) => s.homeRecents);
  const awaitingLastView = useAppStore((s) => s.awaitingLastView);
  const newTerminalKey = useShortcutText('new-terminal');
  if (awaitingLastView) return null;
  const noProjects = projects.length === 0;
  const noRecents = !noProjects && homeRecents !== null && homeRecents.length === 0;

  return (
    <div
      className="fixed top-[var(--content-top)] right-4 bottom-4 z-[100] overflow-visible"
      style={{
        left: 'calc(var(--sidebar-offset, 0px) + 16px)',
        transition: 'left var(--sidebar-slide), right var(--sidebar-slide), top var(--sidebar-slide)',
      }}
    >
      {noProjects ? (
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden p-6">
          <div className="w-full max-w-[36rem]">
            <ProjectSourceList title="Start a project" onChoose={(kind) => openAddProject(kind)} />
          </div>
        </div>
      ) : noRecents ? (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-text-tertiary rounded-[14px] border border-dashed border-ink/10"
          style={{ background: 'var(--color-terminal-bg)' }}
        >
          <div className="text-sm">No tasks yet.</div>
          {newTerminalKey && (
            <div className="flex items-center gap-2 text-xs">
              <span className="font-mono text-[13px]">{newTerminalKey}</span>
              <span>to open a terminal</span>
            </div>
          )}
        </div>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden p-6">
          <div className="w-full max-w-[36rem] flex flex-col gap-3 max-h-full min-h-0">
            <RecentTasksPanel projects={projects} />
          </div>
        </div>
      )}
    </div>
  );
}
