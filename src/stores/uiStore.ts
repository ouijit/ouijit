import { create } from 'zustand';
import type { ScriptHook, TaskWithWorkspace } from '../types';
import { queuePrompt, settlePrompt, type Pending } from './promptQueue';

export const SIDEBAR_VIEWS = ['projects', 'inbox', 'machines', 'tags', 'tasks', 'chats', 'automations'] as const;
export type SidebarView = (typeof SIDEBAR_VIEWS)[number];

const LEGACY_VIEWS: Record<string, SidebarView> = { project: 'projects', tag: 'tags' };

function parseSidebarView(saved: string | null | undefined): SidebarView | undefined {
  if (!saved) return undefined;
  if ((SIDEBAR_VIEWS as readonly string[]).includes(saved)) return saved as SidebarView;
  return LEGACY_VIEWS[saved];
}

export type MissingWorktreeAction = 'recover' | null;

export interface MissingWorktreeInput {
  task: TaskWithWorkspace;
  branchExists: boolean;
}

export type MissingWorktreeRequest = MissingWorktreeInput & Pending<MissingWorktreeAction>;

export interface EditorHookInput {
  projectPath: string;
  /** The command that just failed, when the dialog is opened to correct it. */
  existingHook?: ScriptHook;
}

export type EditorHookRequest = EditorHookInput & Pending<ScriptHook | null>;

export interface ConfirmInput {
  title: string;
  lines: string[];
  confirmLabel: string;
  /** Return takes Cancel rather than the confirm, for a choice that should not be made by reflex. */
  cancelByDefault?: boolean;
}

export type ConfirmRequest = ConfirmInput & Pending<boolean>;

interface UIStoreState {
  /** The user's choice, persisted in global settings; null until they make one. Read it through `useSidebarShown`. */
  sidebarShown: boolean | null;
  /** Persisted in global settings. */
  sidebarWidth: number;
  /** Persisted in global settings. */
  sidebarView: SidebarView;
  /** Sidebar groups, by key, that are folded away. */
  collapsedGroups: Record<string, true>;
  gitDropdownVisible: boolean;
  /** Command palette (mod+K) visibility. Session-only. */
  paletteOpen: boolean;
  /** Opening several tasks at once can find more than one worktree missing. */
  missingWorktreeQueue: MissingWorktreeRequest[];
  /**
   * Registering an editor, asked for by whatever tried to open one. It lives
   * here because opening a task creates its worktree, which moves the card
   * that asked to another column and unmounts it mid-request.
   */
  editorHookQueue: EditorHookRequest[];
  confirmQueue: ConfirmRequest[];
  diffFileListCollapsed: boolean;
  diffFileListWidth: number;
  /** How much of a card the panel beside its terminal or chat takes, 0 to 1. Persisted in global settings. */
  panelSplit: number;
}

interface UIStoreActions {
  setSidebarShown: (shown: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setSidebarView: (view: SidebarView) => void;
  toggleGroupCollapsed: (key: string) => void;
  expandGroups: (keys: string[]) => void;
  setGitDropdownVisible: (visible: boolean) => void;
  closeAllDropdowns: () => void;
  setPaletteOpen: (open: boolean) => void;
  togglePalette: () => void;
  requestMissingWorktree: (req: MissingWorktreeInput) => Promise<MissingWorktreeAction>;
  resolveMissingWorktree: (id: number, action: MissingWorktreeAction) => void;
  requestEditorHook: (req: EditorHookInput) => Promise<ScriptHook | null>;
  resolveEditorHook: (id: number, hook: ScriptHook | null) => void;
  requestConfirm: (req: ConfirmInput) => Promise<boolean>;
  resolveConfirm: (id: number, confirmed: boolean) => void;
  setDiffFileListCollapsed: (collapsed: boolean) => void;
  setDiffFileListWidth: (width: number) => void;
  setPanelSplit: (split: number) => void;
}

type UIStore = UIStoreState & UIStoreActions;

export const DIFF_FILE_LIST_DEFAULT_WIDTH = 220;
export const DIFF_FILE_LIST_MIN_WIDTH = 120;
export const DIFF_FILE_LIST_MAX_WIDTH = 500;

export const PANEL_SPLIT_DEFAULT = 0.5;
const PANEL_SPLIT_MIN = 0.15;
const PANEL_SPLIT_MAX = 0.85;

export const SIDEBAR_DEFAULT_WIDTH = 264;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 480;

function clampSidebarWidth(width: number): number {
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(width)));
}

function clampFileListWidth(width: number): number {
  return Math.max(DIFF_FILE_LIST_MIN_WIDTH, Math.min(DIFF_FILE_LIST_MAX_WIDTH, Math.round(width)));
}

export function clampPanelSplit(split: number): number {
  return Math.max(PANEL_SPLIT_MIN, Math.min(PANEL_SPLIT_MAX, split));
}

