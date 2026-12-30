import { useState, type ReactNode } from 'react';
import { useWaitingStore, type Waiting } from '../../stores/waitingStore';
import { useTerminalStore } from '../../stores/terminalStore';
import { focusTerminal } from '../navigation';
import { isHomeChat } from '../../stores/homeChatStore';
import { openHomeChat } from '../chat/homeChatActions';
import { Icon } from '../terminal/Icon';
import { useAsker } from './WaitingDialog';
import { usePlaceToGo, useToasted } from './placement';
import { Stepper } from './WaitingArea';
import { moveTitle, useMovesOwnTask, useTaskName, waitingActions } from './waitingCopy';

/**
 * What agents left that is shown nowhere on screen, until it is answered or its
 * toast is closed: one at a time.
 */
export function WaitingToasts() {
  const items = useToasted();
  const [index, setIndex] = useState(0);
  const shown = Math.max(0, Math.min(index, items.length - 1));
  const item = items[shown];
  if (!item) return null;
  return (
    <WaitingToast
      key={item.id}
      item={item}
      stepper={items.length > 1 && <Stepper at={shown} count={items.length} onStep={setIndex} />}
    />
  );
}

/** A move to Done outlasts the card that asked, which it closes. */
function useIsOpen(id: string): boolean {
  const card = useTerminalStore((s) => id in s.displayStates);
  return card || isHomeChat(id);
}

const pill =
  'shrink-0 px-2.5 py-1 text-xs font-medium rounded-full transition-colors duration-150 [-webkit-app-region:no-drag]';

function WaitingToast({ item, stepper }: { item: Waiting; stepper: ReactNode }) {
  const asker = useAsker(item.from);
  const taskName = useTaskName(item);
  const ownTask = useMovesOwnTask(item);
  const { hideToast } = useWaitingStore.getState();
  const place = usePlaceToGo(item);
  const askerOpen = useIsOpen(item.from);
  const placeOpen = useIsOpen(place);
  const actions = waitingActions(item);
  const run = actions.at(-1)!;

  return (
    <div
      role="status"
      className="glass-bevel animate-toast-in pointer-events-auto relative flex flex-col gap-2 w-[360px] max-w-[90vw] py-2.5 pl-3 pr-2.5 rounded-[14px] border border-bezel text-sm text-text-primary"
      style={{
        background: 'var(--color-surface)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        boxShadow: 'var(--shadow-toast)',
      }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-1.5 h-1.5 rounded-full bg-status-unread shrink-0" />
        <span className="flex-1 min-w-0 truncate font-semibold">
          {item.kind === 'ask' ? asker.name : moveTitle(item, taskName)}
        </span>
        {item.kind === 'ask' && asker.number && (
          <span className="shrink-0 font-mono text-xs text-text-tertiary">{asker.number}</span>
        )}
        {stepper}
        <button
          className="shrink-0 flex items-center justify-center w-5 h-5 rounded-full text-text-tertiary hover:text-text-secondary hover:bg-ink/[0.06] transition-colors duration-150 [-webkit-app-region:no-drag]"
          onClick={() => hideToast(item.id)}
          aria-label="Close"
        >
          <Icon name="x" className="w-3 h-3" />
        </button>
      </div>
      <div className="pl-3.5 truncate text-xs text-text-secondary">
        {item.kind === 'ask' ? (
          <span className="font-mono">{item.ask.command}</span>
        ) : ownTask || !askerOpen ? (
          item.hookName || 'Hook'
        ) : (
          `${item.hookName || 'Hook'}, from ${asker.name}`
        )}
      </div>
      <div className="pl-3.5 flex items-center gap-1.5">
        <button className={`${pill} bg-accent text-accent-ink hover:bg-accent-hover`} onClick={run.act}>
          {run.label}
        </button>
        {item.kind === 'move' && (
          <button className={`${pill} bg-ink/[0.08] hover:bg-ink/[0.12]`} onClick={actions[0].act}>
            {actions[0].label}
          </button>
        )}
        {placeOpen && (
          <button
            className={`${pill} bg-ink/[0.08] hover:bg-ink/[0.12]`}
            onClick={() => void (isHomeChat(place) ? openHomeChat(place) : focusTerminal(place))}
          >
            Go to
          </button>
        )}
      </div>
    </div>
  );
}
