import { useCallback, useLayoutEffect, useRef, useState } from 'react';

const READER_SCROLL_MS = 500;
const READER_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/** How long the scrollbar stays after the reader stops scrolling. */
const SCROLLBAR_LINGER_MS = 1000;

export interface Away {
  /** More than a screen above the bottom, where the way back down is offered. */
  far: boolean;
  /** Output arrived below since the reader left the bottom. */
  unread: boolean;
}

const HOME: Away = { far: false, unread: false };

/**
 * Follow new output while the reader is at the bottom; leave them be once
 * they scroll up. Output grows between node events too, as a message is
 * revealed, so this follows the content's height rather than the nodes.
 *
 * Only the reader scrolling up lets go: a wheel, a key, a touch or a drag
 * selecting text just before the view moved. A resize, a reflow, or the card
 * being hidden moves it too, and "how far from the bottom" alone would read
 * those as the reader leaving. Sending takes hold again: what was sent, and
 * the reply, are what the reader wants next.
 */
export function useStickToBottom(loaded: boolean, lastSent: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const lastHeight = useRef(0);
  const readerAt = useRef(-Infinity);
  const [away, setAway] = useState<Away>(HOME);
  const hideScrollbar = useRef<ReturnType<typeof setTimeout> | null>(null);

  const measure = useCallback((grew: boolean) => {
    const el = ref.current;
    if (!el) return;
    const far = !pinned.current && el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight;
    setAway((before) => {
      const unread = !pinned.current && (before.unread || grew);
      return before.far === far && before.unread === unread ? before : { far, unread };
    });
  }, []);

  const toBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    pinned.current = true;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    setAway(HOME);
  }, []);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const byReader = performance.now() - readerAt.current < READER_SCROLL_MS;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (atBottom) pinned.current = true;
    else if (el.scrollTop < lastTop.current && byReader) pinned.current = false;
    lastTop.current = el.scrollTop;
    measure(false);
    if (byReader) {
      el.dataset.scrolling = '';
      if (hideScrollbar.current) clearTimeout(hideScrollbar.current);
      hideScrollbar.current = setTimeout(() => delete el.dataset.scrolling, SCROLLBAR_LINGER_MS);
    }
  }, [measure]);

  useLayoutEffect(() => {
    const el = ref.current;
    const inner = content.current;
    if (!el || !inner) return;
    const follow = () => {
      const grew = el.scrollHeight > lastHeight.current;
      lastHeight.current = el.scrollHeight;
      if (pinned.current) {
        el.scrollTop = el.scrollHeight;
        lastTop.current = el.scrollTop;
      }
      measure(grew);
    };
    const reading = () => (readerAt.current = performance.now());
    const onWheel = (event: WheelEvent) => event.deltaY !== 0 && reading();
    const onKey = (event: KeyboardEvent) => READER_SCROLL_KEYS.has(event.key) && reading();
    const onDrag = (event: PointerEvent) => event.buttons !== 0 && reading();
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchmove', reading, { passive: true });
    el.addEventListener('keydown', onKey);
    el.addEventListener('pointermove', onDrag, { passive: true });
    lastHeight.current = el.scrollHeight;
    follow();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(follow);
    observer?.observe(inner);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchmove', reading);
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('pointermove', onDrag);
      if (hideScrollbar.current) clearTimeout(hideScrollbar.current);
    };
  }, [loaded, measure]);

  const sentBefore = useRef(lastSent);
  useLayoutEffect(() => {
    if (lastSent === sentBefore.current) return;
    sentBefore.current = lastSent;
    toBottom();
  }, [lastSent, toBottom]);

  return { ref, content, onScroll, away, toBottom };
}
