import { useAutomationStore } from './automationStore';
import { create } from 'zustand';
import type { CloneJob, Project, TaskWithWorkspace } from '../types';
import type { HealthStatus } from '../healthCheck';
import { machineHostOf } from './machineStore';
import { stackFrom, stackMembers, stackOf, unitsOf, useTerminalStore } from './terminalStore';
import { onResync } from '../services/serverResync';

export interface HomeRecentTask extends TaskWithWorkspace {
  project: Project;
}

const MAX_HOME_RECENTS = 8;

export type ProjectPage = 'board' | 'settings' | 'pull-requests' | 'analysis';

/** What the main area shows. */
export type Selection =
  | { kind: 'terminal'; stack: string; projectPath: string }
  | { kind: 'page'; projectPath: string; page: ProjectPage }
  | { kind: 'chat' }
  /** An automation's page by its folder, or with `run` one of its runs' transcript. */
  | { kind: 'automation'; folder: string; run: string | null }
  | { kind: 'app-settings' }
  | { kind: 'none' };

/** What a project goes back to when it is opened again. */
export type ProjectView =
  | Extract<Selection, { kind: 'terminal' }>
  | { kind: 'page'; projectPath: string; page: 'board' };

/**
 * `unit`'s stack joined to the one `selection` shows, when that is the same
 * project's: what you make there joins what you are looking at. Otherwise
 * `unit` alone, as a stack never spans two projects.
 */
export function joinStack(selection: Selection, projectPath: string, unit: string): string {
  if (selection.kind !== 'terminal' || selection.projectPath !== projectPath) return unit;
  return stackFrom([...unitsOf(selection.stack), unit]);
}

export function isSettings(selection: Selection): boolean {
  return selection.kind === 'app-settings' || (selection.kind === 'page' && selection.page === 'settings');
}

function isProjectView(selection: Selection): selection is ProjectView {
  return selection.kind === 'terminal' || (selection.kind === 'page' && selection.page === 'board');
}

interface AppStoreState {
  selection: Selection;
  /** The registered project, or clone, whose terminal or page is on screen. */
  activeProjectPath: string | null;
  activeProjectData: Project | null;
  fullscreen: boolean;
  platform: 'darwin' | 'other';
  projects: Project[];
  /** Clones in flight, standing in for the projects they will become. */
  cloneJobs: CloneJob[];
  whatsNew: { version: string; notes: string } | null;
  /** Version shown by the About dialog; null while it is closed. */
  aboutVersion: string | null;
  helpDialogOpen: boolean;
  /**
   * How many composer sheets are open. The board reads this to leave Escape
   * alone while a sheet owns it, the same way it does for the hook and
   * worktree dialogs.
   *
   * A count, not a flag: the column composer, the standalone sheet and any
   * card can each open one and unmount independently, so a background
   * `loadTasks` remounting a card would clear a boolean under an open sheet.
   */
  composerSheetCount: number;
  /**
   * Session-only onboarding panel state, kept here rather than in
   * OnboardingPanel so "Hide for now" and the stuck state survive the kanban
   * being toggled off and back on.
   */
  onboardingSoftDismissed: boolean;
  onboardingStuckLatched: boolean;
  health: HealthStatus | null;
  homeRecents: HomeRecentTask[] | null;
  /** Every project's tasks, by path. Read through `projectDataStore`. */
  taskCacheByProject: Record<string, TaskWithWorkspace[]>;
  /** Each project's last board or terminal stack. */
  viewByProject: Record<string, ProjectView>;
  /** What was on screen when settings opened, for leaving them. */
  beforeSettings: Selection | null;
  /** Launch is still bringing back the card the last session ended on, so nothing stands in for it. */
  awaitingLastView: boolean;
}

