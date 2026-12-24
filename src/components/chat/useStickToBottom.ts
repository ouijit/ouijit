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
 * Only the reader lets go: by opening something (`leaveBottom`), or by scrolling
 * up with a wheel, a key, a touch or a drag selecting text just before the view
 * moved. A resize, a reflow, or the card being hidden moves it too, and "how far
 * from the bottom" alone would read those as the reader leaving. Sending takes
 * hold again: what was sent, and the reply, are what the reader wants next.
 */
/** `nearTop` is told the reader is close to the top; true if it is drawing more there. */
export function useStickToBottom(loaded: boolean, lastSent: string | undefined, nearTop?: () => boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const lastHeight = useRef(0);
  const readerAt = useRef(-Infinity);
  const [away, setAway] = useState<Away>(HOME);
  const hideScrollbar = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set while earlier turns are being drawn above: how far from the bottom the reader was, to put them back there. */
  const fromBottom = useRef<number | null>(null);
  const onNearTop = useRef(nearTop);
  onNearTop.current = nearTop;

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
    // Two screens ahead, so the page is usually drawn before the reader reaches it and their scrolling runs on.
    if (el.scrollTop < el.clientHeight * 2 && fromBottom.current === null && onNearTop.current?.()) {
      fromBottom.current = el.scrollHeight - el.scrollTop;
    }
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

  // Once a page drawn above has been laid out, whether or not it took any room: the reader is put back
  // where they were, and what grew is above them, not news below.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || fromBottom.current === null) return;
    el.scrollTop = el.scrollHeight - fromBottom.current;
    fromBottom.current = null;
    lastTop.current = el.scrollTop;
    lastHeight.current = el.scrollHeight;
  });

  const sentBefore = useRef(lastSent);
  useLayoutEffect(() => {
    if (lastSent === sentBefore.current) return;
    sentBefore.current = lastSent;
    toBottom();
  }, [lastSent, toBottom]);

  const atBottom = useCallback(() => pinned.current, []);

  /**
   * For when the reader opens something further up, which following the bottom
   * would push out of sight. What the `opened` button showed below itself is
   * brought into view, as far as the button can go up without leaving it.
   */
  const leaveBottom = useCallback(
    (opened?: Element) => {
      pinned.current = false;
      const before = content.current?.scrollHeight ?? 0;
      requestAnimationFrame(() => {
        const el = ref.current;
        if (!el || !content.current) return;
        if (opened) {
          const view = el.getBoundingClientRect();
          const button = opened.getBoundingClientRect();
          // On the canvas a card is drawn scaled, which rects include and scroll positions do not.
          const scale = view.height / el.offsetHeight || 1;
          const below = (button.bottom - view.bottom) / scale + content.current.scrollHeight - before;
          el.scrollTop += Math.max(0, Math.min(below, (button.top - view.top) / scale));
        }
        onScroll();
      });
    },
    [onScroll],
  );

  return { ref, content, onScroll, away, toBottom, atBottom, leaveBottom };
}
