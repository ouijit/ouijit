import { Tint } from '../avatars/tints';
import ouijitIcon from './icons/ouijit.png';
import mezaIcon from './icons/meza.png';
import amuletIcon from './icons/amulet.png';

/** The real images these projects use in Ouijit (copied from project-icons, mapped via `ouijit project list`). */
const REAL_ICONS: Record<string, string> = { ouijit: ouijitIcon, meza: mezaIcon, amulet: amuletIcon };

/** Depth 2 with the real icons; a transparent image sits inset on --color-surface. */
export function ProjectIcon({ project }: { project: { name: string; iconColor?: string; iconUrl?: string } }) {
  return <Tint project={{ ...project, iconUrl: project.iconUrl ?? REAL_ICONS[project.name] }} id="d2" />;
}
