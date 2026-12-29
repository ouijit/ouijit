import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';

test('the Linux download is a link to the install command where the page’s script does not run', () => {
  const site = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../website/src', file), 'utf8');
  const [markup] = site('components/site/Closing.astro').split('<script>');
  const [, page, id] = /<a [^>]*href="\/([^"#]+)\/#([^"]+)"[^>]*>Linux<\/a>/.exec(markup) ?? [];
  const [panel] = new RegExp(`id="${id}"[^]*?</div>`).exec(site(`pages/${page}/index.astro`)) ?? [];
  expect(panel).toContain('{LINUX_INSTALL}');
});
