import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { SettingsView } from '../../components/settings/SettingsView';
import { useShortcuts } from '../../hooks/useShortcuts';
import { hydrateShortcuts, useShortcutStore } from '../../stores/shortcutStore';

// jsdom reports no Mac, so the modifier here is Ctrl.
const stored = new Map<string, string>();
const ran: string[] = [];

function App() {
  useShortcuts({
    diff: () => void ran.push('diff'),
    shell: () => void ran.push('shell'),
    board: () => false,
  });
  return <SettingsView projectPath={null} />;
}

beforeEach(async () => {
  stored.clear();
  ran.length = 0;
  vi.mocked(window.api.globalSettings.get).mockImplementation(async (key) => stored.get(key));
  vi.mocked(window.api.globalSettings.set).mockImplementation(async (key, value) => {
    stored.set(key, value);
    return { success: true };
  });
  await hydrateShortcuts();
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'Shortcuts' }));
});

const keyOf = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label} shortcut: `) });
/** The actions no longer on the key they start with. */
const changed = () =>
  screen.queryAllByRole('button', { name: /^Reset / }).map((b) => b.getAttribute('aria-label')!.slice('Reset '.length));
const row = (label: string) => within(keyOf(label).closest<HTMLElement>('[data-shortcut]')!);
const press = (key: string, over: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key, ...over });
const ctrl = { ctrlKey: true };
const ctrlShift = { ctrlKey: true, shiftKey: true };

describe('Settings → Shortcuts', () => {
  test('records a key, changes only that, and the action runs on the new key and not the old one', () => {
    fireEvent.click(keyOf('Diff'));
    expect(keyOf('Diff').textContent).toBe('Press keys');
    expect(row('Diff').getByRole('status').textContent).toBe('Esc cancels. Backspace removes the key.');
    press('Control', ctrl);
    expect(keyOf('Diff').textContent).toBe('Press keys');
    // The key recorded is not also run, though it is still held down.
    press('j', ctrl);
    press('j', { ...ctrl, repeat: true });
    expect(ran).toEqual([]);
    expect(keyOf('Diff').textContent).toBe('Ctrl+J');
    expect(changed()).toEqual(['Diff']);

    press('D', ctrlShift);
    expect(ran).toEqual([]);
    // Taken from everything else, a held key included, but run once.
    expect(press('j', ctrl)).toBe(false);
    expect(press('j', { ...ctrl, repeat: true })).toBe(false);
    expect(ran).toEqual(['diff']);
    // A modifier on its own is no key, so it runs nothing, an action left without one least of all.
    expect(press('Control', ctrl)).toBe(true);
    expect(ran).toEqual(['diff']);
    // A key whose action has nothing to act on is let through.
    expect(press('t', ctrl)).toBe(true);
  });

  test('a key in use says by what, and moves only when told to', () => {
    fireEvent.click(keyOf('Shell beside the terminal'));
    expect(row('Shell beside the terminal').getByRole('status').textContent).toBe('Esc cancels.');
    press('D', ctrlShift);
    expect(row('Shell beside the terminal').getByRole('status').textContent).toBe('Ctrl+Shift+D is used by Diff.');
    expect(changed()).toEqual([]);

    // Leaving it there changes nothing, by Escape or by clicking away, and Settings stays open.
    press('Escape');
    expect(row('Shell beside the terminal').queryByRole('status')).toBeNull();
    fireEvent.click(keyOf('Shell beside the terminal'));
    press('D', ctrlShift);
    fireEvent.mouseDown(document.body);
    expect(row('Shell beside the terminal').queryByRole('status')).toBeNull();
    expect(changed()).toEqual([]);

    fireEvent.click(keyOf('Shell beside the terminal'));
    press('D', ctrlShift);
    fireEvent.click(row('Shell beside the terminal').getByRole('button', { name: 'Use it here' }));
    expect(keyOf('Shell beside the terminal').textContent).toBe('Ctrl+Shift+D');
    expect(keyOf('Diff').textContent).toBe('Set');
    expect(changed()).toEqual(['Shell beside the terminal', 'Diff']);
    press('D', ctrlShift);
    expect(ran).toEqual(['shell']);

    // Resetting asks the same before taking it back; Enter agrees.
    fireEvent.click(row('Diff').getByRole('button', { name: 'Reset Diff' }));
    expect(row('Diff').getByRole('status').textContent).toBe('Ctrl+Shift+D is used by Shell beside the terminal.');
    press('Enter');
    expect(keyOf('Diff').textContent).toBe('Ctrl+Shift+D');
    expect(keyOf('Shell beside the terminal').textContent).toBe('Set');
    expect(changed()).toEqual([]);
  });

  test('refuses a key that is spoken for or has no modifier, removes one, and starts next time from what was saved', async () => {
    fireEvent.click(keyOf('Board'));
    press('b');
    expect(row('Board').getByRole('status').textContent).toBe('Add Ctrl or Alt, or use a function key.');
    press('Enter', ctrl);
    expect(row('Board').getByRole('status').textContent).toBe('Ctrl+Enter is used for sending and saving.');
    expect(row('Board').queryByRole('button', { name: 'Use it here' })).toBeNull();
    // Still recording: the next key counts.
    press('F6');
    expect(changed()).toEqual(['Board']);

    fireEvent.click(keyOf('Diff'));
    press('Backspace');
    expect(keyOf('Diff').textContent).toBe('Set');
    expect(press('D', ctrlShift)).toBe(true);
    expect(ran).toEqual([]);

    useShortcutStore.setState(useShortcutStore.getInitialState(), true);
    await act(hydrateShortcuts);
    expect(keyOf('Board').textContent).toBe('F6');
    expect(keyOf('Diff').textContent).toBe('Set');
    fireEvent.click(row('Board').getByRole('button', { name: 'Reset Board' }));
    expect(keyOf('Board').textContent).toBe('Ctrl+T');
    expect(changed()).toEqual(['Diff']);
  });
});
