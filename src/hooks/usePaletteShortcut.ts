import { useShortcuts } from './useShortcuts';
import { useUIStore } from '../stores/uiStore';

export function usePaletteShortcut(): void {
  useShortcuts({ palette: () => useUIStore.getState().togglePalette() });
}
