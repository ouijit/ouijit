import { useTerminalStore } from '../../stores/terminalStore';
import { terminalInstances } from './terminalRegistry';
import { XTermContainer } from './XTermContainer';
import { Icon } from './Icon';

interface RunnerPanelProps {
  ptyId: string;
  panelId: string;
  onRestart: () => void;
}

export function RunnerPanel({ ptyId, panelId, onRestart }: RunnerPanelProps) {
  const panel = useTerminalStore((s) => s.displayStates[ptyId]?.panels.find((p) => p.id === panelId));
  const instance = terminalInstances.get(ptyId);
  const runner = instance?.runnerChildren.get(panelId);
  const runnerPtyId = runner?.ptyId;
  const shell = panel?.kind === 'runner' && !!panel.shell;
  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="relative flex-1 overflow-hidden min-h-0 px-3 pb-3">
        {runnerPtyId ? (
          <XTermContainer ptyId={runnerPtyId} className="runner-xterm-container w-full h-full overflow-hidden" />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-ink/40">
            <div className="font-mono text-sm">{shell ? 'Shell exited' : 'Runner stopped'}</div>
            <button
              className="px-3 py-1 rounded-md bg-ink/10 hover:bg-ink/15 text-ink/80 text-xs border-none transition-colors flex items-center gap-1.5 [&>svg]:w-3.5 [&>svg]:h-3.5"
              onClick={(e) => {
                e.stopPropagation();
                onRestart();
              }}
            >
              <Icon name="arrow-counter-clockwise" />
              {shell ? 'Open again' : 'Restart'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
