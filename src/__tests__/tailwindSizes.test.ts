import * as fs from 'node:fs';
import * as path from 'node:path';
import { compile } from 'tailwindcss';
import { expect, test } from 'vitest';

const SRC = path.resolve(__dirname, '..');

/** What Tailwind makes of each width named by size, given an entry stylesheet. */
async function widths(css: string): Promise<string[][]> {
  const { build } = await compile(css, {
    base: SRC,
    loadStylesheet: async (id, base) => {
      const file = id === 'tailwindcss' ? require.resolve('tailwindcss/index.css') : path.resolve(base, id);
      return {
        path: file,
        base: path.dirname(file),
        content: fs.readFileSync(file, 'utf8'),
      };
    },
  });
  const sizes = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'];
  const built = build(sizes.flatMap((size) => [`max-w-${size}`, `min-w-${size}`, `w-${size}`]));
  return [...built.matchAll(/^\s*\.((?:max-|min-)?w-\w+) \{\s*([^}]*?)\s*\}/gm)].map(([, name, rule]) => [name, rule]);
}

test('a width named by size is as wide as Tailwind says, whatever tokens the app defines', async () => {
  const stock = await widths("@import 'tailwindcss';");
  expect(stock).toHaveLength(21);
  expect(await widths(fs.readFileSync(path.join(SRC, 'tailwind.css'), 'utf8'))).toEqual(stock);
});
