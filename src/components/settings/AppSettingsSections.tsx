import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { count } from '../../analysis/advice';
import { closeProjectTerminals } from '../terminal/terminalActions';
import { setTerminalFontFamily, setTerminalFontSize } from '../terminal/terminalReact';
import { saveSetting } from '../../services/saveSetting';
import { setReadyAudioDisabled } from '../../utils/notifications';
import { FontPickerRow } from '../FontPickerRow';
import { ThemeSettingsSection } from '../ThemeSettingsSection';
import { ToggleRow } from '../ui/SettingsRows';
import { MoveProjectsDialog } from '../dialogs/MoveProjectsDialog';
import type { AffectedProject, KeepAwakeStatus, ProjectsFolderChangeAction } from '../../types';
import log from 'electron-log/renderer';

const settingsLog = log.scope('globalSettings');

const DEFAULT_TERMINAL_FONT_SIZE = 14;
const MIN_TERMINAL_FONT_SIZE = 8;
const MAX_TERMINAL_FONT_SIZE = 32;

export const PANEL =
  'glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg';

const logReadFailure = (error: unknown) =>
  settingsLog.error('failed to hydrate settings', { error: error instanceof Error ? error.message : String(error) });

/**
 * A setting, showing its default until it is read. A change shows at once and
 * stands over a read still on its way; one that is not saved goes back to what
 * is stored. Changing it says whether it was saved.
 */
