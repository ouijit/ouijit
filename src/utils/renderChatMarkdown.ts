import { Marked, type TokenizerAndRendererExtension, type TokenizerExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { LINK_PATTERN } from '../links/ouijitLink';
import { currentShikiTheme } from '../theme/shikiTheme';
import { getHighlighter } from './renderPlanMarkdown';

type Highlighter = Awaited<ReturnType<typeof getHighlighter>>;

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function codeBlock(text: string, lang: string | undefined, highlighter: Highlighter | null): string {
  let body = `<pre><code>${escape(text)}</code></pre>`;
  if (highlighter && lang && highlighter.getLoadedLanguages().includes(lang)) {
    try {
      body = highlighter.codeToHtml(text, { lang, theme: currentShikiTheme() });
    } catch {
      // Unhighlighted is still readable.
    }
  }
  const label = lang ? `<span>${escape(lang)}</span>` : '<span></span>';
  return `<div class="chat-code"><div class="chat-code-bar">${label}<button type="button" data-copy-code>Copy</button></div>${body}</div>`;
}

const BARE_LINK = new RegExp(`^${LINK_PATTERN.source}`);

/** GFM autolinks only http(s) and www, so a bare ouijit:// url needs its own. */
const ouijitAutolink: TokenizerAndRendererExtension = {
  name: 'ouijitLink',
  level: 'inline',
  start: (src) => src.indexOf('ouijit://'),
  tokenizer(src) {
    if (this.lexer.state.inLink) return undefined;
    const match = BARE_LINK.exec(src);
    return match ? { type: 'ouijitLink', raw: match[0] } : undefined;
  },
  renderer: (token) => `<a href="${escape(token.raw)}">${escape(token.raw)}</a>`,
};

const SPACED_LOCAL_IMAGE = /^!\[([^\]\n]*)\]\((\/[^()<>"\n]* [^()<>"\n]*?)(?: +"([^"\n]*)")? *\)/;

/** CommonMark ends a link destination at its first space, so an absolute path with one in it needs its own. */
const spacedLocalImage: TokenizerExtension = {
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

/** DOMPurify's own list of safe schemes, and ours. */
const ALLOWED_URI_REGEXP = /^(?:(?:(?:f|ht)tps?|mailto|tel|ouijit):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

const marked = new Marked({ gfm: true, breaks: true, async: false, extensions: [ouijitAutolink, spacedLocalImage] });

/** A paragraph of nothing but images, so it shows as a set rather than as text. */
function onlyImages(tokens: Tokens.Paragraph['tokens']): boolean {
  const images = tokens.filter((token) => token.type === 'image');
  return (
    images.length > 0 && tokens.every((token) => token.type === 'image' || !('text' in token) || !token.text.trim())
  );
}

/** Images on their own, one after another, are one set however many blank lines part them. */
const ADJACENT_SETS = /<\/div>\s*<div class="chat-images">/g;

function render(md: string, highlighter: Highlighter | null): string {
  if (!md.trim()) return '';
  const renderer = new marked.Renderer();
  renderer.code = ({ text, lang }: Tokens.Code) => codeBlock(text, lang?.split(/\s/)[0], highlighter);
  const paragraph = renderer.paragraph.bind(renderer);
  renderer.paragraph = (token: Tokens.Paragraph) =>
    onlyImages(token.tokens)
      ? `<div class="chat-images">${token.tokens
          .filter((t): t is Tokens.Image => t.type === 'image')
          .map((t) => renderer.image(t))
          .join('')}</div>`
      : paragraph(token);
  const raw = (marked.parse(md, { renderer }) as string).replace(ADJACENT_SETS, '');
  return DOMPurify.sanitize(raw, { ADD_ATTR: ['target', 'rel', 'data-copy-code'], ALLOWED_URI_REGEXP });
}

/** An agent's reply as HTML, without highlighting: cheap enough to rerun on every streamed chunk. */
export function renderChatMarkdown(md: string): string {
  return render(md, null);
}

/** The same, with code highlighted, for a reply that has finished streaming. */
export async function renderChatMarkdownHighlighted(md: string): Promise<string> {
  return render(md, await getHighlighter());
}
