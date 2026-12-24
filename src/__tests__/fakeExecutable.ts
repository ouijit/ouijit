import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const pool = path.resolve(__dirname, '../../node_modules/.cache/fake-executables');

function pooled(source: string, make: (partial: string) => void): string {
  const file = path.join(pool, createHash('sha256').update(source).digest('hex'));
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(pool, { recursive: true });
  const partial = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  make(partial);
  fs.renameSync(partial, file);
  return file;
}

/**
 * An executable script standing in for a real one. macOS checks each new
 * executable file the first time it runs, about 150ms apiece and one at a time
 * across the whole machine, so a script is written once and linked wherever a
 * test wants it. That holds only while its text is the same every run: take a
 * path from the environment or from `$0` rather than writing it in.
 */
export function writeFakeExecutable(file: string, script: string): void {
  if (script.includes(os.tmpdir())) throw new Error(`${path.basename(file)} has a temp path written into it`);
  if (process.platform !== 'darwin') {
    fs.writeFileSync(file, script, { mode: 0o755 });
    return;
  }
  fs.rmSync(file, { force: true });
  const kept = pooled(script, (partial) => fs.writeFileSync(partial, script, { mode: 0o555 }));
  fs.linkSync(kept, file);
}

/** The program `source` compiles to, kept between runs for the same reason. */
export function compiled(source: string): string {
  return pooled(source, (partial) => execFileSync('cc', ['-x', 'c', '-o', partial, '-'], { input: source }));
}
