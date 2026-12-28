import { marked, type Token, type Tokens } from 'marked';
import DOMPurify from 'dompurify';
import { createHighlighter } from 'shiki';
import type { BundledLanguage, HighlighterGeneric, BundledTheme } from 'shiki';
import mermaid from 'mermaid';
import log from 'electron-log/renderer';
import { linkifyFilePaths } from './linkifyFilePaths';
import { getResolvedTheme } from '../theme/themeManager';
import { SHIKI_THEMES, currentShikiTheme } from '../theme/shikiTheme';

const planRenderLog = log.scope('planRender');

const PRELOADED_LANGS: BundledLanguage[] = [
  'typescript',
  'javascript',
  'tsx',
  'jsx',
  'json',
  'css',
  'html',
  'markdown',
  'python',
  'rust',
  'go',
  'yaml',
  'toml',
  'bash',
  'sql',
  'ruby',
  'swift',
  'c',
  'cpp',
  'java',
  'diff',
];

let highlighterPromise: Promise<HighlighterGeneric<BundledLanguage, BundledTheme>> | null = null;

export function getHighlighter() {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [SHIKI_THEMES.dark, SHIKI_THEMES.light],
      langs: PRELOADED_LANGS,
    }).catch((err) => {
      highlighterPromise = null;
      throw err;
    });
  }
  return highlighterPromise;
}

let mermaidTheme: 'dark' | 'default' | null = null;
let mermaidCounter = 0;

const MERMAID_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, system-ui, sans-serif';

function ensureMermaid(): void {
  // Re-initialize when the app theme flipped since the last render; the plan
  // panel re-renders markdown on theme changes, so diagrams follow along.
  const theme = getResolvedTheme() === 'light' ? 'default' : 'dark';
  if (mermaidTheme === theme) return;
  mermaid.initialize({
    startOnLoad: false,
    theme,
    layout: 'dagre',
    look: 'classic',
    securityLevel: 'strict',
    fontFamily: MERMAID_FONT_FAMILY,
    // Render labels as native SVG <text> elements rather than <foreignObject>
    // wrappers around HTML. Keeps DOMPurify config trivial and dodges the
    // namespace edge cases that strip child content of foreignObject.
    htmlLabels: false,
    // The default pads short labels to 120px, which shrinks a whole diagram to fit the panel.
    flowchart: { minNodeWidth: 0 },
  });
  mermaidTheme = theme;
}

