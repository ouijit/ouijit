import tokens from '../../../../../src/theme/tokens.css?raw';

/**
 * The app's light theme only exists as `:root[data-theme='light']`, so a tile
 * that stays dark on a light page has to put the dark values back on itself.
 * Read from the app's tokens so a token added there is covered here.
 */
function block(opener: string): string {
  const start = tokens.indexOf(opener);
  if (start < 0) throw new Error(`tokens.css has no ${opener} block`);
  const end = tokens.indexOf('\n}', start);
  return tokens.slice(start + opener.length, end);
}

function declarations(css: string): Map<string, string> {
  const out = new Map<string, string>();
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of clean.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  return out;
}

export function darkScopeCss(selector: string): string {
  const dark = new Map([...declarations(block('@theme {')), ...declarations(block(':root {'))]);
  const light = declarations(block(":root[data-theme='light'] {"));
  const lines = [...light.keys()].filter((k) => dark.has(k)).map((k) => `${k}: ${dark.get(k)};`);
  return `${selector} { color-scheme: dark; ${lines.join(' ')} }`;
}
