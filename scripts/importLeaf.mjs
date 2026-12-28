import * as fs from 'node:fs';
import { transformSync } from 'esbuild';

/** Imports a TypeScript module that itself imports nothing. */
export function importLeaf(file) {
  const { code } = transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm' });
  return import(`data:text/javascript,${encodeURIComponent(code)}`);
}
