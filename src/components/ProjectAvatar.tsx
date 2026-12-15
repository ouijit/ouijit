import type { CSSProperties } from 'react';
import { getInitials, projectIconColor, projectIconInk } from '../utils/projectIcon';

export interface AvatarProject {
  name: string;
  iconColor?: string;
  iconUrl?: string;
}

/** A project's image, or its initials on its color when it has none. Size, radius and type size come from className. */
export function ProjectAvatar({
  project,
  className,
  shadow = '0 1px 2px rgba(0, 0, 0, 0.2)',
}: {
  project: AvatarProject;
  className: string;
  shadow?: string;
}) {
  if (project.iconUrl) {
    return (
      <span aria-hidden="true" className={`relative shrink-0 overflow-hidden ${className}`}>
        <img src={project.iconUrl} alt="" draggable={false} className="w-full h-full object-cover" />
        <span
          className="absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-ink/10"
          style={{ cornerShape: 'inherit' } as CSSProperties}
        />
      </span>
    );
  }
  const color = projectIconColor(project);
  return (
    <span
      aria-hidden="true"
      className={`shrink-0 flex items-center justify-center font-bold ${className}`}
      style={{ backgroundColor: color, color: projectIconInk(color), textShadow: shadow }}
    >
      {getInitials(project.name)}
    </span>
  );
}
