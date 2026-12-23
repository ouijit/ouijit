import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react';
import { renderChatMarkdown, renderChatMarkdownHighlighted } from '../../utils/renderChatMarkdown';
import { LINK_SCHEME } from '../../appIdentity';
import { openLink } from '../../links/openLink';
import { ImageViewer } from './ImageViewer';
import { justifyImageSets } from './justifiedImages';

function handleClick(event: MouseEvent<HTMLDivElement>): void {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>(`a[href^="${LINK_SCHEME}//"]`);
  if (link) {
    event.preventDefault();
    void openLink(link.getAttribute('href')!);
    return;
  }
  copyCode(event);
}

function copyCode(event: MouseEvent<HTMLDivElement>): void {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy-code]');
  const code = button?.closest('.chat-code')?.querySelector('pre')?.textContent;
  if (!button || code == null) return;
  void navigator.clipboard.writeText(code).then(() => {
    button.textContent = 'Copied';
    setTimeout(() => (button.textContent = 'Copy'), 1200);
  });
}

/**
 * A local image is almost always a screenshot taken on this screen, at its
 * pixel density, so it shows at the size it was on screen rather than at
 * twice that. Images from the web keep their own size.
 */
function atScreenSize(root: HTMLElement | null): (() => void) | void {
  if (!root || window.devicePixelRatio <= 1) return;
  // In a set, justifyImageSets sizes each image instead.
  const images = [...root.querySelectorAll('img')].filter(
    (img) => img.hasAttribute('data-local-src') && img.parentElement?.querySelectorAll(':scope > img').length === 1,
  );
  const fit = (img: HTMLImageElement) => {
    if (img.naturalWidth) img.style.maxWidth = `min(100%, ${img.naturalWidth / window.devicePixelRatio}px)`;
  };
  for (const img of images) {
    if (img.complete && img.naturalWidth) fit(img);
    else img.addEventListener('load', () => fit(img), { once: true });
  }
}

/** The chat a reply is in, whose machine its local images are read from. */
export const ChatSessionContext = createContext<string | null>(null);

/** A kept copy is named for its content, so the last few read are reused as they scroll back into view. */
const keptReads = new Map<string, Promise<string | null>>();
const KEPT_READS = 32;

function readKept(sessionId: string, name: string): Promise<string | null> {
  let read = keptReads.get(name);
  if (read) keptReads.delete(name);
  else read = window.api.chat.keptImage(sessionId, name).catch(() => null);
  keptReads.set(name, read);
  if (keptReads.size > KEPT_READS) keptReads.delete(keptReads.keys().next().value!);
  return read;
}

/**
 * Shows each local image a reply names: the copy it kept when it finished, or,
 * while it streams or where it kept none, the file as it is now, read once for
 * as long as the reply is on screen.
 */
function useLocalImages(
  root: RefObject<HTMLDivElement | null>,
  html: string,
  images: Record<string, string> | undefined,
): void {
  const sessionId = useContext(ChatSessionContext);
  const liveReads = useRef(new Map<string, Promise<string | null>>());
  useEffect(() => {
    if (!root.current || !sessionId) return;
    let current = true;
    for (const img of root.current.querySelectorAll<HTMLImageElement>('img[data-local-src]')) {
      const href = img.dataset.localSrc!;
      const name = images?.[href];
      let read = name ? readKept(sessionId, name) : liveReads.current.get(href);
      if (!read) {
        read = window.api.chat.localImage(sessionId, href).catch(() => null);
        liveReads.current.set(href, read);
      }
      void read.then((url) => {
        if (current && url) img.src = url;
      });
    }
    return () => {
      current = false;
    };
  }, [root, html, images, sessionId]);
}

/** A reply rendered as it streams, then with its code highlighted once it is complete. */
export function ChatMarkdown({
  text,
  complete,
  images,
}: {
  text: string;
  complete: boolean;
  images?: Record<string, string>;
}) {
  const plain = useMemo(() => renderChatMarkdown(text), [text]);
  const [highlighted, setHighlighted] = useState<{ text: string; html: string } | null>(null);

  useEffect(() => {
    if (!complete || !text.includes('```')) return;
    let current = true;
    void renderChatMarkdownHighlighted(text).then((html) => current && setHighlighted({ text, html }));
    return () => {
      current = false;
    };
  }, [text, complete]);

  const html = highlighted?.text === text ? highlighted.html : plain;
  const ref = useRef<HTMLDivElement>(null);
  const [viewing, setViewing] = useState<{ srcs: string[]; start: number } | null>(null);
  useEffect(() => atScreenSize(ref.current), [html]);
  useEffect(() => justifyImageSets(ref.current), [html]);
  useLocalImages(ref, html, images);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const image = (event.target as HTMLElement).closest('img');
    if (!image) return handleClick(event);
    const set = [...(image.closest('.chat-images') ?? image.parentElement!).querySelectorAll('img')];
    setViewing({ srcs: set.map((img) => img.src), start: set.indexOf(image) });
  };

  if (!html) return null;
  return (
    <>
      <div
        ref={ref}
        className="app-markdown chat-markdown text-sm text-text-primary leading-relaxed break-words"
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {viewing && <ImageViewer srcs={viewing.srcs} start={viewing.start} onClose={() => setViewing(null)} />}
    </>
  );
}
