/**
 * The site has no `marked`: this covers the GFM the fixtures use and emits the
 * markup the app's renderer does, so `.app-markdown` styles it the same.
 */
function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inline(text: string): string {
  const codes: string[] = [];
  let out = escape(text).replace(/`([^`]+)`/g, (_, code: string) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => codes[Number(i)]);
}

function codeBlock(text: string, lang: string): string {
  const label = lang ? `<span>${escape(lang)}</span>` : '<span></span>';
  return `<div class="chat-code"><div class="chat-code-bar">${label}<button type="button" data-copy-code>Copy</button></div><pre><code>${escape(text)}</code></pre></div>`;
}

const LIST_ITEM = /^\s*([-*]|\d+\.)\s+(.*)$/;

export function renderChatMarkdown(md: string): string {
  if (!md.trim()) return '';
  const lines = md.split('\n');
  const html: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^(```|~~~~)\s*(\S*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++]);
      i++;
      html.push(codeBlock(body.join('\n'), fence[2]));
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      html.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
      i++;
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[1]);
      const items: string[] = [];
      while (i < lines.length && LIST_ITEM.test(lines[i])) items.push(LIST_ITEM.exec(lines[i++])![2]);
      const tag = ordered ? 'ol' : 'ul';
      html.push(`<${tag}>${items.map((text) => `<li>${inline(text)}</li>`).join('')}</${tag}>`);
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !LIST_ITEM.test(lines[i]) &&
      !/^(```|~~~~|#{1,4}\s)/.test(lines[i])
    ) {
      paragraph.push(lines[i++]);
    }
    /* A paragraph of nothing but images is a set, as the app's renderer makes it. */
    if (paragraph.every((text) => /^\s*(!\[[^\]]*\]\([^)\s]+\)\s*)+$/.test(text))) {
      html.push(`<div class="chat-images">${paragraph.map(inline).join('')}</div>`);
      continue;
    }
    html.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
  }
  return html.join('');
}
