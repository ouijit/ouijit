import { useEffect, useRef } from 'react';
import { useShortcutStore } from '../stores/shortcutStore';
import { isMac } from '../utils/modKey';
import { SHORTCUT_IDS, shortcutOf, type ShortcutEvent, type ShortcutId } from '../utils/shortcuts';

/** Returns false to let the key through. */
type Handler = () => boolean | void;
type Handlers = Partial<Record<ShortcutId, Handler>>;

const registered = new Set<{ current: Handlers }>();

export function pressed(e: ShortcutEvent, id: ShortcutId): boolean {
  const shortcut = shortcutOf(e, isMac);
  return shortcut !== null && useShortcutStore.getState().keys[id] === shortcut;
}

/** In capture, so a focused terminal never sees a key an action takes, a held one included. */
function onKeyDown(e: KeyboardEvent): void {
  const id = SHORTCUT_IDS.find((candidate) => pressed(e, candidate));
  if (!id) return;
  for (const handlers of [...registered].reverse()) {
    const run = handlers.current[id];
    if (!run || (!e.repeat && run() === false)) continue;
    e.preventDefault();
    e.stopPropagation();
    return;
  }
}

/** Runs each action on the key the user has it on, while the caller is mounted. The latest mounted goes first. */
export function useShortcuts(handlers: Handlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    if (registered.size === 0) document.addEventListener('keydown', onKeyDown, true);
    registered.add(ref);
    return () => {
      registered.delete(ref);
      if (registered.size === 0) document.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);
}
