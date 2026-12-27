import { Component, useCallback, useEffect, useState, type ErrorInfo, type ReactNode } from 'react';
import { useIPCListeners } from './hooks/useIPCListeners';
import { usePaletteShortcut } from './hooks/usePaletteShortcut';
import { useTerminalShortcuts } from './components/terminal/terminalShortcuts';
import { useHistoryShortcuts } from './components/HistoryArrows';
import { useAppStore, namesCard, restoredSelection, selectIsCloning } from './stores/appStore';
import { machineHostOf } from './stores/machineStore';
import { useProjectStore } from './stores/projectStore';
import { useExperimentalStore } from './stores/experimentalStore';
import { TitleBar } from './components/TitleBarReact';
import { Sidebar } from './components/SidebarReact';
import { MainView } from './components/MainView';
import { ToastContainer } from './components/ui/ToastContainer';
import { AddProjectDialog, type AddProjectResult, type AddProjectStep } from './components/dialogs/AddProjectDialog';
import { ADD_PROJECT_EVENT, type AddProjectRequest } from './components/projectSources';
import { InitGitRepoDialog } from './components/dialogs/InitGitRepoDialog';
import { WhatsNewDialog } from './components/dialogs/WhatsNewDialog';
import { HelpDialog } from './components/dialogs/HelpDialog';
import { AboutDialog } from './components/dialogs/AboutDialog';
import { StopAllDialog } from './components/dialogs/StopAllDialog';
import { MissingWorktreeDialog } from './components/dialogs/MissingWorktreeDialog';
import { ConfirmPrompts } from './components/dialogs/ConfirmDialog';
import { MachineSheet } from './components/machines/MachineSheet';
import { AutomationSheetHost } from './components/automations/AutomationSheet';
import { HookConfigDialog } from './components/dialogs/HookConfigDialog';
import { GlobalRunHookDialog } from './components/dialogs/GlobalRunHookDialog';
import { CommandPalette } from './components/CommandPalette';
import { openProjectPage } from './components/navigation';
import { installCaptureNavigator } from './capture/navigator';
import { hydrateTerminalFont } from './components/terminal/terminalReact';
import { listenForZoom } from './components/zoom';
import { reconnectOrphanedSessions } from './components/terminal/terminalActions';
import { reconnectChatSessions } from './components/chat/chatActions';
import { hydrateNotificationSettings } from './utils/notifications';
import { installCardSync } from './components/terminal/cardState';
import { listenForAvailableUpdate, listenForUpdateStatus } from './components/updateStatus';
import { ISSUES_URL } from './constants/links';
import { listenForReattach } from './components/terminal/reattach';
import { installVisitTracker } from './services/visitTracker';
import { onResync } from './services/serverResync';
import { installCliPanelListener } from './services/cliPanelListener';
import { installCliTagListener } from './services/cliTagListener';
import { installCliTerminalListener } from './services/cliTerminalListener';
import { installCliAskListener } from './services/cliAskListener';
import { listenForDecisions } from './services/decisions';
import { installHookStatusListener } from './services/hookStatusListener';
import { useUIStore, hydrateUIPreferences } from './stores/uiStore';
import { hydrateShortcuts } from './stores/shortcutStore';
import log from 'electron-log/renderer';
import logomarkUrl from './assets/ouijit-logomark.svg?url';
import { launched, useLaunchStore, type LaunchState } from './stores/launchStore';
import type { OuidFailure } from './types';

const appLog = log.scope('app');

/**
 * What was on screen when the renderer last ran. A terminal that did not
 * survive, or a project since removed, leaves nothing selected.
 */

class ViewErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    appLog.error('view render crashed', {
      error: error.message,
      stack: error.stack,
      componentStack: info.componentStack,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="text-center w-full max-w-[28rem]">
            <div className="text-sm text-error font-mono mb-2">View crashed</div>
            <div className="text-xs text-ink/50 font-mono break-words">{this.state.error.message}</div>
            <button
              className="mt-4 px-3 py-1.5 text-xs bg-ink/10 rounded border border-ink/20 text-ink/70 hover:bg-ink/20"
              onClick={() => this.setState({ error: null })}
            >
              Retry
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Quoted: Vite inlines a small asset as a data: URL, which unquoted breaks url().
const LOGOMARK_MASK = `url(${JSON.stringify(logomarkUrl)})`;
const LOADER_AFTER_MS = 150;
const DOT_CYCLE_MS = 1300;
const DOT_STAGGER_MS = 180;

/**
 * What the window shows while launching, whatever the phase; it asks nothing of
 * ouid. It is mounted afresh as the phase changes, so its delay and its dots'
 * phase go by the window's clock rather than by the mount.
 */
export function Launching() {
  const [shown, setShown] = useState(() => performance.now() >= LOADER_AFTER_MS);
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setShown(true), LOADER_AFTER_MS - performance.now());
    return () => clearTimeout(timer);
  }, [shown]);
  const failure = useLaunchStore((s) => s.failure);
  const into = performance.now() % DOT_CYCLE_MS;
  if (failure) return <OuidFailed failure={failure} />;
  return (
    <div className="h-screen flex items-center justify-center [-webkit-app-region:drag]">
      {shown && (
        <div role="status" aria-label="Starting Ouijit" className="launch-loader">
          <div className="launch-mark" style={{ maskImage: LOGOMARK_MASK, WebkitMaskImage: LOGOMARK_MASK }} />
          <div className="launch-dots">
            {[0, 1, 2, 3, 4].map((i) => (
              <b key={i} style={{ animationDelay: `${i * DOT_STAGGER_MS - into}ms` }} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function OuidFailed({ failure }: { failure: OuidFailure }) {
  return (
    <div className="h-screen flex items-center justify-center [-webkit-app-region:drag]">
      <div
        role="alert"
        className="flex flex-col items-center gap-2 max-w-md px-6 text-center select-text [-webkit-app-region:no-drag]"
      >
        {failure.reason === 'newer' ? (
          <>
            <p className="text-sm text-text-primary">
              Ouijit's background service is newer than this app ({failure.version.split('+')[0]})
            </p>
            <p className="text-xs text-text-secondary">Update Ouijit to use it.</p>
          </>
        ) : (
          <>
            <p className="text-sm text-text-primary">Ouijit's background service isn't answering</p>
            <p className="text-xs text-text-secondary">
              Update Ouijit, or restart your computer. If it still doesn't start, report an issue with the log at{' '}
              <span className="break-words">{failure.logPath}</span>.
            </p>
          </>
        )}
        <div className="flex gap-2 mt-2">
          <button type="button" className="btn-secondary btn-compact" onClick={() => void window.api.checkForUpdates()}>
            Check for Updates
          </button>
          {failure.reason === 'unanswered' && (
            <button
              type="button"
              className="btn-secondary btn-compact"
              onClick={() => void window.api.openExternal(ISSUES_URL)}
            >
              Report an Issue
            </button>
          )}
        </div>
      </div>
      <ToastContainer />
    </div>
  );
}

/** The window until ouid answers: nothing in `children` may ask anything of it before then. */
export function Launch({ children }: { children: ReactNode }) {
  const connecting = useLaunchStore((s) => s.phase === 'connecting');
  // Here rather than in the app, which never mounts while ouid fails, when an update may be the way out.
  useEffect(() => listenForAvailableUpdate(), []);
  useEffect(() => listenForUpdateStatus(), []);
  return connecting ? <Launching /> : children;
}

/** Each step's ms since the app process started, and each part of restoring's ms since restoring began. */
function logLaunch(times: LaunchState['times'], restoring: Record<string, number>): void {
  const since = (at: number | null | undefined) =>
    at == null || !times.processStartAt ? null : at - times.processStartAt;
  appLog.info('launched', {
    appReady: since(times.appReadyAt),
    ouidStarted: since(times.ouidStartAt),
    rendererStart: since(times.rendererStartAt),
    ouidConnected: since(times.connectedAt),
    restored: since(times.restoredAt),
    restoring,
  });
}

export function App() {
  useIPCListeners();
  usePaletteShortcut();
  useTerminalShortcuts();
  useHistoryShortcuts();

  const activeProjectPath = useAppStore((s) => s.activeProjectPath);
  const whatsNew = useAppStore((s) => s.whatsNew);
  const aboutVersion = useAppStore((s) => s.aboutVersion);
  const helpDialogOpen = useAppStore((s) => s.helpDialogOpen);
  const [addProject, setAddProject] = useState<{ step: AddProjectStep; host: string | null } | null>(null);
  const cloning = useAppStore(selectIsCloning);
  const [gitInitPath, setGitInitPath] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (activeProjectPath && !cloning) {
      useExperimentalStore.getState().loadFor(activeProjectPath);
    }
  }, [activeProjectPath, cloning]);

  // Prevent Electron drag/drop navigation
  useEffect(() => {
    const prevent = (e: Event) => e.preventDefault();
    document.addEventListener('dragover', prevent);
    document.addEventListener('drop', prevent);
    return () => {
      document.removeEventListener('dragover', prevent);
      document.removeEventListener('drop', prevent);
    };
  }, []);

  // Capture-mode IPC navigator (no-op in production builds)
  useEffect(() => {
    installCaptureNavigator();
  }, []);

  // Hydrate terminal-font cache from global settings before any terminal is constructed.
  useEffect(() => {
    hydrateTerminalFont();
  }, []);

  useEffect(() => listenForZoom(), []);

  // Hydrate the ready-audio toggle so notifyReady reads it without an async call.
  useEffect(() => {
    hydrateNotificationSettings();
  }, []);

  useEffect(() => listenForReattach(), []);

  useEffect(() => installVisitTracker(), []);

  useEffect(() => installCliPanelListener(), []);

  useEffect(() => installCliTagListener(), []);

  useEffect(() => installCliTerminalListener(), []);

  useEffect(() => installCliAskListener(), []);
  useEffect(() => listenForDecisions(), []);

  useEffect(() => installHookStatusListener(), []);

  // First-run marker — set so other surfaces can know whether the user has
  // launched before. The actual welcome UI lives inline in the empty main view.
  useEffect(() => {
    (async () => {
      const seen = await window.api.globalSettings.get('hasSeenWelcome');
      if (seen) return;
      await window.api.globalSettings.set('hasSeenWelcome', '1');
    })();
  }, []);

  useEffect(() => {
    const began = Date.now();
    const restoring: Record<string, number> = {};
    const timed = <T,>(part: string, work: Promise<T>) => work.finally(() => (restoring[part] = Date.now() - began));
    const restore = async () => {
      const projects = await timed('projects', window.api.getProjects());
      useAppStore.getState().setProjects(projects);

      await Promise.all([
        timed('tasks', useAppStore.getState().loadHomeRecents()),
        timed('preferences', hydrateUIPreferences()),
        timed('shortcuts', hydrateShortcuts()),
      ]);
      const lastView = await window.api.globalSettings.get('lastActiveView');
      const shown = useAppStore.getState().selection;
      const showLastView = () => {
        const restored = restoredSelection(lastView, projects);
        if (restored && useAppStore.getState().selection === shown) useAppStore.getState().select(restored);
        useAppStore.setState({ awaitingLastView: !restored && namesCard(lastView) });
      };
      showLastView();
      setInitialized(true);
      const times = launched();

      // Terminals and chats come back onto a window already up, this computer's first, then each machine's over
      // its connection; until the last view's own card is back, the window stays where it opened.
      const here = (path: string) => !machineHostOf(path);
      await timed('terminals', reconnectOrphanedSessions(here));
      await timed('chats', reconnectChatSessions(here));
      showLastView();
      const there = (path: string) => !here(path);
      await timed(
        'machines',
        reconnectOrphanedSessions(there).then(() => reconnectChatSessions(there)),
      );
      showLastView();
      useAppStore.setState({ awaitingLastView: false });
      // Only now: before the cards are back, what this window shows would overwrite what ouid kept.
      installCardSync();
      logLaunch(times, restoring);
    };
    const attempt = (): Promise<void> =>
      restore().catch((error: unknown) => {
        appLog.warn('could not restore; trying again once ouid is back', { error: String(error) });
        useAppStore.setState({ awaitingLastView: false });
        const off = onResync(() => {
          off();
          return attempt();
        });
      });
    void attempt();
  }, []);

  const finalizeAddedProject = useCallback(async (addedPath: string) => {
    const projects = await window.api.refreshProjects();
    useAppStore.getState().setProjects(projects);
    if (projects.some((p) => p.path === addedPath)) await openProjectPage(addedPath, 'board');
  }, []);

  const addFolder = useCallback(
    async (addedPath: string) => {
      if (useAppStore.getState().projects.some((p) => p.path === addedPath)) {
        await openProjectPage(addedPath, 'board');
        return;
      }
      const addResult = await window.api.addProject(addedPath);
      if (addResult.success) {
        await finalizeAddedProject(addedPath);
      } else if (addResult.reason === 'not-a-git-repo') {
        // Recoverable dead-end: offer to `git init` the folder in place.
        setGitInitPath(addedPath);
      } else if (addResult.error) {
        useProjectStore.getState().addToast(addResult.error, 'error');
      }
    },
    [finalizeAddedProject],
  );

  const handleAddExisting = useCallback(async () => {
    const result = await window.api.showFolderPicker();
    if (!result.canceled && result.filePaths.length > 0) await addFolder(result.filePaths[0]);
  }, [addFolder]);

  const handleGitInitClose = useCallback(
    async (result: { initialized: boolean; initialCommit: boolean } | null) => {
      const folderPath = gitInitPath;
      setGitInitPath(null);
      if (!result?.initialized || !folderPath) return;
      const addResult = await window.api.addProject(folderPath);
      if (addResult.success) {
        await finalizeAddedProject(folderPath);
      } else if (addResult.error) {
        useProjectStore.getState().addToast(addResult.error, 'error');
      }
    },
    [gitInitPath, finalizeAddedProject],
  );

  const handleAddProject = useCallback(() => setAddProject({ step: 'choose', host: null }), []);

  const handleCloneSelect = useCallback((projectPath: string) => {
    useAppStore.getState().openPage(projectPath, 'board');
  }, []);

  const chooseProjectSource = useCallback(
    ({ kind, host }: AddProjectRequest) => {
      if (kind === 'add-existing' && !host) void handleAddExisting();
      else setAddProject({ step: kind === 'add-existing' ? 'browse' : kind, host });
    },
    [handleAddExisting],
  );

  useEffect(() => {
    const onAddProject = (e: Event) => chooseProjectSource((e as CustomEvent<AddProjectRequest>).detail);
    document.addEventListener(ADD_PROJECT_EVENT, onAddProject);
    return () => document.removeEventListener(ADD_PROJECT_EVENT, onAddProject);
  }, [chooseProjectSource]);

  const handleAddProjectClose = useCallback(
    async (result: AddProjectResult | null) => {
      setAddProject(null);
      if (!result) return;
      if (result.kind === 'add-existing') await handleAddExisting();
      else if (result.kind === 'add-path') await addFolder(result.projectPath);
      else if (result.kind === 'created') await finalizeAddedProject(result.projectPath);
      else handleCloneSelect(result.projectPath);
    },
    [handleAddExisting, addFolder, finalizeAddedProject, handleCloneSelect],
  );

  if (!initialized) return <Launching />;

  return (
    <div className="flex h-screen overflow-hidden">
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TitleBar />
        <main className="flex-1 min-h-0">
          <ViewErrorBoundary>
            <MainView />
          </ViewErrorBoundary>
        </main>
      </div>
      {/* After the title bar: Electron applies drag and no-drag regions in
          document order, and the title bar's drag region runs under the
          sidebar, so placed first it would swallow the sidebar's buttons. */}
      <Sidebar onAddProject={handleAddProject} onCloneSelect={handleCloneSelect} />
      <ToastContainer />
      {addProject && (
        <AddProjectDialog initialStep={addProject.step} initialHost={addProject.host} onClose={handleAddProjectClose} />
      )}
      {gitInitPath && <InitGitRepoDialog folderPath={gitInitPath} onClose={handleGitInitClose} />}
      {whatsNew && (
        <WhatsNewDialog
          version={whatsNew.version}
          notes={whatsNew.notes}
          onClose={() => useAppStore.getState().setWhatsNew(null)}
        />
      )}
      {helpDialogOpen && <HelpDialog onClose={() => useAppStore.getState().setHelpDialogOpen(false)} />}
      {aboutVersion && (
        <AboutDialog version={aboutVersion} onClose={() => useAppStore.getState().setAboutVersion(null)} />
      )}
      <GlobalRunHookDialog />
      <GlobalMissingWorktreeDialog />
      <GlobalEditorHookDialog />
      <MachineSheet />
      <AutomationSheetHost />
      <ConfirmPrompts />
      <CommandPalette />
      <StopAllDialog />
    </div>
  );
}

function GlobalEditorHookDialog() {
  const request = useUIStore((s) => s.editorHookQueue[0]);
  if (!request) return null;
  return (
    <HookConfigDialog
      key={request.id}
      projectPath={request.projectPath}
      hookType="editor"
      existingHook={request.existingHook}
      onClose={(hook) => useUIStore.getState().resolveEditorHook(request.id, hook)}
    />
  );
}

function GlobalMissingWorktreeDialog() {
  const request = useUIStore((s) => s.missingWorktreeQueue[0]);
  if (!request) return null;
  return (
    <MissingWorktreeDialog
      key={request.id}
      task={request.task}
      branchExists={request.branchExists}
      onClose={(action) => useUIStore.getState().resolveMissingWorktree(request.id, action)}
    />
  );
}