function useSetting<T>(
  key: string,
  parse: (stored: string | undefined) => T,
  serialize: (value: T) => string,
): [T, (value: T) => Promise<boolean>] {
  const [value, setValue] = useState(() => parse(undefined));
  const stored = useRef(value);
  const saved = useRef(false);
  const saving = useRef(0);
  useEffect(() => {
    let cancelled = false;
    window.api.globalSettings
      .get(key)
      .then((read) => {
        if (cancelled || saved.current) return;
        stored.current = parse(read);
        if (!saving.current) setValue(stored.current);
      })
      .catch(logReadFailure);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const change = async (next: T) => {
    saving.current++;
    setValue(next);
    const success = await saveSetting(key, serialize(next));
    saving.current--;
    if (success) {
      stored.current = next;
      saved.current = true;
    }
    if (!saving.current) setValue(stored.current);
    return success;
  };
  return [value, change];
}

/** On unless stored as `off`, or off unless stored as `on`. */
const useSwitch = (key: string, { on, off, initial }: { on: string; off: string; initial: boolean }) =>
  useSetting(
    key,
    (stored) => (initial ? stored !== off : stored === on),
    (value) => (value ? on : off),
  );

const IS_MAC = navigator.platform.toLowerCase().includes('mac');
const THIS_MACHINE = IS_MAC ? 'this Mac' : 'this computer';

function joinNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What keep-awake is doing now: holding this machine awake, or why it need not. */
export function KeepAwakeLine({ status }: { status: KeepAwakeStatus }) {
  const holding = status.here > 0;
  return (
    <div className="mt-2.5 flex flex-col gap-0.5 rounded-lg bg-ink/[0.04] px-2.5 py-2 text-[12.5px] text-text-primary">
      {holding
        ? `Keeping ${THIS_MACHINE} awake: ${status.here} ${status.here === 1 ? 'agent' : 'agents'} working`
        : `Not needed right now: no agents are working on ${THIS_MACHINE}.`}
      {!holding && status.elsewhere.length > 0 && (
        <span className="text-text-tertiary">
          Agents on {joinNames(status.elsewhere)} keep running while {THIS_MACHINE} sleeps.
        </span>
      )}
    </div>
  );
}

/** macOS says nothing when Full Disk Access changes, so the row asks again while it is on screen. */
const FILE_ACCESS_POLL_MS = 2000;

export function FileAccessRow() {
  const [access, setAccess] = useState<{ app: boolean; server: boolean } | null>(null);
  useEffect(() => {
    let current = true;
    const check = () => void window.api.fileAccess.status().then((value) => current && setAccess(value));
    check();
    const poll = setInterval(check, FILE_ACCESS_POLL_MS);
    window.addEventListener('focus', check);
    return () => {
      current = false;
      clearInterval(poll);
      window.removeEventListener('focus', check);
    };
  }, []);

  return (
    <div className="flex items-start gap-4 px-4 py-3 hover:bg-ink/[0.02]">
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">File access</div>
        <div className="text-xs text-text-tertiary mt-0.5">
          macOS asks before agents and terminals open folders like Desktop and Documents. Full Disk Access stops it
          asking.
        </div>
        {access && (
          <div className="mt-2.5 grid gap-y-0.5 rounded-lg bg-ink/[0.04] px-2.5 py-2 text-[12.5px] text-text-primary">
            {access.server ? 'Full Disk Access is on' : 'macOS asks for each folder'}
            {access.server ? (
              <span className="text-text-tertiary">Agents and terminals can open any folder without macOS asking.</span>
            ) : (
              access.app && (
                <span className="text-text-tertiary">
                  Ouijit had Full Disk Access before this update. Its background server is listed separately and
                  doesn&apos;t have it yet.
                </span>
              )
            )}
          </div>
        )}
      </div>
      <button
        type="button"
        className="btn-secondary shrink-0 mt-0.5"
        onClick={() => void window.api.fileAccess.openSettings()}
      >
        Open Privacy Settings…
      </button>
    </div>
  );
}

function useKeepAwakeStatus(): KeepAwakeStatus | null {
  const [status, setStatus] = useState<KeepAwakeStatus | null>(null);
  useEffect(() => {
    let current = true;
    void window.api.power.status().then((value) => current && setStatus(value));
    const unsubscribe = window.api.power.onChanged(setStatus);
    return () => {
      current = false;
      unsubscribe();
    };
  }, []);
  return status;
}

export function AppGeneralSettings() {
  const [autoUpdate, setAutoUpdate] = useSwitch('disableUpdates', { on: '0', off: '1', initial: true });
  const [readyAudio, setReadyAudio] = useSwitch('disableReadyAudio', { on: '0', off: '1', initial: true });
  const [keepAwake, setKeepAwake] = useSwitch('power:keepAwake', { on: '1', off: '0', initial: false });
  const [menuBar, setMenuBar] = useSwitch('menuBar:show', { on: '1', off: '0', initial: true });
  const [startAtLogin, setStartAtLogin] = useSwitch('ouid:startAtLogin', { on: '1', off: '0', initial: false });
  const awakeStatus = useKeepAwakeStatus();
  const [projectsFolder, setProjectsFolder] = useState<string | null>(null);
  useEffect(() => void window.api.getDefaultProjectsFolder().then(setProjectsFolder, logReadFailure), []);
  const [moveDialog, setMoveDialog] = useState<{
    newFolder: string;
    projects: AffectedProject[];
  } | null>(null);

  const toggleReadyAudio = async () => {
    // The notifications cache follows, so the change applies without a reload.
    if (await setReadyAudio(!readyAudio)) setReadyAudioDisabled(readyAudio);
  };

  const handleChangeProjectsFolder = async () => {
    const result = await window.api.showFolderPicker({
      title: 'Choose Projects Folder',
      buttonLabel: 'Choose',
      defaultPath: projectsFolder ?? undefined,
    });
    if (result.canceled || result.filePaths.length === 0) return;
    const newFolder = result.filePaths[0];

    // The main process owns the setting: it validates the folder, finds the
    // projects living in the current one, and commits when none are affected.
    const plan = await window.api.prepareProjectsFolderChange(newFolder);
    const { addToast } = useProjectStore.getState();
    if (plan.status === 'unchanged') return;
    if (plan.status === 'invalid') {
      addToast(plan.error ?? 'That folder cannot be used', 'error');
      return;
    }
    if (plan.status === 'committed') {
      setProjectsFolder(newFolder);
      addToast('Projects folder updated', 'success');
      return;
    }
    setMoveDialog({ newFolder, projects: plan.affected });
  };

  const handleMoveDialogClose = async (result: { action: ProjectsFolderChangeAction } | null) => {
    const dialog = moveDialog;
    setMoveDialog(null);
    if (!result || !dialog) return;
    const { addToast } = useProjectStore.getState();

    const outcome = await window.api.applyProjectsFolderChange(dialog.newFolder, result.action);
    for (const failure of outcome.failed) {
      addToast(`Could not ${result.action} ${failure.path}: ${failure.error}`, 'error');
    }
    if (outcome.moved.length > 0) {
      addToast(`Moved ${count(outcome.moved.length, 'project')}`, 'success');
    }
    if (result.action === 'forget') {
      const failed = new Set(outcome.failed.map((failure) => failure.path));
      const forgotten = dialog.projects.filter((project) => !failed.has(project.path));
      for (const project of forgotten) closeProjectTerminals(project.path);
      if (forgotten.length > 0) addToast(`Forgot ${count(forgotten.length, 'project')}`, 'info');
    }
    if (outcome.committed) {
      setProjectsFolder(dialog.newFolder);
    } else {
      addToast('The projects folder was not changed', 'info');
    }

    if (result.action !== 'keep') {
      const refreshed = await window.api.refreshProjects();
      useAppStore.getState().setProjects(refreshed);
      await useAppStore.getState().loadHomeRecents();
    }
  };

  return (
    <>
      <div className={PANEL}>
        <PathRow
          label="Projects folder"
          description="New projects are created here. Changing it lets you move or forget existing projects."
          value={projectsFolder}
          buttonLabel="Change…"
          onChoose={handleChangeProjectsFolder}
        />
        <ToggleRow
          label="Check for updates automatically"
          description="When off, Ouijit looks for new versions only when you choose Check for Updates…."
          checked={autoUpdate}
          onChange={() => void setAutoUpdate(!autoUpdate)}
        />
        <ToggleRow
          label="Play a sound when a task is ready"
          description="Plays a chime when a terminal returns to the ready state."
          checked={readyAudio}
          onChange={toggleReadyAudio}
        />
        <ToggleRow
          label="Keep awake while agents work"
          description={
            IS_MAC
              ? 'Stops this Mac from sleeping on its own while an agent here is working. Closing the lid still puts your Mac to sleep.'
              : 'Stops this computer from sleeping on its own while an agent here is working. Closing the lid still puts your computer to sleep.'
          }
          checked={keepAwake}
          onChange={() => void setKeepAwake(!keepAwake)}
        >
          {keepAwake && awakeStatus && <KeepAwakeLine status={awakeStatus} />}
        </ToggleRow>
        {IS_MAC && (
          <ToggleRow
            label="Show in menu bar while agents work"
            description="Lists what runs on each machine, and stops it all from there."
            checked={menuBar}
            onChange={() => void setMenuBar(!menuBar)}
          />
        )}
        {IS_MAC && (
          <ToggleRow
            label="Start at login"
            description="Starts Ouijit's background service when you log in, so chats come back after a restart."
            checked={startAtLogin}
            onChange={() => void setStartAtLogin(!startAtLogin)}
          />
        )}
        {IS_MAC && <FileAccessRow />}
      </div>
      {moveDialog && (
        <MoveProjectsDialog
          newFolder={moveDialog.newFolder}
          projects={moveDialog.projects}
          onClose={handleMoveDialogClose}
        />
      )}
    </>
  );
}

export function AppAppearanceSettings() {
  const [fontFamily, setFontFamily] = useSetting(
    'terminal:font-family',
    (stored) => stored ?? '',
    (value) => value,
  );
  const [fontSize, setFontSize] = useSetting<number | null>(
    'terminal:font-size',
    (stored) => {
      const parsed = parseFloat((stored ?? '').trim());
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    },
    (value) => (value == null ? '' : String(value)),
  );

  const commitFontFamily = async (value: string) => {
    const trimmed = value.trim();
    if (await setFontFamily(trimmed)) setTerminalFontFamily(trimmed || null);
  };

  const commitFontSize = async (value: number | null) => {
    if (await setFontSize(value)) setTerminalFontSize(value);
  };

  return (
    <>
      <ThemeSettingsSection />
      <section>
        <h2 className="text-sm font-semibold text-text-primary mb-4">Terminal</h2>
        <div className={PANEL}>
          <FontPickerRow
            label="Font family"
            description="Pick a monospace font. Falls back gracefully if not installed."
            value={fontFamily}
            defaultLabel="Iosevka Term Extended"
            onCommit={commitFontFamily}
          />
          <NumberRow
            label="Font size"
            description={`In pixels. Defaults to ${DEFAULT_TERMINAL_FONT_SIZE}.`}
            value={fontSize}
            placeholder={String(DEFAULT_TERMINAL_FONT_SIZE)}
            suffix="px"
            min={MIN_TERMINAL_FONT_SIZE}
            max={MAX_TERMINAL_FONT_SIZE}
            onCommit={commitFontSize}
          />
        </div>
      </section>
    </>
  );
}

interface PathRowProps {
  label: string;
  description: string;
  value: string | null;
  buttonLabel: string;
  onChoose: () => void;
}

function PathRow({ label, description, value, buttonLabel, onChoose }: PathRowProps) {
  return (
    <div className="flex items-center gap-4 px-4 py-3 hover:bg-ink/[0.02]">
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        <div className="text-xs text-text-tertiary mt-0.5">{description}</div>
        <div className="text-xs font-mono text-text-secondary mt-1.5 truncate" title={value ?? undefined}>
          {value ?? '…'}
        </div>
      </div>
      <button type="button" className="btn-secondary shrink-0" onClick={onChoose}>
        {buttonLabel}
      </button>
    </div>
  );
}

interface NumberRowProps {
  label: string;
  description: string;
  value: number | null;
  placeholder?: string;
  suffix?: string;
  min?: number;
  max?: number;
  onCommit: (value: number | null) => void;
}

function NumberRow({ label, description, value, placeholder, suffix, min, max, onCommit }: NumberRowProps) {
  const [draft, setDraft] = useState(value == null ? '' : String(value));
  const lastCommittedRef = useRef(draft);
  // Mirror props/draft into refs so the unmount cleanup can flush without
  // capturing stale closure values.
  const draftRef = useRef(draft);
  const onCommitRef = useRef(onCommit);
  const minRef = useRef(min);
  const maxRef = useRef(max);
  const valueRef = useRef(value);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  useEffect(() => {
    onCommitRef.current = onCommit;
    minRef.current = min;
    maxRef.current = max;
    valueRef.current = value;
  });

  useEffect(() => {
    const next = value == null ? '' : String(value);
    setDraft(next);
    lastCommittedRef.current = next;
  }, [value]);

  const commitDraft = (raw: string) => {
    if (raw === lastCommittedRef.current) return;
    lastCommittedRef.current = raw;
    const trimmed = raw.trim();
    if (!trimmed) {
      onCommitRef.current(null);
      return;
    }
    const parsed = parseFloat(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      // Reject invalid input — revert draft to last good value.
      const restored = valueRef.current == null ? '' : String(valueRef.current);
      setDraft(restored);
      lastCommittedRef.current = restored;
      return;
    }
    const clamped = Math.min(maxRef.current ?? parsed, Math.max(minRef.current ?? parsed, parsed));
    onCommitRef.current(clamped);
  };

  // Flush any pending edit if the row unmounts (e.g. user hits Escape to
  // close settings without first blurring the input).
  useEffect(() => {
    return () => {
      if (draftRef.current !== lastCommittedRef.current) {
        commitDraft(draftRef.current);
      }
    };
  }, []);

  return (
    <div className="flex items-center gap-4 px-4 py-3 hover:bg-ink/[0.02]">
      <div className="flex-1 min-w-0">
        <div className="text-sm text-text-primary">{label}</div>
        <div className="text-xs text-text-tertiary mt-0.5">{description}</div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <input
          type="number"
          inputMode="numeric"
          value={draft}
          placeholder={placeholder}
          min={min}
          max={max}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={(e) => commitDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="w-[5rem] px-3 py-1.5 text-sm bg-ink/[0.04] border border-ink/10 rounded-md text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent focus:ring-2 focus:ring-accent-light"
        />
        {suffix && <span className="text-xs text-text-tertiary">{suffix}</span>}
      </div>
    </div>
  );
}
