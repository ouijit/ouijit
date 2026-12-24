import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getOuidDir } from '../paths';

/**
 * The hardware's own id, so a disk cloned onto another machine, or a VM made
 * from an image, does not answer with the original's identity.
 */
function machineId(): string {
  try {
    if (process.platform === 'darwin') {
      const out = execFileSync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { encoding: 'utf8' });
      return /"IOPlatformUUID" = "([^"]+)"/.exec(out)?.[1] ?? '';
    }
    return fs.readFileSync('/etc/machine-id', 'utf8').trim();
  } catch {
    return '';
  }
}

let id: string | null = null;

/** Which ouid this is: the same across restarts and updates, new on a rebuilt or cloned machine. */
export function ouidId(): string {
  if (id) return id;
  const file = path.join(getOuidDir(), 'identity.json');
  const machine = machineId();
  // An id the hardware's own could not be read to check is kept: ioreg can fail on a busy machine.
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: string; machine?: string };
    if (kept.id && (kept.machine === machine || !machine)) return (id = kept.id);
  } catch {
    // none yet
  }
  id = randomBytes(16).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id, machine }), { mode: 0o600 });
  return id;
}
