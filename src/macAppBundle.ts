import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** LaunchServices does not look in hidden folders, and without it a privacy prompt names the bare executable. */
export function registerWithLaunchServices(app: string): void {
  if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) return;
  const child = spawn(LSREGISTER, ['-f', app], { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}
