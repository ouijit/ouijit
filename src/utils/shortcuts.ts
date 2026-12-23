/**
 * The app's actions a key can run, the key each starts with, and how a key is
 * named: modifiers in a fixed order and then the key, as `Shift+Cmd+D`. Where
 * the platform decides something, `mac` says which.
 */

interface ShortcutDefinition {
  label: string;
  group: 'Go to' | 'Tasks and terminals' | 'Chat';
  mac: string | null;
  other: string | null;
}

const both = (key: string) => ({ mac: `Cmd+${key}`, other: `Ctrl+${key}` });
const bothShifted = (key: string) => ({ mac: `Shift+Cmd+${key}`, other: `Ctrl+Shift+${key}` });
const unset = { mac: null, other: null };

export const SHORTCUTS = {
  palette: { label: 'Command palette', group: 'Go to', ...both('K') },
  board: { label: 'Board', group: 'Go to', ...both('T') },
  'pull-requests': { label: 'Pull requests', group: 'Go to', ...unset },
  settings: { label: 'Settings', group: 'Go to', ...both(',') },
  'next-task': { label: 'Next task', group: 'Go to', ...bothShifted(']') },
  'previous-task': { label: 'Previous task', group: 'Go to', ...bothShifted('[') },
  back: { label: 'Back', group: 'Go to', ...both('[') },
  forward: { label: 'Forward', group: 'Go to', ...both(']') },
  'new-task': { label: 'New task', group: 'Tasks and terminals', ...both('N') },
  'new-terminal': { label: 'New terminal', group: 'Tasks and terminals', ...both('I') },
  'new-project-terminal': { label: 'New project terminal', group: 'Tasks and terminals', ...unset },
  shell: { label: 'Shell beside the terminal', group: 'Tasks and terminals', ...unset },
  // Ctrl+D ends a shell's input, so off a Mac the diff leaves it to the terminal.
  diff: { label: 'Diff', group: 'Tasks and terminals', mac: 'Cmd+D', other: 'Ctrl+Shift+D' },
  runner: { label: 'Runner', group: 'Tasks and terminals', ...both('P') },
  'close-terminal': { label: 'Close terminal', group: 'Tasks and terminals', ...both('W') },
  'stop-agent': { label: 'Stop the agent', group: 'Chat', mac: 'Escape', other: 'Escape' },
} satisfies Record<string, ShortcutDefinition>;

export type ShortcutId = keyof typeof SHORTCUTS;
export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];

/** What the user changed. Null is an action left without a key. */
export type ShortcutOverrides = Partial<Record<ShortcutId, string | null>>;

export function defaultShortcut(id: ShortcutId, mac: boolean): string | null {
  return mac ? SHORTCUTS[id].mac : SHORTCUTS[id].other;
}

/**
 * The key each action has. One key runs one action: a key the user chose wins
 * over the same key as another action's default, which a later version may add.
 */
export function resolveShortcuts(overrides: ShortcutOverrides, mac: boolean): Record<ShortcutId, string | null> {
  const chosen = new Set(Object.values(overrides));
  return Object.fromEntries(
    SHORTCUT_IDS.map((id) => {
      const override = overrides[id];
      if (override !== undefined) return [id, override];
      const key = defaultShortcut(id, mac);
      return [id, key && chosen.has(key) ? null : key];
    }),
  ) as Record<ShortcutId, string | null>;
}

/** `overrides` with `id` on `shortcut`, taken from the action that had it. */
export function withShortcut(
  overrides: ShortcutOverrides,
  id: ShortcutId,
  shortcut: string | null,
  mac: boolean,
): ShortcutOverrides {
  const next = { ...overrides };
  const change = (target: ShortcutId, value: string | null) => {
    if (value === defaultShortcut(target, mac)) delete next[target];
    else next[target] = value;
  };
  const owner = shortcut && shortcutOwner(resolveShortcuts(overrides, mac), shortcut);
  if (owner && owner !== id) change(owner, null);
  change(id, shortcut);
  return next;
}

export function shortcutOwner(keys: Record<ShortcutId, string | null>, shortcut: string): ShortcutId | null {
  return SHORTCUT_IDS.find((id) => keys[id] === shortcut) ?? null;
}

/** What is stored, less anything this version or platform cannot use. */
export function parseShortcutOverrides(raw: string | undefined, mac: boolean): ShortcutOverrides {
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? '{}');
  } catch {
    return {};
  }
  if (typeof stored !== 'object' || stored === null) return {};
  const overrides: ShortcutOverrides = {};
  for (const id of SHORTCUT_IDS) {
    const value = (stored as Record<string, unknown>)[id];
    if (value === null) overrides[id] = null;
    else if (typeof value === 'string' && !shortcutProblem(value, mac) && !Object.values(overrides).includes(value)) {
      overrides[id] = value;
    }
  }
  return overrides;
}

