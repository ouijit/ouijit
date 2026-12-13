const RELEASES = 'https://github.com/ouijit/ouijit/releases/latest/download';

export const DMG = `${RELEASES}/ouijit-darwin-arm64.dmg`;
export const DMG_INTEL = `${RELEASES}/ouijit-darwin-x64.dmg`;
export const LINUX_ZIP = `${RELEASES}/ouijit-linux-x64.zip`;

/** The inside of a Phosphor SVG, for an inline <svg> with our own attributes. */
export const inner = (raw: string) => /<svg[^>]*>([\s\S]*)<\/svg>/.exec(raw)?.[1] ?? '';
