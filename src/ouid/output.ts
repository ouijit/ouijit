import * as fs from 'node:fs';
import * as path from 'node:path';
import koffi from 'koffi';
import { capOutput } from './launch';

const STARTS_KEPT = 20;

/** ouid's stdout and stderr: what Chromium, Electron and the helpers it starts print, FATALs included. */
export function ouidOutputPath(ouidDir: string): string {
  return path.join(ouidDir, 'ouid.out.log');
}

/**
 * Points this process's stdout and stderr at the output log when they lead
 * nowhere. An SMAppService launch agent's plist is sealed inside the signed
 * bundle and launchd does not expand `~` in it, so StandardErrorPath cannot
 * name a file in the user's Library, and the agent starts on /dev/null.
 */
export function keepOutput(ouidDir: string): void {
  const devNull = fs.statSync('/dev/null').rdev;
  const nowhere = [1, 2].filter((fd) => {
    try {
      const stat = fs.fstatSync(fd);
      return stat.isCharacterDevice() && stat.rdev === devNull;
    } catch {
      return true;
    }
  });
  if (nowhere.length === 0) return;
  fs.mkdirSync(ouidDir, { recursive: true });
  const file = ouidOutputPath(ouidDir);
  capOutput(file);
  const fd = fs.openSync(file, 'a', 0o600);
  const libc = koffi.load(process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6');
  const dup2 = libc.func('int dup2(int, int)');
  for (const target of nowhere) dup2(fd, target);
  fs.closeSync(fd);
}

function startsPath(ouidDir: string): string {
  return path.join(ouidDir, 'starts.json');
}

/** Notes that an ouid process started, so the app can tell a crash loop from a restart. */
export function recordStart(ouidDir: string, at = Date.now()): void {
  fs.mkdirSync(ouidDir, { recursive: true });
  fs.writeFileSync(startsPath(ouidDir), JSON.stringify([...readStarts(ouidDir), at].slice(-STARTS_KEPT)));
}

export function readStarts(ouidDir: string): number[] {
  try {
    const starts: unknown = JSON.parse(fs.readFileSync(startsPath(ouidDir), 'utf8'));
    return Array.isArray(starts) ? starts.filter((at): at is number => typeof at === 'number') : [];
  } catch {
    return [];
  }
}

const CRASH_LOOP_STARTS = 5;
const CRASH_LOOP_WINDOW_MS = 60_000;

/** Whether ouid has started often enough lately that it must be dying soon after each start. */
export function crashLooping(starts: number[], now = Date.now()): boolean {
  return starts.filter((at) => now - at < CRASH_LOOP_WINDOW_MS).length >= CRASH_LOOP_STARTS;
}
