import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';

const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? files(full) : /\.(ts|mjs|js)$/.test(entry.name) ? [full] : [];
  });

test('the suite reaches ouid only through its socket, its HTTP API and the CLI, never its source', () => {
  const offenders = files(__dirname).flatMap((file) =>
    [...fs.readFileSync(file, 'utf8').matchAll(/(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g)]
      .map((match) => match[1])
      .filter(
        (spec) =>
          spec.startsWith('.') && path.resolve(path.dirname(file), spec).startsWith(path.resolve(__dirname, '../src')),
      )
      .map((spec) => `${path.relative(__dirname, file)}: ${spec}`),
  );
  expect(offenders).toEqual([]);
});
