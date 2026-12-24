import * as fs from 'node:fs';
import * as path from 'node:path';

/** Puts `contents` at `file` at once, so nothing running it meanwhile, as another test run may, finds part of it. */
export function writeWhole(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}`;
  fs.writeFileSync(partial, contents);
  fs.renameSync(partial, file);
}
