import { useState } from 'react';
import { count } from '../../analysis/advice';
import { useAppStore } from '../../stores/appStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTerminalStore, type TerminalDisplayState } from '../../stores/terminalStore';
import { closeProjectTerminals } from '../terminal/terminalActions';
import { CARD, ROW_ACTION } from './sandboxStyles';

/** "its open terminal", or "its 2 open terminals, 1 chat and 1 running script". Empty with nothing open. */
function whatEnds(displays: TerminalDisplayState[]): string {
  const chats = displays.filter((d) => d.surface === 'chat').length;
  const terminals = displays.length - chats;
  const scripts = displays.flatMap((d) => d.panels).filter((p) => p.kind === 'runner' && p.status === 'running').length;
  const parts = [
    ...(terminals > 0 ? [count(terminals, 'open terminal')] : []),
    ...(chats > 0 ? [count(chats, terminals > 0 ? 'chat' : 'open chat')] : []),
    ...(scripts > 0 ? [count(scripts, 'running script')] : []),
  ];
  const list = parts.join(', ').replace(/, ([^,]*)$/, ' and $1');
  return list && `its ${list.replace(/^1 /, '')}`;
}

export function RemoveProjectRow({ projectPath }: { projectPath: string }) {
  const [confirming, setConfirming] = useState(false);
  const ending = useTerminalStore((s) =>
    confirming ? whatEnds((s.terminalsByProject[projectPath] ?? []).flatMap((id) => s.displayStates[id] ?? [])) : '',
  );

  const remove = async () => {
    try {
      await window.api.removeProject(projectPath);
    } catch {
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
