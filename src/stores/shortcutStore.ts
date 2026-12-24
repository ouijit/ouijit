import { create } from 'zustand';
import { saveSetting } from '../services/saveSetting';
import {
  defaultShortcut,
  formatShortcut,
  parseShortcutOverrides,
  resolveShortcuts,
  withShortcut,
  type ShortcutId,
  type ShortcutOverrides,
} from '../utils/shortcuts';
import { isMac } from '../utils/modKey';

const SETTING_KEY = 'ui:shortcuts';

interface ShortcutStore {
  overrides: ShortcutOverrides;
  keys: Record<ShortcutId, string | null>;
  /** Gives an action a key, taking it from the action that had it. */
  assign: (id: ShortcutId, shortcut: string | null) => void;
  reset: (id: ShortcutId) => void;
}

const resolved = (overrides: ShortcutOverrides) => ({ overrides, keys: resolveShortcuts(overrides, isMac) });

export const useShortcutStore = create<ShortcutStore>()((set, get) => ({
  ...resolved({}),
  assign: (id, shortcut) => {
    const before = get().overrides;
    const overrides = withShortcut(before, id, shortcut, isMac);
    set(resolved(overrides));
    void saveSetting(SETTING_KEY, JSON.stringify(overrides)).then((saved) => {
      if (!saved) set(resolved(before));
    });
  },
  reset: (id) => get().assign(id, defaultShortcut(id, isMac)),
}));

export async function hydrateShortcuts(): Promise<void> {
  const stored = await window.api.globalSettings.get(SETTING_KEY);
  useShortcutStore.setState(resolved(parseShortcutOverrides(stored, isMac)));
}

/** An action's key as shown to the user, or null while it has none. */
export function useShortcutText(id: ShortcutId): string | null {
  const shortcut = useShortcutStore((s) => s.keys[id]);
  return shortcut && formatShortcut(shortcut, isMac);
}