interface AppStoreActions {
  setProjects: (projects: Project[]) => void;
  /** With `from`, a path on one machine, only that machine's clones are replaced. */
  setCloneJobs: (jobs: CloneJob[], from?: string) => void;
  setFullscreen: (fullscreen: boolean) => void;
  setWhatsNew: (info: { version: string; notes: string } | null) => void;
  setAboutVersion: (version: string | null) => void;
  setHelpDialogOpen: (open: boolean) => void;
  /** Must be paired with `closeComposerSheet` when the sheet unmounts. */
  openComposerSheet: () => void;
  closeComposerSheet: () => void;
  setOnboardingSoftDismissed: (value: boolean) => void;
  setOnboardingStuckLatched: (value: boolean) => void;
  setHealth: (status: HealthStatus | null) => void;
  select: (selection: Selection) => void;
  /**
   * Brings a terminal to the front and shows `stack`, else the stack on screen
   * when the terminal is in it, else its own. False if it is not registered.
   */
  showTerminal: (ptyId: string, stack?: string) => boolean;
  /** Shows the project's most recently used terminal, or its board when it has none. */
  showProjectTerminals: (projectPath: string) => void;
  openPage: (projectPath: string, page: ProjectPage) => void;
  /** Back to what settings were opened over, while it still exists. */
  leaveSettings: () => void;
  /** The project's last board or terminal stack, while that stack still has terminals. */
  projectView: (projectPath: string) => ProjectView | null;
  rememberViews: (views: ProjectView[]) => void;
  loadHomeRecents: () => Promise<void>;
  /** Update one project's slice of the task cache; re-derives `homeRecents`. */
  updateProjectTaskCache: (projectPath: string, tasks: TaskWithWorkspace[]) => void;
}

function deriveHomeRecents(projects: Project[], cache: Record<string, TaskWithWorkspace[]>): HomeRecentTask[] {
  const projectByPath = new Map(projects.map((p) => [p.path, p]));
  const all: HomeRecentTask[] = [];
  for (const [path, tasks] of Object.entries(cache)) {
    const project = projectByPath.get(path);
    if (!project) continue;
    for (const t of tasks) all.push({ ...t, project });
  }
  return all
    .filter((t) => t.status !== 'done')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_HOME_RECENTS);
}

type AppStore = AppStoreState & AppStoreActions;

function selectionPath(selection: Selection): string | null {
  if (selection.kind === 'automation') {
    return useAutomationStore.getState().automations.find((a) => a.folder === selection.folder)?.project ?? null;
  }
  return selection.kind === 'terminal' || selection.kind === 'page' ? selection.projectPath : null;
}

/** A clone has no project row yet, so one is stood up from its job. */
function projectAt(state: Pick<AppStoreState, 'projects' | 'cloneJobs'>, path: string | null): Project | null {
  if (!path) return null;
  const project = state.projects.find((p) => p.path === path);
  if (project) return project;
  const job = state.cloneJobs.find((entry) => entry.projectPath === path);
  return job ? { name: job.name, path } : null;
}

function persistSelection(selection: Selection): void {
  const view =
    selection.kind === 'terminal'
      ? {
          type: 'terminal',
          ptyId: stackMembers(useTerminalStore.getState(), selection.stack)[0],
          stack: selection.stack,
        }
      : selection.kind === 'page'
        ? { type: 'page', path: selection.projectPath, page: selection.page }
        : selection.kind === 'chat'
          ? { type: 'chat' }
          : selection.kind === 'automation'
            ? { type: 'automation', folder: selection.folder }
            : { type: selection.kind };
  void window.api.globalSettings.set('lastActiveView', JSON.stringify(view));
}

/** Whether the saved view is a card, which comes back only once its terminal or chat does. */
export function namesCard(saved: string | undefined): boolean {
  try {
    return JSON.parse(saved ?? '').type === 'terminal';
  } catch {
    return false;
  }
}

