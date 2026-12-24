import folderSimple from '@phosphor-icons/core/assets/regular/folder-simple.svg?raw';
import tray from '@phosphor-icons/core/assets/regular/tray.svg?raw';
import desktop from '@phosphor-icons/core/assets/regular/desktop.svg?raw';
import tag from '@phosphor-icons/core/assets/regular/tag.svg?raw';
import listChecks from '@phosphor-icons/core/assets/regular/list-checks.svg?raw';
import chatCircle from '@phosphor-icons/core/assets/regular/chat-circle.svg?raw';
import cloudSlash from '@phosphor-icons/core/assets/regular/cloud-slash.svg?raw';
import lightning from '@phosphor-icons/core/assets/regular/lightning.svg?raw';
import notePencil from '@phosphor-icons/core/assets/regular/note-pencil.svg?raw';

/**
 * Each view's icon, from Phosphor regular (the set src/utils/icons.ts uses), at the app's stroke weight.
 * Chats is chat-circle: the same round body and lower-left tail as the 3D bubble, drawn flat.
 */
const VIEW_ICONS: Record<string, string> = {
  projects: folderSimple,
  inbox: tray,
  machines: desktop,
  tags: tag,
  tasks: listChecks,
  chats: chatCircle,
  automations: lightning,
  // Not a view: 1.14's out-of-reach mark (T-660 adds it to iconMap), for the offline machine scene.
  'cloud-slash': cloudSlash,
  // Not a view: New chat in the window chrome row (add to iconMap).
  'note-pencil': notePencil,
};

const SVG_INNER_RE = /<svg[^>]*>([\s\S]*)<\/svg>/;

export function ViewIcon({ view, className = 'w-3.5 h-3.5' }: { view: string; className?: string }) {
  const inner = SVG_INNER_RE.exec(VIEW_ICONS[view] ?? '')?.[1] ?? '';
  return (
    <svg
      viewBox="0 0 256 256"
      fill="currentColor"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  );
}