async function renderMermaidBlock(source: string): Promise<string | null> {
  ensureMermaid();
  const id = `mermaid-${Date.now()}-${++mermaidCounter}`;
  // Mermaid measures layout against a real DOM node. Owning the container lets
  // us guarantee cleanup instead of chasing scratch elements mermaid creates.
  const container = document.createElement('div');
  container.style.cssText = 'position:absolute;left:-9999px;top:-9999px;visibility:hidden;';
  document.body.appendChild(container);
  try {
    const { svg } = await mermaid.render(id, source, container);
    return svg;
  } catch (err) {
    planRenderLog.warn('mermaid render failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  } finally {
    container.remove();
  }
}

function isCodeToken(token: Token): token is Tokens.Code {
  return token.type === 'code';
}

function collectMermaidTokens(tokens: Token[], out: Tokens.Code[]): void {
  for (const token of tokens) {
    if (isCodeToken(token) && token.lang === 'mermaid') {
      out.push(token);
      continue;
    }
    const nested = (token as { tokens?: Token[] }).tokens;
    if (nested) collectMermaidTokens(nested, out);
  }
}

async function preRenderMermaid(tokens: Token[], svgs: Map<string, string>): Promise<void> {
  const codeTokens: Tokens.Code[] = [];
  collectMermaidTokens(tokens, codeTokens);
  if (codeTokens.length === 0) return;

  const svgResults = await Promise.all(codeTokens.map((t) => renderMermaidBlock(t.text)));

  codeTokens.forEach((token, i) => {
    const svg = svgResults[i];
    if (!svg) return;
    const placeholder = `__OUIJIT_MERMAID_${svgs.size}__`;
    svgs.set(placeholder, svg);
    token.text = placeholder;
    token.lang = 'mermaid-rendered';
  });
}

const URL_SCHEME_RE = /^([a-z][a-z0-9+.-]*:|\/\/)/i;
const SRCSET_CANDIDATE_RE = /([^\s,]\S*[^\s,])(\s+[^,]+)?/g;

type LoadLocalImage = (src: string) => Promise<string | null>;

function hasLocalCandidate(srcset: string): boolean {
  return Array.from(srcset.matchAll(SRCSET_CANDIDATE_RE)).some(([candidate]) => !URL_SCHEME_RE.test(candidate));
}

async function inlineSrcset(srcset: string, loadLocalImage: LoadLocalImage): Promise<string> {
  const candidates = await Promise.all(
    Array.from(srcset.matchAll(SRCSET_CANDIDATE_RE), async ([candidate, src, descriptor = '']) => {
      if (URL_SCHEME_RE.test(src)) return candidate;
      const url = await loadLocalImage(src).catch((): null => null);
      return url && url + descriptor;
    }),
  );
  return candidates.filter(Boolean).join(', ');
}

/** Media queries follow the system's theme, which the app's can differ from. */
async function showThemeVariants(root: ParentNode, loadLocalImage: LoadLocalImage): Promise<void> {
  const theme = getResolvedTheme();
  for (const img of root.querySelectorAll('img')) {
    const only = /#gh-(light|dark)-mode-only$/.exec(img.getAttribute('src') ?? '')?.[1];
    if (only && only !== theme) img.remove();
  }
  await Promise.all(
    Array.from(root.querySelectorAll('source[media][srcset]'), async (source) => {
      const media = source.getAttribute('media')!;
      const resolved = media.replace(/\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi, (_, scheme: string) =>
        scheme.toLowerCase() === theme ? '(min-width: 0)' : '(max-width: 0)',
      );
      if (resolved === media) return;
      source.setAttribute('media', resolved);
      source.setAttribute('srcset', await inlineSrcset(source.getAttribute('srcset')!, loadLocalImage));
    }),
  );
}

async function inlineLocalImages(root: ParentNode, loadLocalImage: LoadLocalImage): Promise<void> {
  // The browser picks a srcset candidate over the img's src, so a local one has to go for the inlined src to show.
  for (const el of root.querySelectorAll('img[srcset], source[srcset]')) {
    if (hasLocalCandidate(el.getAttribute('srcset')!)) el.removeAttribute('srcset');
  }
  await Promise.all(
    Array.from(root.querySelectorAll('img'), async (img) => {
      const src = img.getAttribute('src');
      if (!src || URL_SCHEME_RE.test(src)) return;
      const url = await loadLocalImage(src).catch((): null => null);
      // A relative src left in place would resolve against the app's own page.
      if (url) img.setAttribute('src', url);
      else img.removeAttribute('src');
    }),
  );
}

export async function renderPlanMarkdown(md: string, loadLocalImage: LoadLocalImage): Promise<string> {
  const hl = await getHighlighter();

  const tokens = marked.lexer(md, { gfm: true });
  const mermaidSvgs = new Map<string, string>();
  await preRenderMermaid(tokens, mermaidSvgs);

  const renderer = new marked.Renderer();
  renderer.code = ({ text, lang }: Tokens.Code) => {
    if (lang === 'mermaid-rendered' && mermaidSvgs.has(text)) {
      return `<div class="mermaid-diagram">${mermaidSvgs.get(text)}</div>`;
    }
    if (lang && hl.getLoadedLanguages().includes(lang)) {
      try {
        return hl
          .codeToHtml(text, { lang, theme: currentShikiTheme() })
          .replace('<pre class="shiki', '<pre class="shiki glass-bevel');
      } catch {
        // Fall through to plain code block
      }
    }
    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<pre class="glass-bevel"><code>${escaped}</code></pre>`;
  };

  const rawHtml = marked.parser(tokens, { renderer }) as string;
  const linkedHtml = linkifyFilePaths(rawHtml);
  // A template's content is inert, so an image in it loads nothing before its src is rewritten.
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(linkedHtml);
  await showThemeVariants(template.content, loadLocalImage);
  await inlineLocalImages(template.content, loadLocalImage);
  return template.innerHTML;
}
