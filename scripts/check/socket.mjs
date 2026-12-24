import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** This worktree's, in a folder only this user can open: a socket's path has to fit in 104 characters. */
export function socketPath() {
  const folder = path.join(os.tmpdir(), `ouijit-check-${process.getuid?.() ?? ''}`);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { uid, mode } = fs.statSync(folder);
  if (process.getuid && (uid !== process.getuid() || (mode & 0o077) !== 0))
    throw new Error(`${folder} is open to others`);
  return path.join(folder, `${createHash('sha256').update(ROOT).digest('hex').slice(0, 16)}.sock`);
}