export type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'
>;

const PUNCTUATION: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Minus: '-',
  Equal: '=',
};

function keyAt(code: string): string | null {
  return /^(?:Key|Digit)(.)$/.exec(code)?.[1] ?? PUNCTUATION[code] ?? null;
}

const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'AltGraph', 'Shift', 'CapsLock', 'Fn'];

/**
 * Shift and Option change the character a key types (`]` to `}`), and another
 * script has letters of its own, so there the key is named by its position.
 */
function keyOf(e: ShortcutEvent): string | null {
  if (e.isComposing || MODIFIER_KEYS.includes(e.key) || e.key === 'Process') return null;
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
  if (e.key === ' ') return 'Space';
  if (e.key.length > 1 && e.key !== 'Dead' && e.key !== 'Unidentified') return e.key;
  const typed = /^[!-~]$/.test(e.key) ? e.key : null;
  const placed = keyAt(e.code);
  return e.shiftKey || e.altKey ? (placed ?? typed) : (typed ?? placed);
}

/** Null for a modifier on its own, or a key an input method is composing with. */
export function shortcutOf(e: ShortcutEvent, mac: boolean): string | null {
  const key = keyOf(e);
  if (!key) return null;
  // Off a Mac the Meta key belongs to the desktop, so whether it is down says nothing.
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', mac && e.metaKey && 'Cmd', key]
    .filter(Boolean)
    .join('+');
}

function split(shortcut: string): { modifiers: string[]; key: string } {
  const [, prefix, key] = /^((?:(?:Ctrl|Alt|Shift|Cmd)\+)*)(.+)$/.exec(shortcut)!;
  return { modifiers: prefix.split('+').filter(Boolean), key };
}

const MAC_SYMBOLS: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Cmd: '⌘' };
const KEY_NAMES: Record<string, string> = {
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

/** As shown to the user: `⇧ ⌘ D` on a Mac, `Ctrl+Shift+D` elsewhere. */
export function formatShortcut(shortcut: string, mac: boolean): string {
  const { modifiers, key } = split(shortcut);
  return [...modifiers.map((m) => (mac ? MAC_SYMBOLS[m] : m)), KEY_NAMES[key] ?? key].join(mac ? ' ' : '+');
}

const inEveryApp = (keys: string, mac: boolean) => keys.split(' ').map((key) => `${mac ? 'Cmd' : 'Ctrl'}+${key}`);

function reservedFor(shortcut: string, mac: boolean): string | null {
  const { modifiers, key } = split(shortcut);
  const main = mac ? 'Cmd' : 'Ctrl';
  const strong = modifiers.filter((m) => m !== 'Shift');
  const withMain = strong.length === 1 && strong[0] === main;
  if (key === 'Enter') return 'for sending and saving';
  if (key === 'Backspace' || key === 'Delete') return 'for editing text';
  if (/^(Arrow|Home$|End$|Page)/.test(key) && strong.length < 2) return 'for moving through text';
  // What takes these four looks only at whether the main modifier is down, not at what else is.
  if (modifiers.includes(main)) {
    if (/^[1-9]$/.test(key)) return 'by the cards in a stack';
    if (key === 'E') return 'by the task editor';
    if (key === 'L' || key === 'G') return 'by the canvas';
  }
  if (withMain && /^[0=+-]$/.test(key)) return 'for zooming';
  if (inEveryApp('C V X A Z', mac).includes(shortcut)) return 'for editing text';
  if (withMain && modifiers.includes('Shift') && /^[CVZ]$/.test(key)) return 'for editing text';
  if (shortcut === 'Ctrl+C') return 'by the terminal';
  const menu = mac
    ? ['Cmd+Q', 'Cmd+H', 'Alt+Cmd+H', 'Cmd+M', 'Cmd+R', 'Shift+Cmd+R', 'Alt+Cmd+I', 'Ctrl+Cmd+F']
    : ['Ctrl+Q', 'Ctrl+M', 'Ctrl+R', 'Ctrl+Shift+R', 'Ctrl+Shift+I', 'F11'];
  return menu.includes(shortcut) ? 'by the app menu' : null;
}

/** Why a key cannot be given to an action, or null when it can. */
export function shortcutProblem(shortcut: string, mac: boolean): string | null {
  const { modifiers, key } = split(shortcut);
  // On a Mac, Option with a key types a character.
  const enough = modifiers.some((m) => m === 'Ctrl' || m === 'Cmd' || (m === 'Alt' && !mac));
  if (!enough && !/^F\d+$/.test(key)) return `Add ${mac ? '⌘ or ⌃' : 'Ctrl or Alt'}, or use a function key.`;
  const reserved = reservedFor(shortcut, mac);
  return reserved && `${formatShortcut(shortcut, mac)} is used ${reserved}.`;
}
