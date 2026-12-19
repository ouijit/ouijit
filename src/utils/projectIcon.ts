export const PROJECT_ICON_SCHEME = 'ouijit-icon';

export const MAX_PROJECT_ICON_MB = 10;
export const MAX_PROJECT_ICON_BYTES = MAX_PROJECT_ICON_MB * 1024 * 1024;
export const PROJECT_ICON_TOO_LARGE = `The image is over ${MAX_PROJECT_ICON_MB} MB`;
// Decoding happens on the main process; this keeps one image's pixels to about 200 MB.
export const MAX_PROJECT_ICON_MEGAPIXELS = 50;
export const MAX_PROJECT_ICON_PIXELS = MAX_PROJECT_ICON_MEGAPIXELS * 1_000_000;
export const PROJECT_ICON_TOO_MANY_PIXELS = `The image is over ${MAX_PROJECT_ICON_MEGAPIXELS} megapixels`;

/** Palette used both for generated colors and the manual color picker. */
export const PROJECT_ICON_COLORS = [
  '#FF6B6B',
  '#4ECDC4',
  '#45B7D1',
  '#96CEB4',
  '#FFEAA7',
  '#DDA0DD',
  '#98D8C8',
  '#F7DC6F',
  '#BB8FCE',
  '#85C1E9',
  '#F8B500',
  '#FF8C00',
  '#00CED1',
  '#9370DB',
  '#3CB371',
  '#FF69B4',
  '#20B2AA',
  '#778899',
  '#B8860B',
  '#5F9EA0',
];

/**
 * Generate a consistent color from a string (project name)
 */
export function stringToColor(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }

  return PROJECT_ICON_COLORS[Math.abs(hash) % PROJECT_ICON_COLORS.length];
}

/**
 * The icon color for a project: a manual override if set, otherwise the
 * color generated from the project name.
 */
export function projectIconColor(project: { name: string; iconColor?: string }): string {
  return project.iconColor ?? stringToColor(project.name);
}

// Not the theme's text tokens: those flip with the theme, and the icon's background doesn't.
const DARK_INK = '#1a1a1a';
const LIGHT_INK = '#fafafa';

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function projectIconInk(background: string): string {
  return contrastRatio(background, DARK_INK) >= contrastRatio(background, LIGHT_INK) ? DARK_INK : LIGHT_INK;
}

/**
 * Get initials from project name (up to 2 characters)
 */
export function getInitials(name: string): string {
  const words = name.replace(/[-_]/g, ' ').split(/\s+/).filter(Boolean);

  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  return name.slice(0, 2).toUpperCase();
}
