import { useEffect, type RefObject } from 'react';
import { Icon } from '../terminal/Icon';
import { Tooltip } from '../ui/Tooltip';
import type { Away } from './useStickToBottom';

const isMac = navigator.platform.toLowerCase().includes('mac');
const SHORTCUT = isMac ? '⌘↓' : 'Ctrl+↓';

/** In a field, ⌘↓ moves the caret to the end; only once it is there, with nothing selected, is the key free. */
function caretAtEnd(target: Element | null): boolean {
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
    return target.selectionStart === target.value.length && target.selectionEnd === target.value.length;
  }
  return !(target instanceof HTMLElement && target.isContentEditable);
}

/**
 * ⌘↓ takes the chat that has focus to its latest, or the chat on screen when
 * nothing does.
 */
function useJumpKey(root: RefObject<HTMLElement | null>, jump: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowDown' || !(isMac ? event.metaKey : event.ctrlKey) || event.shiftKey || event.altKey) {
        return;
      }
      const el = root.current;
      if (!el || el.getClientRects().length === 0) return;
      const active = document.activeElement;
      const here = active && active !== document.body ? el.contains(active) : true;
      if (!here || !caretAtEnd(active)) return;
      event.preventDefault();
      jump();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [root, jump]);
}

/** The way back down from far up a chat, with a dot once something new is waiting there. */
export function JumpToLatest({
  away,
  onJump,
  root,
}: {
  away: Away;
  onJump: () => void;
  root: RefObject<HTMLElement | null>;
}) {
  useJumpKey(root, onJump);
  if (!away.far) return null;
  const label = away.unread ? 'Jump to new messages' : 'Jump to latest';
  return (
    <div className="absolute bottom-full right-4 mb-3 z-20">
      <Tooltip
        text={
          <>
            {label} <kbd className="ml-1 font-sans opacity-60">{SHORTCUT}</kbd>
          </>
        }
        placement="left"
      >
        <button
          type="button"
          aria-label={label}
          onClick={onJump}
          className="raised-badge glass-bevel relative w-8 h-8 rounded-full flex items-center justify-center text-text-secondary hover:text-text-primary transition-colors duration-100"
        >
          <Icon name="arrow-down" className="w-3.5 h-3.5" />
          {away.unread && (
            <span
              className="absolute -top-px -right-px w-2 h-2 rounded-full"
              style={{ background: 'var(--color-status-unread)' }}
            />
          )}
        </button>
      </Tooltip>
    </div>
  );
}