/** The view `persistSelection` saved, if what it shows is still there. */
export function restoredSelection(saved: string | undefined, projects: Project[]): Selection | null {
  let view: { type?: string; ptyId?: string; stack?: string; path?: string; page?: string; folder?: string };
  try {
    view = JSON.parse(saved ?? '');
  } catch {
    return null;
  }
  if (view.type === 'terminal') {
    const terminals = useTerminalStore.getState();
    const [front] = view.stack ? stackMembers(terminals, view.stack) : [];
    const display = terminals.displayStates[front ?? view.ptyId ?? ''];
    if (!display) return null;
    return { kind: 'terminal', stack: front ? view.stack! : stackOf(display), projectPath: display.projectPath };
  }
  if (view.type === 'app-settings') return { kind: 'app-settings' };
  if (view.type === 'automation' && view.folder) return { kind: 'automation', folder: view.folder, run: null };
  if (view.type === 'chat') return view.page === 'settings' ? { kind: 'app-settings' } : { kind: 'chat' };
  const path = view.path;
  if (!path || !projects.some((p) => p.path === path)) return null;
  const pages = ['board', 'settings', 'pull-requests', 'analysis'] as const;
  const page = pages.find((p) => p === view.page) ?? 'board';
  return { kind: 'page', projectPath: path, page };
}

/**
 * The clone standing in for the active project, when the project is not real
 * yet. The job object is replaced on every progress line, so anything that
 * only needs to know a clone is there should subscribe to `selectIsCloning`
 * instead of re-rendering with it.
 */
export function selectActiveClone(s: AppStoreState): CloneJob | undefined {
  return s.activeProjectPath ? s.cloneJobs.find((job) => job.projectPath === s.activeProjectPath) : undefined;
}

export function selectIsCloning(s: AppStoreState): boolean {
  return selectActiveClone(s) !== undefined;
}

/** The column composer only exists while the board is up. */
export function selectBoardOnScreen(s: AppStoreState): boolean {
  return s.selection.kind === 'page' && s.selection.page === 'board';
}

export function selectCloneJob(projectPath: string) {
  return (s: AppStoreState): CloneJob | undefined => s.cloneJobs.find((job) => job.projectPath === projectPath);
}

