import { useEffect } from 'react';
import { create } from 'zustand';
import type {
  HookType,
  ProjectHooks,
  SandboxBackendId,
  SandboxCliAccess,
  SandboxProviderId,
  SandboxProviderStatus,
  Script,
  ScriptHook,
  TaskStatus,
  TaskWithWorkspace,
} from '../types';
import {
  isSandboxCliAccess,
  isSandboxProviderId,
  defaultSandboxSettingKey,
  runnerSandboxSettingKey,
  sandboxCliAccessSettingKey,
} from '../types';
import { useAppStore } from './appStore';
import { reachable, useMachineStore } from './machineStore';
import { useProjectStore } from './projectStore';
import { loadCardChats } from './chatStore';
import { useWorktreeSettingsStore } from './worktreeSettingsStore';
import { taskOpeningKey, parseTaskOpening, type TaskOpening } from '../chat/preferences';
import { onResync } from '../services/serverResync';

export interface ProjectConfig {
  sandboxStatuses: SandboxProviderStatus[];
  /** The backends in `sandboxStatuses` that can run. */
  availableSandboxProviders: SandboxBackendId[];
  hooks: ProjectHooks;
  /** Where task terminals that run no hook, and Run and scripts from a terminal's + menu, run unless told otherwise. */
  defaultSandbox: SandboxProviderId;
  /** Where Run and scripts from a terminal's + menu go, when the last one run there was moved off the default. */
  runnerSandbox?: SandboxProviderId;
  sandboxCliAccess: SandboxCliAccess;
  taskOpening: TaskOpening;
}

interface ProjectDataState {
  configByProject: Record<string, ProjectConfig>;
  scriptsByProject: Record<string, Script[]>;
}

export const useProjectDataStore = create<ProjectDataState>()(() => ({
  configByProject: {},
  scriptsByProject: {},
}));

export function availableBackends(statuses: SandboxProviderStatus[]): SandboxBackendId[] {
  return statuses.filter((s) => s.available).map((s) => s.providerId);
}

const EMPTY_TASKS: TaskWithWorkspace[] = [];

function latestOnly() {
  const versions = new Map<string, number>();
  return {
    begin: (projectPath: string) => {
      const version = (versions.get(projectPath) ?? 0) + 1;
      versions.set(projectPath, version);
      return () => versions.get(projectPath) === version;
    },
    requested: () => [...versions.keys()],
  };
}

const taskLoads = latestOnly();
const configLoads = latestOnly();
const scriptLoads = latestOnly();
const inFlight = new Set<string>();

function setTasks(projectPath: string, tasks: TaskWithWorkspace[]): void {
  useAppStore.getState().updateProjectTaskCache(projectPath, tasks);
  if (useAppStore.getState().activeProjectPath === projectPath) useProjectStore.getState().pruneSelection(tasks);
}

