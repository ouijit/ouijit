import { create } from 'zustand';
import { saveSetting } from '../services/saveSetting';
import { useShallow } from 'zustand/react/shallow';
import log from 'electron-log/renderer';
import {
  type ExperimentalFlags,
  DEFAULT_EXPERIMENTAL_FLAGS,
  experimentalStorageKey,
  parseExperimentalFlags,
} from '../experimentalFlags';
import { onResync } from '../services/serverResync';

const experimentalLog = log.scope('experimental');

export type { ExperimentalFlags };

interface ExperimentalStoreState {
  flagsByProject: Record<string, ExperimentalFlags>;
}

interface ExperimentalStoreActions {
  loadFor: (projectPath: string) => Promise<void>;
  setFlag: <K extends keyof ExperimentalFlags>(
    projectPath: string,
    name: K,
    value: ExperimentalFlags[K],
  ) => Promise<void>;
  getFlags: (projectPath: string) => ExperimentalFlags;
}

type ExperimentalStore = ExperimentalStoreState & ExperimentalStoreActions;

export const useExperimentalStore = create<ExperimentalStore>()((set, get) => ({
  flagsByProject: {},

  getFlags: (projectPath) => get().flagsByProject[projectPath] ?? DEFAULT_EXPERIMENTAL_FLAGS,

  loadFor: async (projectPath) => {
    try {
      const json = await window.api.globalSettings.get(experimentalStorageKey(projectPath));
      set((s) => ({
        flagsByProject: {
          ...s.flagsByProject,
          [projectPath]: parseExperimentalFlags(json),
        },
      }));
    } catch (error) {
      experimentalLog.error('failed to load flags', {
        projectPath,
        error: error instanceof Error ? error.message : String(error),
      });
      set((s) => ({
        flagsByProject: { ...s.flagsByProject, [projectPath]: { ...DEFAULT_EXPERIMENTAL_FLAGS } },
      }));
    }
  },

  setFlag: async (projectPath, name, value) => {
    const current = get().flagsByProject[projectPath] ?? DEFAULT_EXPERIMENTAL_FLAGS;
    const next = { ...current, [name]: value };
    set((s) => ({
      flagsByProject: { ...s.flagsByProject, [projectPath]: next },
    }));
    if (await saveSetting(experimentalStorageKey(projectPath), JSON.stringify(next))) return;
    set((s) => ({
      flagsByProject: {
        ...s.flagsByProject,
        [projectPath]: { ...s.flagsByProject[projectPath], [name]: current[name] },
      },
    }));
  },
}));

onResync(() =>
  Promise.all(Object.keys(useExperimentalStore.getState().flagsByProject).map(useExperimentalStore.getState().loadFor)),
);

export function useProjectFlags(projectPath: string | null) {
  return useExperimentalStore(
    useShallow((s) => {
      const flags = projectPath ? s.flagsByProject[projectPath] : undefined;
      return {
        canvas: flags?.canvas ?? false,
        // Either source is enough to open the panel: gating on GitHub alone
        // would ship Linear with no way in.
        tracker: (flags?.github ?? false) || (flags?.linear ?? false),
        github: flags?.github ?? false,
        analysis: flags?.analysis ?? false,
      };
    }),
  );
}
