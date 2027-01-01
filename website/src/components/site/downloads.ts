export const REPO = 'https://github.com/ouijit/ouijit';
const RELEASES = `${REPO}/releases/latest/download`;

export const DMG = `${RELEASES}/ouijit-darwin-arm64.dmg`;
export const DMG_INTEL = `${RELEASES}/ouijit-darwin-x64.dmg`;
export const LINUX_ZIP = `${RELEASES}/ouijit-linux-x64.zip`;
export const LINUX_INSTALL = 'curl -fsSL https://ouijit.com/install.sh | sh';
export const LINUX_DOCS = '/docs/#install-linux';

/** The inside of a Phosphor SVG, for an inline <svg> with our own attributes. */
export const inner = (raw: string) => /<svg[^>]*>([\s\S]*)<\/svg>/.exec(raw)?.[1] ?? '';
