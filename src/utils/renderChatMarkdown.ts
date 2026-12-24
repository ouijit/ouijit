import { Marked, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { LINK_PREFIX, LINK_SCHEME } from '../appIdentity';
import { LINK_PATTERN } from '../links/ouijitLink';
import { localImageFile, spacedLocalImage } from '../chat/localImages';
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
  start: (src) => src.indexOf(LINK_PREFIX),
  tokenizer(src) {
    if (this.lexer.state.inLink) return undefined;
    const match = BARE_LINK.exec(src);
    return match ? { type: 'ouijitLink', raw: match[0] } : undefined;
  },
  renderer: (token) => `<a href="${escape(token.raw)}">${escape(token.raw)}</a>`,
};

/** DOMPurify's own list of safe schemes, and ours. */
const ALLOWED_URI_REGEXP = new RegExp(
  `^(?:(?:(?:f|ht)tps?|mailto|tel):|${LINK_SCHEME}|[^a-z]|[a-z+.-]+(?:[^a-z+.\\-:]|$))`,
  'i',
);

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
  const image = renderer.image.bind(renderer);
  // A local file is read through ouid, from the chat's machine, rather than loaded by its path.
  renderer.image = (token: Tokens.Image) =>
    localImageFile(token.href)
      ? `<img data-local-src="${escape(token.href)}" alt="${escape(token.text)}"${token.title ? ` title="${escape(token.title)}"` : ''}>`
      : image(token);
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