export async function loadTasks(projectPath: string): Promise<void> {
  const isLatest = taskLoads.begin(projectPath);
  try {
    const tasks = await window.api.task.getAll(projectPath);
    if (isLatest()) setTasks(projectPath, tasks);
    void loadCardChats(projectPath);
  } catch (err) {
    if (!isLatest() || !reachable(projectPath, useMachineStore.getState().machines)) return;
    useProjectStore
      .getState()
      .addToast(`Failed to load tasks: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

export async function loadProjectConfig(projectPath: string): Promise<void> {
  const isLatest = configLoads.begin(projectPath);
  try {
    const [statuses, hooks, defaultSandbox, runnerSandbox, sandboxCliAccess, taskOpening] = await Promise.all([
      window.api.sandbox.status(projectPath),
      window.api.hooks.get(projectPath),
      window.api.globalSettings.get(defaultSandboxSettingKey(projectPath)),
      window.api.globalSettings.get(runnerSandboxSettingKey(projectPath)),
      window.api.globalSettings.get(sandboxCliAccessSettingKey(projectPath)),
      window.api.globalSettings.get(taskOpeningKey(projectPath)),
    ]);
    if (!isLatest()) return;
    setConfig(projectPath, {
      sandboxStatuses: statuses,
      availableSandboxProviders: availableBackends(statuses),
      hooks,
      defaultSandbox: isSandboxProviderId(defaultSandbox) ? defaultSandbox : 'none',
      runnerSandbox: isSandboxProviderId(runnerSandbox) ? runnerSandbox : undefined,
      sandboxCliAccess: isSandboxCliAccess(sandboxCliAccess) ? sandboxCliAccess : 'read',
      taskOpening: parseTaskOpening(taskOpening),
    });
  } catch {
    // Swallowed: with no config the cards render without sandbox and hook
    // affordances, and the next load fills them in.
  }
}

export async function loadScripts(projectPath: string): Promise<void> {
  const isLatest = scriptLoads.begin(projectPath);
  try {
    const scripts = await window.api.scripts.getAll(projectPath);
    if (isLatest()) setScripts(projectPath, scripts);
  } catch (err) {
    if (!reachable(projectPath, useMachineStore.getState().machines)) return;
    useProjectStore
      .getState()
      .addToast(`Failed to load scripts: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
}

function setScripts(projectPath: string, scripts: Script[]): void {
  useProjectDataStore.setState((s) => ({ scriptsByProject: { ...s.scriptsByProject, [projectPath]: scripts } }));
}

function setConfig(projectPath: string, config: ProjectConfig): void {
  useProjectDataStore.setState((s) => ({ configByProject: { ...s.configByProject, [projectPath]: config } }));
}

onResync(() =>
  Promise.all([
    ...configLoads.requested().map(loadProjectConfig),
    ...scriptLoads.requested().map(loadScripts),
    ...Object.keys(useWorktreeSettingsStore.getState().settingsByProject).map((path) =>
      useWorktreeSettingsStore.getState().loadFor(path),
    ),
  ]),
);

function patchConfig(projectPath: string, patch: (config: ProjectConfig) => Partial<ProjectConfig>): void {
  const config = useProjectDataStore.getState().configByProject[projectPath];
  if (config) setConfig(projectPath, { ...config, ...patch(config) });
}

export function refreshProjectData(projectPath: string, resource: string): void {
  const { configByProject, scriptsByProject } = useProjectDataStore.getState();
  if (resource === 'scripts') {
    if (scriptsByProject[projectPath]) void loadScripts(projectPath);
  } else if (
    resource === 'hooks' ||
    resource === 'sandbox' ||
    resource === 'sandbox-settings' ||
    resource === 'task-opening' ||
    resource === 'chat-hooks'
  ) {
    if (configByProject[projectPath]) void loadProjectConfig(projectPath);
  } else if (resource === 'worktree-settings') {
    const worktree = useWorktreeSettingsStore.getState();
    if (worktree.settingsByProject[projectPath]) void worktree.loadFor(projectPath);
  } else if (resource !== 'project-lenses' && resource !== 'lens-agent' && resource !== 'chat-settings') {
    void loadTasks(projectPath);
  }
}

export async function saveHook(projectPath: string, hook: ScriptHook): Promise<{ success: boolean }> {
  const result = await window.api.hooks.save(projectPath, hook);
  if (result.success) patchConfig(projectPath, (c) => ({ hooks: { ...c.hooks, [hook.type]: hook } }));
  return result;
}

export async function deleteHook(projectPath: string, hookType: HookType): Promise<void> {
  await window.api.hooks.delete(projectPath, hookType);
  patchConfig(projectPath, (c) => {
    const { [hookType]: _deleted, ...hooks } = c.hooks;
    return { hooks };
  });
}

export async function saveTaskOpening(projectPath: string, taskOpening: TaskOpening): Promise<boolean> {
  const { success } = await window.api.globalSettings.set(taskOpeningKey(projectPath), JSON.stringify(taskOpening));
  if (success) patchConfig(projectPath, () => ({ taskOpening }));
  return success;
}

/** Loaded first when nothing has, so a project never opened still gets its own. */
export async function projectTaskOpening(projectPath: string): Promise<TaskOpening> {
  if (!getProjectConfig(projectPath)) await loadProjectConfig(projectPath);
  return getProjectConfig(projectPath)?.taskOpening ?? parseTaskOpening(null);
}

/** Loads the project's config first when nothing has, so a project never opened still gets its own default. */
export async function projectDefaultSandbox(projectPath: string): Promise<SandboxProviderId> {
  if (!getProjectConfig(projectPath)) await loadProjectConfig(projectPath);
  return getProjectConfig(projectPath)?.defaultSandbox ?? 'none';
}

export async function setDefaultSandbox(projectPath: string, sandbox: SandboxProviderId): Promise<void> {
  const { success } = await window.api.globalSettings.set(defaultSandboxSettingKey(projectPath), sandbox);
  if (success) patchConfig(projectPath, () => ({ defaultSandbox: sandbox }));
}

export function runnerPlace(config: ProjectConfig | undefined): SandboxProviderId {
  return config?.runnerSandbox ?? config?.defaultSandbox ?? 'none';
}

/** Choosing the project default stores nothing, so the runner follows the default when it changes. */
export async function setRunnerSandbox(projectPath: string, sandbox: SandboxProviderId): Promise<void> {
  const config = getProjectConfig(projectPath);
  const chosen = sandbox === config?.defaultSandbox ? undefined : sandbox;
  const { success } = await window.api.globalSettings.set(runnerSandboxSettingKey(projectPath), chosen ?? '');
  if (success) patchConfig(projectPath, () => ({ runnerSandbox: chosen }));
}

export async function setSandboxCliAccess(projectPath: string, access: SandboxCliAccess): Promise<void> {
  const { success } = await window.api.globalSettings.set(sandboxCliAccessSettingKey(projectPath), access);
  if (success) patchConfig(projectPath, () => ({ sandboxCliAccess: access }));
}

export async function saveScript(projectPath: string, script: Script): Promise<Script | null> {
  const result = await window.api.scripts.save(projectPath, script).catch((): null => null);
  if (!result?.success || !result.script) {
    useProjectStore.getState().addToast('Failed to save script', 'error');
    return null;
  }
  void loadScripts(projectPath);
  return result.script;
}

export async function reorderScripts(projectPath: string, reordered: Script[]): Promise<void> {
  setScripts(projectPath, reordered);
  await window.api.scripts.reorder(
    projectPath,
    reordered.map((s) => s.id),
  );
  void loadScripts(projectPath);
}

let moveCounter = 0;

export async function moveTask(
  projectPath: string,
  taskNumber: number,
  newStatus: TaskStatus,
  targetIndex: number,
): Promise<void> {
  const prev = useAppStore.getState().taskCacheByProject[projectPath] ?? EMPTY_TASKS;
  const moveVersion = ++moveCounter;
  const task = prev.find((t) => t.taskNumber === taskNumber);
  if (!task) return;
  const updated = prev.filter((t) => t.taskNumber !== taskNumber);
  const statusTasks = updated.filter((t) => t.status === newStatus);
  const otherTasks = updated.filter((t) => t.status !== newStatus);
  statusTasks.splice(targetIndex, 0, { ...task, status: newStatus });
  setTasks(projectPath, [...otherTasks, ...statusTasks.map((t, i) => ({ ...t, order: i }))]);

  const rollbackOrReload = () => {
    if (moveCounter === moveVersion) setTasks(projectPath, prev);
    else void loadTasks(projectPath);
    useProjectStore.getState().addToast('Failed to move task', 'error');
  };

  try {
    const result = await window.api.task.reorder(projectPath, taskNumber, newStatus, targetIndex);
    if (!result.success) rollbackOrReload();
    else if (moveCounter !== moveVersion) void loadTasks(projectPath);
  } catch {
    rollbackOrReload();
  }
}

/** Load-once, kept current afterwards by the writers above and `refreshProjectData`. */
function useLoadOnce(projectPath: string, kind: string, loaded: boolean, load: (path: string) => Promise<void>) {
  useEffect(() => {
    if (!projectPath || loaded) return;
    const key = `${kind}\0${projectPath}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    void load(projectPath).finally(() => inFlight.delete(key));
  }, [projectPath, kind, loaded, load]);
}

export function useProjectTasks(projectPath: string): TaskWithWorkspace[] {
  const tasks = useAppStore((s) => s.taskCacheByProject[projectPath]);
  useLoadOnce(projectPath, 'tasks', tasks !== undefined, loadTasks);
  return tasks ?? EMPTY_TASKS;
}

export function useProjectTask(projectPath: string, taskNumber: number | null): TaskWithWorkspace | undefined {
  const tasks = useProjectTasks(taskNumber == null ? '' : projectPath);
  return taskNumber == null ? undefined : tasks.find((t) => t.taskNumber === taskNumber);
}

/** Undefined until the project's config has loaded. */
export function useProjectConfig(projectPath: string): ProjectConfig | undefined {
  const config = useProjectDataStore((s) => s.configByProject[projectPath]);
  useLoadOnce(projectPath, 'config', config !== undefined, loadProjectConfig);
  return config;
}

/** Undefined until the project's scripts have loaded. */
export function useProjectScripts(projectPath: string): Script[] | undefined {
  const scripts = useProjectDataStore((s) => s.scriptsByProject[projectPath]);
  useLoadOnce(projectPath, 'scripts', scripts !== undefined, loadScripts);
  return scripts;
}

export function getProjectTasks(projectPath: string): TaskWithWorkspace[] {
  return useAppStore.getState().taskCacheByProject[projectPath] ?? EMPTY_TASKS;
}

export function getProjectConfig(projectPath: string): ProjectConfig | undefined {
  return useProjectDataStore.getState().configByProject[projectPath];
}
