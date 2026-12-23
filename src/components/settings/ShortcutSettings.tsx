import { useEffect, useRef, useState } from 'react';
import { Icon } from '../terminal/Icon';
import { Tooltip } from '../ui/Tooltip';
import { PANEL } from './AppSettingsSections';
import { useShortcutStore } from '../../stores/shortcutStore';
import { isMac } from '../../utils/modKey';
import {
  SHORTCUTS,
  SHORTCUT_IDS,
  defaultShortcut,
  formatShortcut,
  shortcutOf,
  shortcutOwner,
  shortcutProblem,
  type ShortcutId,
} from '../../utils/shortcuts';

const GROUPS = [...new Set(SHORTCUT_IDS.map((id) => SHORTCUTS[id].group))];
const DELETE_KEY = isMac ? 'Delete' : 'Backspace';

/** The action being given a key, and the key pressed for it when that one can't be used as it is. */
interface Recording {
  id: ShortcutId;
  shortcut?: string;
  problem?: string;
  /** The key is another action's, and can be moved here. */
  taken?: boolean;
}

function takenBy(id: ShortcutId, shortcut: string): Recording | null {
  const owner = shortcutOwner(useShortcutStore.getState().overrides, shortcut, isMac);
  if (!owner || owner === id) return null;
  const problem = `${formatShortcut(shortcut, isMac)} is used by ${SHORTCUTS[owner].label}.`;
  return { id, shortcut, problem, taken: true };
}

/** What a key pressed while recording does: another state to show, or null once recording is over. */
function record(recording: Recording, e: KeyboardEvent): Recording | null {
  const { id } = recording;
  const { assign } = useShortcutStore.getState();
  const shortcut = shortcutOf(e, isMac);
  if (!shortcut) return recording;
  if (shortcut === 'Escape') return null;
  if (shortcut === 'Backspace' || shortcut === 'Delete') {
    assign(id, null);
    return null;
  }
  if (shortcut === 'Enter' && recording.taken) {
    assign(id, recording.shortcut!);
    return null;
  }
  const problem = shortcutProblem(shortcut, isMac);
  if (problem) return { id, shortcut, problem };
  const taken = takenBy(id, shortcut);
  if (!taken) assign(id, shortcut);
  return taken;
}

export function ShortcutSettings() {
  const [recording, setRecording] = useState<Recording | null>(null);
  const current = useRef(recording);
  current.current = recording;
  const active = recording !== null;

  // On the window, ahead of every other key handler, which all listen on the document or below.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat && current.current) setRecording(record(current.current, e));
    };
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target instanceof Element && e.target.closest('[data-recording]'))) setRecording(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [active]);

  const reset = (id: ShortcutId) => {
    const shortcut = defaultShortcut(id, isMac);
    const taken = shortcut ? takenBy(id, shortcut) : null;
    setRecording(taken);
    if (!taken) useShortcutStore.getState().reset(id);
  };

  return GROUPS.map((group) => (
    <section key={group} aria-label={group}>
      <h2 className="text-sm font-semibold text-text-primary mb-4">{group}</h2>
      <div className={PANEL}>
        {SHORTCUT_IDS.filter((id) => SHORTCUTS[id].group === group).map((id) => (
          <ShortcutRow
            key={id}
            id={id}
            recording={recording?.id === id ? recording : null}
            onRecord={() => setRecording({ id })}
            onReset={() => reset(id)}
            onUse={(shortcut) => {
              useShortcutStore.getState().assign(id, shortcut);
              setRecording(null);
            }}
          />
        ))}
      </div>
    </section>
  ));
}

function ShortcutRow({
  id,
  recording,
  onRecord,
  onReset,
  onUse,
}: {
  id: ShortcutId;
  recording: Recording | null;
  onRecord: () => void;
  onReset: () => void;
  onUse: (shortcut: string) => void;
}) {
  const { label } = SHORTCUTS[id];
  const shortcut = useShortcutStore((s) => s.keys[id]);
  const changed = useShortcutStore((s) => id in s.overrides);
  const text = shortcut && formatShortcut(shortcut, isMac);
  const shown = recording ? (recording.shortcut ? formatShortcut(recording.shortcut, isMac) : 'Press keys') : text;
  const note = recording && (recording.problem ?? `Esc cancels.${shortcut ? ` ${DELETE_KEY} removes the key.` : ''}`);
  return (
    <div
      className="flex items-center gap-4 px-4 py-3 hover:bg-ink/[0.02]"
      data-shortcut={id}
      data-recording={recording ? true : undefined}
    >
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        {note && (
          <div role="status" className="text-xs text-text-tertiary mt-0.5">
            {note}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {changed && !recording && (
          <Tooltip text="Reset to default" placement="top">
            <button
              type="button"
              aria-label={`Reset ${label}`}
              className="w-6 h-6 flex items-center justify-center rounded-md text-text-tertiary hover:text-text-primary hover:bg-ink/10"
              onClick={onReset}
            >
              <Icon name="arrow-counter-clockwise" className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
        )}
        {recording?.taken && (
          <button type="button" className="btn-primary btn-compact" onClick={() => onUse(recording.shortcut!)}>
            Use it here
          </button>
        )}
        <button
          type="button"
          aria-label={`${label} shortcut: ${text ?? 'not set'}`}
          className={`btn-secondary btn-compact min-w-16 ${recording ? 'ring-2 ring-accent' : ''}`}
          style={shown ? undefined : { background: 'transparent', color: 'var(--color-text-tertiary)' }}
          onClick={onRecord}
        >
          {shown ?? 'Set'}
        </button>
      </div>
    </div>
  );
}
