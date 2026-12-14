import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const OLD_NAME = 'ouijit.app';
const NAME = 'Ouijit.app';

/** LaunchServices does not look in hidden folders, and without it a privacy prompt names the bare executable. */
export function registerWithLaunchServices(app: string): void {
  if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) return;
  const child = spawn(LSREGISTER, ['-f', app], { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

/**
 * Renames the bundle `executable` runs from to Ouijit.app when it is still the
 * ouijit.app builds before it were called. Squirrel installs an update at the
 * old bundle's path, so the lowercase name outlives the update, and Finder and
 * System Settings name the app after the file.
 *
 * Only where the volume ignores case, so the path this process was started
 * from keeps resolving. Returns the bundle's new path, or null when it is left.
 */
export function capitalizeAppBundle(executable: string): string | null {
  const bundle = path.resolve(executable, '..', '..', '..');
  const parent = path.dirname(bundle);
  try {
    const entries = fs.readdirSync(parent);
    if (!entries.includes(OLD_NAME) || entries.includes(NAME)) return null;
    if (!fs.existsSync(path.join(parent, NAME))) return null;
    fs.renameSync(path.join(parent, OLD_NAME), path.join(parent, NAME));
    return path.join(parent, NAME);
  } catch {
    return null;
  }
}