export const useAppStore = create<AppStore>()((set, get) => ({
  selection: { kind: 'none' },
  awaitingLastView: false,
  activeProjectPath: null,
  activeProjectData: null,
  fullscreen: false,
  platform: navigator.platform.toLowerCase().includes('mac') ? 'darwin' : 'other',
  projects: [],
  cloneJobs: [],
  whatsNew: null,
  aboutVersion: null,
  helpDialogOpen: false,
  composerSheetCount: 0,
  onboardingSoftDismissed: false,
  onboardingStuckLatched: false,
  health: null,
  homeRecents: null,
  taskCacheByProject: {},
  viewByProject: {},
  beforeSettings: null,

  setProjects: (projects) => {
    const activeProjectData = projectAt({ projects, cloneJobs: get().cloneJobs }, get().activeProjectPath);
    set({ projects, activeProjectData, activeProjectPath: activeProjectData?.path ?? null });
  },
  setCloneJobs: (cloneJobs, from) =>
    set((s) => ({
      cloneJobs:
        from === undefined
          ? cloneJobs
          : [...s.cloneJobs.filter((job) => machineHostOf(job.projectPath) !== machineHostOf(from)), ...cloneJobs],
    })),

  setFullscreen: (fullscreen) => set({ fullscreen }),

  setWhatsNew: (info) => set({ whatsNew: info }),

  setAboutVersion: (version) => set({ aboutVersion: version }),

  setHelpDialogOpen: (open) => set({ helpDialogOpen: open }),

  openComposerSheet: () => set((s) => ({ composerSheetCount: s.composerSheetCount + 1 })),

  closeComposerSheet: () => set((s) => ({ composerSheetCount: Math.max(0, s.composerSheetCount - 1) })),

  setOnboardingSoftDismissed: (value) => set({ onboardingSoftDismissed: value }),

  setOnboardingStuckLatched: (value) => set({ onboardingStuckLatched: value }),

  setHealth: (status) => set({ health: status }),

  select: (selection) => {
    const activeProjectData = projectAt(get(), selectionPath(selection));
    const current = get().selection;
    set({
      selection,
      ...(isSettings(selection) && !isSettings(current) && { beforeSettings: current }),
      activeProjectData,
      activeProjectPath: activeProjectData?.path ?? null,
      ...(isProjectView(selection) && {
        viewByProject: { ...get().viewByProject, [selection.projectPath]: selection },
      }),
    });
    persistSelection(selection);
  },

  showTerminal: (ptyId, stack) => {
    const terminals = useTerminalStore.getState();
    const display = terminals.displayStates[ptyId];
    if (!display || !terminals.activate(ptyId)) return false;
    const current = get().selection;
    const keep = current.kind === 'terminal' && stackMembers(terminals, current.stack).includes(ptyId);
    const next = stack ?? (keep ? current.stack : stackOf(display));
    if (current.kind !== 'terminal' || current.stack !== next || current.projectPath !== display.projectPath) {
      get().select({ kind: 'terminal', stack: next, projectPath: display.projectPath });
    }
    return true;
  },

  showProjectTerminals: (projectPath) => {
    const { order, displayStates } = useTerminalStore.getState();
    const front = order.find((id) => displayStates[id]?.projectPath === projectPath);
    if (front) get().showTerminal(front);
    else get().openPage(projectPath, 'board');
  },

  openPage: (projectPath, page) => get().select({ kind: 'page', projectPath, page }),

  leaveSettings: () => {
    const { selection, beforeSettings } = get();
    const gone =
      !beforeSettings ||
      (beforeSettings.kind === 'terminal' &&
        stackMembers(useTerminalStore.getState(), beforeSettings.stack).length === 0);
    if (!gone) get().select(beforeSettings);
    else if (selection.kind === 'page') get().showProjectTerminals(selection.projectPath);
    else get().select({ kind: 'none' });
  },

  projectView: (projectPath) => {
    const view = get().viewByProject[projectPath];
    if (view?.kind === 'terminal' && stackMembers(useTerminalStore.getState(), view.stack).length === 0) return null;
    return view ?? null;
  },

  rememberViews: (views) =>
    set({ viewByProject: { ...get().viewByProject, ...Object.fromEntries(views.map((v) => [v.projectPath, v])) } }),

  loadHomeRecents: async () => {
    // A failed load leaves no entry rather than an empty one, which would read as a project with no tasks.
    const tasksOf = (path: string) => window.api.task.getAll(path).catch((): null => null);
    const projects = get().projects;
    // A machine's projects wait on its ssh connection, so they come in as it answers rather than hold up the rest.
    for (const project of projects.filter((p) => machineHostOf(p.path))) {
      void tasksOf(project.path).then((tasks) => tasks && get().updateProjectTaskCache(project.path, tasks));
    }
    const local = projects.filter((p) => !machineHostOf(p.path));
    const results = await Promise.all(
      local.map(async (project) => ({ path: project.path, tasks: await tasksOf(project.path) })),
    );
    const cache: Record<string, TaskWithWorkspace[]> = { ...get().taskCacheByProject };
    for (const { path, tasks } of results) if (tasks) cache[path] = tasks;
    set({ taskCacheByProject: cache, homeRecents: deriveHomeRecents(get().projects, cache) });
  },

  updateProjectTaskCache: (projectPath, tasks) => {
    const cache = { ...get().taskCacheByProject, [projectPath]: tasks };
    set({ taskCacheByProject: cache, homeRecents: deriveHomeRecents(get().projects, cache) });
  },
}));

// A stack empties when its last terminal closes. What takes its place is the
// project's next terminal, so closing a shell does not throw the user out of
// the project they were working in.
useTerminalStore.subscribe((terminals) => {
  const app = useAppStore.getState();
  const { selection } = app;
  if (selection.kind !== 'terminal' || stackMembers(terminals, selection.stack).length > 0) return;
  const next = terminals.order.find((id) => terminals.displayStates[id]?.projectPath === selection.projectPath);
  if (next) app.showTerminal(next);
  else if (app.activeProjectPath) app.openPage(app.activeProjectPath, 'board');
  else app.select({ kind: 'none' });
});

onResync(async () => {
  useAppStore.getState().setProjects(await window.api.getProjects());
  await useAppStore.getState().loadHomeRecents();
});
