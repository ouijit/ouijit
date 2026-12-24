import { useState, type CSSProperties } from 'react';
import { oklchHueChroma, projectIconColor } from '../utils/projectIcon';

export interface AvatarProject {
  name: string;
  iconColor?: string;
  iconUrl?: string;
  iconTransparent?: boolean;
}

/** Below this OKLCH chroma a color reads as gray, so it stays gray rather than taking on a hue. */
const GRAY_CHROMA = 0.04;

/** The color's hue at the theme's shared avatar lightness and chroma. */
function harmonized(color: string, role: 'ink' | 'fill', alpha = 1): string {
  const { hue, chroma } = oklchHueChroma(color);
  const c = chroma < GRAY_CHROMA ? '0.008' : `var(--avatar-${role}-c)`;
  return `oklch(var(--avatar-${role}-l) ${c} ${hue.toFixed(1)} / ${alpha})`;
}

function initial(name: string): string {
  return (name.match(/[a-z0-9]/i)?.[0] ?? '·').toUpperCase();
}

/**
 * A project's image, or its initial on a tint of its color. Drawn at 16px and scaled whole to
 * `size`, with the edges rounded to half pixels so they stay sharp at 1x and 2x.
 */
export function ProjectAvatar({ project, size = 16 }: { project: AvatarProject; size?: number }) {
  const [unreadableUrl, setUnreadableUrl] = useState<string | null>(null);
  const scale = size / 16;
  const edge = Math.max(0.5, Math.round(scale) / 2);
  const tile: CSSProperties = {
    width: size,
    height: size,
    borderRadius: 4.5 * scale,
    boxShadow: `0 ${edge}px ${2 * edge}px rgb(0 0 0 / var(--avatar-drop))`,
  };
  const lighting = (
    <span
      className="absolute inset-0 pointer-events-none rounded-[inherit]"
      style={{
        boxShadow: `inset 0 ${edge}px 0 rgb(255 255 255 / var(--avatar-hi)), inset 0 -${edge}px 0 rgb(0 0 0 / var(--avatar-lo))`,
        backgroundImage: 'linear-gradient(to bottom, rgb(255 255 255 / var(--avatar-sheen)), transparent 70%)',
      }}
    />
  );

  const iconUrl = project.iconUrl;
  if (iconUrl && iconUrl !== unreadableUrl) {
    return (
      <span
        aria-hidden="true"
        className="relative shrink-0 overflow-hidden flex items-center justify-center bg-surface"
        style={tile}
      >
        <img
          src={iconUrl}
          alt=""
          draggable={false}
          onError={() => setUnreadableUrl(iconUrl)}
          className={project.iconTransparent ? 'block w-3/4 h-3/4 object-contain' : 'block w-full h-full object-cover'}
        />
        {lighting}
      </span>
    );
  }

  const color = projectIconColor(project);
  return (
    <span
      aria-hidden="true"
      className="relative shrink-0 flex items-center justify-center"
      style={{ ...tile, background: harmonized(color, 'fill', 0.16) }}
    >
      {lighting}
      <span
        className="relative leading-none"
        style={
          {
            fontSize: 9 * scale,
            fontWeight: 650,
            color: harmonized(color, 'ink'),
            // Centers the capital's own height rather than the line box, which carries the descender.
            textBox: 'trim-both cap alphabetic',
          } as CSSProperties
        }
      >
        {initial(project.name)}
      </span>
    </span>
  );
}
