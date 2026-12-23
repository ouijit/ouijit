import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import { closeProjectTerminals } from '../terminal/terminalActions';
import { CARD, ROW_ACTION } from './sandboxStyles';

/** "its open terminal", "its 2 open terminals, 1 chat and 1 running script", or null with nothing open. */
function openSessions(displays: TerminalDisplayState[]): string | null {
  const chats = displays.filter((d) => d.surface === 'chat').length;
  const scripts = displays.flatMap((d) => d.panels).filter((p) => p.kind === 'runner' && p.status === 'running').length;
  const counts: [number, string][] = [
    [displays.length - chats, 'terminal'],
    [chats, 'chat'],
    [scripts, 'running script'],
  ];
  const parts = counts
    .filter(([n]) => n > 0)
    .map(([n, noun], i) => {
      const what = `${i === 0 && noun !== 'running script' ? 'open ' : ''}${noun}${n === 1 ? '' : 's'}`;
      return i === 0 && n === 1 ? what : `${n} ${what}`;
    });
  if (parts.length === 0) return null;
  const last = parts.pop()!;
  return `its ${parts.length > 0 ? `${parts.join(', ')} and ${last}` : last}`;
}

export function RemoveProjectRow({ projectPath }: { projectPath: string }) {
  const [confirming, setConfirming] = useState(false);
  const displays = useTerminalStore(
    useShallow((s) => (s.terminalsByProject[projectPath] ?? []).flatMap((id) => s.displayStates[id] ?? [])),
  );
  const ending = confirming ? openSessions(displays) : null;

  const remove = async () => {
    const result = await window.api.removeProject(projectPath);
    if (!result.success) {
      useProjectStore.getState().addToast('Could not remove the project', 'error');
      return;
    }
    closeProjectTerminals(projectPath);
    useAppStore.getState().select({ kind: 'none' });
    useAppStore.getState().setProjects(await window.api.refreshProjects());
  };

  return (
    <div className={CARD}>
      <div className="flex items-center gap-4 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm text-text-primary">Remove project</div>
          <div className="mt-0.5 text-xs text-text-tertiary">
            {ending ? `Ends ${ending} and takes it` : 'Takes it'} out of Ouijit with its tasks, chats, hooks and
            scripts. The folder stays on disk.
          </div>
        </div>
        {confirming ? (
          <>
            <button type="button" onClick={() => setConfirming(false)} className={ROW_ACTION}>
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void remove()}
              className="shrink-0 px-2 py-1 text-[11px] bg-transparent border-none text-error hover:opacity-80 transition-opacity duration-150"
            >
              Remove
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className={ROW_ACTION}>
            Remove…
          </button>
        )}
      </div>
    </div>
  );
}
