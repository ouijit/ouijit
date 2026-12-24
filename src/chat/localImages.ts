import { Marked, type Token, type TokenizerExtension } from 'marked';

const SPACED_LOCAL_IMAGE = /^!\[([^\]\n]*)\]\((\/[^()<>"\n]* [^()<>"\n]*?)(?: +"([^"\n]*)")? *\)/;

/** CommonMark ends a link destination at its first space, so an absolute path with one in it needs its own. */
export const spacedLocalImage: TokenizerExtension = {
  name: 'spacedLocalImage',
  level: 'inline',
  start: (src) => src.indexOf('!['),
  tokenizer(src) {
    const match = SPACED_LOCAL_IMAGE.exec(src);
    if (!match) return undefined;
    const [raw, text, href, title] = match;
    return { type: 'image', raw, href, title: title ?? null, text, tokens: this.lexer.inlineTokens(text) };
  },
};

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The file an image's href names on the chat's machine, or null for one that is not a local file. */
export function localImageFile(href: string): string | null {
  if (href.startsWith('file://')) return URL.canParse(href) ? decoded(new URL(href).pathname) : null;
  if (href.startsWith('/') && !href.startsWith('//')) return decoded(href.replace(/[?#].*$/, ''));
  return null;
}

const lexer = new Marked({ gfm: true, async: false, extensions: [spacedLocalImage] });

/** Every absolute path a reply shows as an image, as written. */
export function localImagePaths(markdown: string): string[] {
  const found = new Set<string>();
  lexer.walkTokens(lexer.lexer(markdown), (token: Token) => {
    if (token.type === 'image' && localImageFile(token.href)) found.add(token.href);
  });
  return [...found];
}
