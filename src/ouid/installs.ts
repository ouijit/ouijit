/**
 * What an installed ouid is, and whether this build's should replace it: the
 * same decisions for this computer's install and another machine's.
 */

import { compareVersions } from '../utils/semver';
import { GENERATION } from './wire';

/** Files an install writes beside ouid.cjs, read back to tell what it holds. */
export interface Stamps {
  version?: string;
  runtime?: string;
  generation?: string;
}

/** Which Node runs it is part of what is installed: one that changes means installing again. */
export function stampsFor(version: string, runtime: string): Required<Stamps> {
  return { version, runtime, generation: String(GENERATION) };
}

/**
 * `newer`: never install over it, since another computer, or a newer copy of
 * the app, put it there and still talks to it.
 */
export function installDecision(installed: Stamps, ours: Required<Stamps>): 'current' | 'newer' | 'install' {
  if (!installed.version) return 'install';
  if (compareVersions(installed.version, ours.version) > 0) return 'newer';
  const same =
    installed.version === ours.version &&
    installed.runtime === ours.runtime &&
    installed.generation === ours.generation;
  return same ? 'current' : 'install';
}
