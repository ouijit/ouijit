/** How this copy of the app got onto a Linux computer, which decides how it updates. */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { IDENTITY } from '../appIdentities.mjs';
import type { UpdateAction } from '../types';
import { isPrerelease } from '../utils/semver';
import type { Release } from './installer';

const execFileAsync = promisify(execFile);

export type InstallKind = 'managed' | 'deb' | 'pacman' | 'by-hand';

/**
 * The folder the install script made, if it made this copy: `executable` is
 * `<root>/versions/<version>/ouijit`, and install.json is the script's mark.
 */
export function managedRoot(executable: string): string | null {
  const versions = path.dirname(path.dirname(executable));
  if (path.basename(versions) !== 'versions') return null;
  const root = path.dirname(versions);
  try {
    const record = JSON.parse(fs.readFileSync(path.join(root, 'install.json'), 'utf8')) as Record<string, unknown>;
    return record.schema === 1 && record.app === IDENTITY.slug ? root : null;
  } catch {
    return null;
  }
}

/**
 * The resources ouid takes for its app's, retiring once they are gone. In an
 * install that updates itself they are `current`'s, since an update deletes
 * the version's own.
 */
export function ownerResources(executable: string, resources: string): string {
  const root = managedRoot(executable);
  return root ? path.join(root, 'current', 'resources') : resources;
}

export async function installKind(executable: string): Promise<InstallKind> {
  if (managedRoot(executable)) return 'managed';
  const owns = (command: string, args: string[]) =>
    execFileAsync(command, args, { timeout: 10_000 }).then(
      () => true,
      () => false,
    );
  if (await owns('dpkg-query', ['-S', executable])) return 'deb';
  if (await owns('pacman', ['-Qqo', executable])) return 'pacman';
  return 'by-hand';
}

const INSTALL_COMMAND = 'curl -fsSL https://ouijit.com/install.sh | sh';

/** How a copy the app does not update itself gets `release`. `kind` is null off Linux. */
export function howToUpdate(kind: InstallKind | null, release: Release): { how: string; action: UpdateAction } {
  const ended =
    kind === 'deb'
      ? 'The deb package is no longer maintained.'
      : kind === 'pacman'
        ? 'The AUR package is no longer maintained.'
        : '';
  // The script installs the latest stable release, which for a beta is a step back.
  if (isPrerelease(release.version) || !kind || kind === 'managed')
    return { how: ended, action: { label: 'Download', url: release.url } };
  if (ended)
    return {
      how: `${ended} Install the version that updates itself instead, and your projects and data carry over.`,
      action: { label: 'Install', run: INSTALL_COMMAND, cwd: os.homedir() },
    };
  return {
    how: `Run this in a terminal to install it, and it will update itself from then on: ${INSTALL_COMMAND}`,
    action: { label: 'Copy Command', copy: INSTALL_COMMAND },
  };
}
