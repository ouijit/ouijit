import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from 'vitest';
import { jsonLines, tmpDir } from './ouid';

test("a fake's log is read a whole line at a time, leaving out a line still being appended", () => {
  const file = path.join(tmpDir('json-lines-'), 'received');
  expect(jsonLines(file)).toEqual([]);
  const second = JSON.stringify({ session: 'b', text: 'x'.repeat(5000) }) + '\n';
  fs.writeFileSync(file, JSON.stringify({ session: 'a', text: 'first' }) + '\n' + second.slice(0, 2618));
  expect(jsonLines(file)).toEqual([{ session: 'a', text: 'first' }]);
  fs.appendFileSync(file, second.slice(2618));
  expect(jsonLines<{ session: string }>(file).map((line) => line.session)).toEqual(['a', 'b']);
});
