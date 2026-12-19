import { useEffect } from 'react';
import { useStack, useViewedStack } from '../../stores/terminalStore';
import { TerminalCard } from './TerminalCard';
import { setStackPositions } from './stackPositions';

export function TerminalCardStack({ stack }: { stack: string }) {
  const members = useStack(stack);
  const backCards = members.slice(1);
  useViewedStack(stack);

  useEffect(() => {
    setStackPositions([...backCards].reverse());
    return () => setStackPositions([]);
  });

  return (
    <div
      className="fixed right-4 bottom-4 z-[100] overflow-visible"
      style={{
        top: `calc(var(--content-top) + ${backCards.length * 24}px)`,
        left: 'calc(var(--sidebar-offset, 0px) + 16px)',
        transition: 'left var(--sidebar-slide), right var(--sidebar-slide), top var(--sidebar-slide)',
      }}
    >
      {/* Rendered in a fixed order and stacked by z-index: a node React moves
          to match a new order skips its transition and jumps into place. */}
      {members
        .map((ptyId, depth) => ({ ptyId, depth }))
        .sort((a, b) => a.ptyId.localeCompare(b.ptyId))
        .map(({ ptyId, depth }) => (
          <TerminalCard
            key={ptyId}
            ptyId={ptyId}
            depth={depth}
            stackPosition={depth === 0 ? undefined : backCards.length - depth + 1}
          />
        ))}
    </div>
  );
}