export const useUIStore = create<UIStore>()((set, get) => ({
  sidebarShown: null,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarView: 'projects',
  collapsedGroups: {},
  gitDropdownVisible: false,
  paletteOpen: false,
  missingWorktreeQueue: [],
  editorHookQueue: [],
  confirmQueue: [],
  diffFileListCollapsed: false,
  diffFileListWidth: DIFF_FILE_LIST_DEFAULT_WIDTH,
  panelSplit: PANEL_SPLIT_DEFAULT,

  setSidebarShown: (shown) => {
    set({ sidebarShown: shown });
    void window.api.globalSettings.set('ui:sidebar-shown', shown ? '1' : '0');
  },

  setSidebarWidth: (width) => {
    const clamped = clampSidebarWidth(width);
    set({ sidebarWidth: clamped });
    void window.api.globalSettings.set('ui:sidebar-width', String(clamped));
  },

  setSidebarView: (view) => {
    set({ sidebarView: view });
    void window.api.globalSettings.set('ui:sidebar-group', view);
  },

  toggleGroupCollapsed: (key) => {
    const { [key]: collapsed, ...rest } = get().collapsedGroups;
    saveCollapsedGroups(collapsed ? rest : { ...rest, [key]: true });
  },

  expandGroups: (keys) => {
    const collapsed = get().collapsedGroups;
    if (!keys.some((key) => collapsed[key])) return;
    saveCollapsedGroups(Object.fromEntries(Object.entries(collapsed).filter(([key]) => !keys.includes(key))));
  },

  setGitDropdownVisible: (visible) => set({ gitDropdownVisible: visible }),

  closeAllDropdowns: () => set({ gitDropdownVisible: false }),

  setPaletteOpen: (open) => set({ paletteOpen: open }),

  togglePalette: () => set((s) => ({ paletteOpen: !s.paletteOpen })),

  requestMissingWorktree: (req) =>
    queuePrompt<MissingWorktreeInput, MissingWorktreeAction>(req, (entry) =>
      set((s) => ({ missingWorktreeQueue: [...s.missingWorktreeQueue, entry] })),
    ),

  resolveMissingWorktree: (id, action) => {
    const next = settlePrompt(get().missingWorktreeQueue, id, action);
    if (next) set({ missingWorktreeQueue: next });
  },

  requestEditorHook: (req) =>
    queuePrompt<EditorHookInput, ScriptHook | null>(req, (entry) =>
      set((s) => ({ editorHookQueue: [...s.editorHookQueue, entry] })),
    ),

  resolveEditorHook: (id, hook) => {
    const next = settlePrompt(get().editorHookQueue, id, hook);
    if (next) set({ editorHookQueue: next });
  },

  requestConfirm: (req) =>
    queuePrompt<ConfirmInput, boolean>(req, (entry) => set((s) => ({ confirmQueue: [...s.confirmQueue, entry] }))),

  resolveConfirm: (id, confirmed) => {
    const next = settlePrompt(get().confirmQueue, id, confirmed);
    if (next) set({ confirmQueue: next });
  },

  setDiffFileListCollapsed: (collapsed) => {
    set({ diffFileListCollapsed: collapsed });
    void window.api.globalSettings.set('ui:diff-file-list-collapsed', collapsed ? '1' : '0');
  },

  setDiffFileListWidth: (width) => {
    const clamped = clampFileListWidth(width);
    set({ diffFileListWidth: clamped });
    void window.api.globalSettings.set('ui:diff-file-list-width', String(clamped));
  },

  setPanelSplit: (split) => {
    const clamped = clampPanelSplit(split);
    set({ panelSplit: clamped });
    void window.api.globalSettings.set('ui:panel-split', String(clamped));
  },
}));

const COLLAPSED_GROUPS_KEY = 'ui:sidebar-collapsed';

function saveCollapsedGroups(collapsedGroups: Record<string, true>): void {
  useUIStore.setState({ collapsedGroups });
  void window.api.globalSettings.set(COLLAPSED_GROUPS_KEY, JSON.stringify(Object.keys(collapsedGroups)));
}

function parseCollapsedGroups(raw: string | undefined): Record<string, true> | null {
  try {
    const keys: unknown = JSON.parse(raw ?? '');
    if (!Array.isArray(keys)) return null;
    return Object.fromEntries(keys.filter((key) => typeof key === 'string').map((key) => [key, true as const]));
  } catch {
    return null;
  }
}

export async function hydrateUIPreferences(): Promise<void> {
  const [shown, groupMode, sidebarWidth, collapsed, width, collapsedGroups, panelSplit] = await Promise.all([
    window.api.globalSettings.get('ui:sidebar-shown'),
    window.api.globalSettings.get('ui:sidebar-group'),
    window.api.globalSettings.get('ui:sidebar-width'),
    window.api.globalSettings.get('ui:diff-file-list-collapsed'),
    window.api.globalSettings.get('ui:diff-file-list-width'),
    window.api.globalSettings.get(COLLAPSED_GROUPS_KEY),
    window.api.globalSettings.get('ui:panel-split'),
  ]);

  const next: Partial<UIStoreState> = {};
  if (shown === '0' || shown === '1') next.sidebarShown = shown === '1';
  const view = parseSidebarView(groupMode);
  if (view) next.sidebarView = view;
  const parsedSidebarWidth = Number(sidebarWidth);
  if (sidebarWidth && Number.isFinite(parsedSidebarWidth)) next.sidebarWidth = clampSidebarWidth(parsedSidebarWidth);
  if (collapsed === '0' || collapsed === '1') next.diffFileListCollapsed = collapsed === '1';
  const parsedWidth = Number(width);
  if (width && Number.isFinite(parsedWidth)) next.diffFileListWidth = clampFileListWidth(parsedWidth);
  const parsedSplit = Number(panelSplit);
  if (panelSplit && Number.isFinite(parsedSplit)) next.panelSplit = clampPanelSplit(parsedSplit);
  const groups = parseCollapsedGroups(collapsedGroups);
  if (groups) next.collapsedGroups = groups;

  useUIStore.setState(next);
}
