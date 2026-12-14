import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Readable only with Full Disk Access, refused without a prompt; which ones exist depends on the macOS release. */
const ONLY_WITH_FULL_DISK_ACCESS = [
  ['Library', 'Application Support', 'com.apple.TCC', 'TCC.db'],
  ['Library', 'Safari'],
  ['Library', 'Containers', 'com.apple.stocks'],
];

/**
 * Whether this process has Full Disk Access, as far as macOS lets one tell
 * without asking: true if any of those reads, false if every one there is
 * refused. Trying also lists the process, switched off, in Full Disk Access.
 */
export function hasFullDiskAccess(home = os.homedir()): boolean {
  if (process.platform !== 'darwin') return true;
  let refused = false;
  for (const segments of ONLY_WITH_FULL_DISK_ACCESS) {
    const target = path.join(home, ...segments);
    try {
      if (fs.statSync(target).isDirectory()) fs.readdirSync(target);
      else fs.closeSync(fs.openSync(target, 'r'));
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') refused = true;
    }
  }
  return !refused;
}
