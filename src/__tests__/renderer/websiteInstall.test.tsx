import * as fs from 'node:fs';
import * as path from 'node:path';
import type { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';

/** The one this environment runs in. Its package can't be imported here in every Node the tests run on. */
const Page = (globalThis as unknown as { jsdom: JSDOM }).jsdom.constructor as typeof JSDOM;

const site = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../../website/src', file), 'utf8');

/** The docs' first page, as far as its markup, styles and inline scripts go. */
function docs(hash = '', { scripts = true, os = 'mac' } = {}): Document {
  const markup = site('pages/docs/index.astro')
    .replace(/^---[^]*?---/, '')
    .replace(/<script>[^]*?<\/script>/g, '');
  const styles = site('styles/pages/docs-index.css');
  const { window } = new Page(`<html data-os="${os}"><style>${styles}</style><body>${markup}`, {
    url: `https://ouijit.com/docs/${hash}`,
    runScripts: scripts ? 'dangerously' : undefined,
  });
  return window.document;
}

function shows(element: Element | null): boolean {
  if (!element) return true;
  if (element.hasAttribute('hidden')) return false;
  const style = element.ownerDocument.defaultView!.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && shows(element.parentElement);
}

test('the Linux download leads to an install command that shows, with the page’s scripts running or not', () => {
  const [closing] = site('components/site/Closing.astro').split('<script>');
  const [, hash] = /<a [^>]*href="\/docs\/(#[^"]+)"[^>]*>Linux<\/a>/.exec(closing) ?? [];

  const visible = (page: Document) => [...page.querySelectorAll('[role="tabpanel"]')].filter(shows);
  const plain = docs(hash, { scripts: false });
  expect(visible(plain).map((panel) => panel.id)).toEqual(['install-macos', 'install-linux']);
  expect(plain.querySelector(hash)!.textContent).toContain('{LINUX_INSTALL}');
  expect(shows(plain.querySelector('[role="tablist"]'))).toBe(false);

  for (const [page, shown] of [
    [docs(hash), 'install-linux'],
    [docs('', { os: 'linux' }), 'install-linux'],
    [docs(), 'install-macos'],
  ] as const) {
    expect(visible(page).map((panel) => panel.id)).toEqual([shown]);
    expect(shows(page.querySelector('[role="tablist"]'))).toBe(true);
  }
  const page = docs();
  page.getElementById('install-tab-linux')!.click();
  expect(visible(page).map((panel) => panel.id)).toEqual(['install-linux']);
});
