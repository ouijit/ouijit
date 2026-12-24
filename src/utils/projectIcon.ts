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

/** A color's OKLCH hue in degrees and its chroma. */
export function oklchHueChroma(hex: string): { hue: number; chroma: number } {
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const greenRed = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const blueYellow = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    hue: ((Math.atan2(blueYellow, greenRed) * 180) / Math.PI + 360) % 360,
    chroma: Math.hypot(greenRed, blueYellow),
  };
}
