import { describe, expect, test } from 'vitest';
import {
  SHORTCUT_IDS,
  defaultShortcut,
  formatShortcut,
  parseShortcutOverrides,
  resolveShortcuts,
  shortcutOf,
  shortcutProblem,
  withShortcut,
  type ShortcutEvent,
} from '../utils/shortcuts';

const event = (key: string, over: Partial<ShortcutEvent> = {}): ShortcutEvent => ({
  key,
  code: '',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...over,
});

const PLATFORMS = [
  ['a Mac', true],
  ['Linux', false],
] as const;

describe('naming the key pressed', () => {
  test('modifiers are exact, and off a Mac the Meta key is the desktop’s', () => {
    expect(shortcutOf(event('d', { metaKey: true }), true)).toBe('Cmd+D');
    expect(shortcutOf(event('d', { ctrlKey: true }), true)).toBe('Ctrl+D');
    expect(shortcutOf(event('D', { metaKey: true, shiftKey: true }), true)).toBe('Shift+Cmd+D');
    expect(shortcutOf(event('D', { ctrlKey: true, shiftKey: true }), false)).toBe('Ctrl+Shift+D');
    expect(shortcutOf(event('d', { ctrlKey: true, metaKey: true }), false)).toBe('Ctrl+D');
    expect(shortcutOf(event('Meta', { metaKey: true }), true)).toBeNull();
    expect(shortcutOf(event('d', { metaKey: true, isComposing: true }), true)).toBeNull();
  });

  test('a key Shift, Option or another script retypes is named by its position; one typed plainly by its character', () => {
    expect(shortcutOf(event('}', { code: 'BracketRight', metaKey: true, shiftKey: true }), true)).toBe('Shift+Cmd+]');
    expect(shortcutOf(event('∂', { code: 'KeyD', metaKey: true, altKey: true }), true)).toBe('Alt+Cmd+D');
    expect(shortcutOf(event('Dead', { code: 'KeyE', metaKey: true, altKey: true }), true)).toBe('Alt+Cmd+E');
    expect(shortcutOf(event('в', { code: 'KeyD', ctrlKey: true }), false)).toBe('Ctrl+D');
    // On a German keyboard this is zoom in, on the key that is ] on an American one.
    expect(shortcutOf(event('+', { code: 'BracketRight', metaKey: true }), true)).toBe('Cmd++');
    // On Dvorak the letter typed is what counts.
    expect(shortcutOf(event('d', { code: 'KeyH', metaKey: true }), true)).toBe('Cmd+D');
  });

  test('keys show as each platform writes them', () => {
    expect(formatShortcut('Ctrl+Alt+Shift+Cmd+D', true)).toBe('⌃ ⌥ ⇧ ⌘ D');
    expect(formatShortcut('Cmd+Escape', true)).toBe('⌘ Esc');
    expect(formatShortcut('Cmd++', true)).toBe('⌘ +');
    expect(formatShortcut('Ctrl+Shift+ArrowUp', false)).toBe('Ctrl+Shift+↑');
  });
});

describe.each(PLATFORMS)('on %s', (_name, mac) => {
  test('every default can be used, no two actions share one, and only the shell’s own keys stay free', () => {
    const defaults = SHORTCUT_IDS.map((id) => defaultShortcut(id, mac)).filter((key) => key !== null);
    expect(new Set(defaults).size).toBe(defaults.length);
    for (const key of defaults.filter((k) => k !== 'Escape')) expect(shortcutProblem(key, mac)).toBeNull();
    for (const key of ['Ctrl+D', 'Ctrl+B', 'Ctrl+S']) expect(defaults).not.toContain(key);
  });

  test('taking a key leaves its owner without one, and only differences from the defaults are kept', () => {
    const diffKey = defaultShortcut('diff', mac)!;
    const moved = withShortcut({}, 'shell', diffKey, mac);
    expect(moved).toEqual({ shell: diffKey, diff: null });
    expect(resolveShortcuts(moved, mac)).toMatchObject({ shell: diffKey, diff: null });
    // Taken back, neither differs from how it started.
    expect(withShortcut(moved, 'diff', diffKey, mac)).toEqual({});
    expect(withShortcut({}, 'board', defaultShortcut('board', mac), mac)).toEqual({});
  });

  test('what is stored survives a round trip, less what cannot be used', () => {
    const overrides = withShortcut({ board: null }, 'pull-requests', 'Ctrl+Alt+P', mac);
    expect(parseShortcutOverrides(JSON.stringify(overrides), mac)).toEqual(overrides);
    for (const broken of [undefined, '', 'nope', '[]', 'null', '3']) {
      expect(parseShortcutOverrides(broken, mac)).toEqual({});
    }
    const mixed = {
      gone: 'Ctrl+J',
      settings: '',
      board: 'B',
      diff: 7,
      runner: 'Ctrl+J',
      shell: 'Ctrl+J',
      palette: 'F3',
    };
    expect(parseShortcutOverrides(JSON.stringify(mixed), mac)).toEqual({ palette: 'F3', shell: 'Ctrl+J' });
    // A key chosen before a later version made it another action's default still runs the one chosen.
    const board = defaultShortcut('board', mac)!;
    expect(resolveShortcuts({ shell: board }, mac)).toMatchObject({ shell: board, board: null });
  });

  test('keys the app or the system needs are refused, each saying whose it is', () => {
    const main = mac ? 'Cmd' : 'Ctrl';
    const shown = mac ? '⌘ ' : 'Ctrl+';
    expect(shortcutProblem('D', mac)).toMatch(/^Add /);
    expect(shortcutProblem('Shift+D', mac)).toMatch(/^Add /);
    expect(shortcutProblem('F5', mac)).toBeNull();
    expect(shortcutProblem(`${main}+Enter`, mac)).toContain('sending');
    expect(shortcutProblem(`${main}+C`, mac)).toBe(`${shown}C is used for editing text.`);
    expect(shortcutProblem(`${main}+3`, mac)).toContain('cards');
    // The fixed keys ignore a further modifier, so one with it is theirs too.
    const more = mac ? 'Ctrl+Cmd' : 'Ctrl+Alt';
    for (const key of ['1', 'E', 'G', 'L']) expect(shortcutProblem(`${more}+${key}`, mac)).toContain('is used by');
    expect(shortcutProblem(`${more}+J`, mac)).toBeNull();
    expect(shortcutProblem(`${main}+Q`, mac)).toContain('app menu');
    expect(shortcutProblem(`${main}+ArrowLeft`, mac)).toContain('moving through text');
    expect(shortcutProblem(mac ? 'Alt+Cmd+ArrowLeft' : 'Ctrl+Alt+ArrowLeft', mac)).toBeNull();
    // Option with a letter types a character on a Mac.
    expect(shortcutProblem('Alt+J', mac) === null).toBe(!mac);
    expect(shortcutProblem('Ctrl+C', mac)).not.toBeNull();
  });
});
