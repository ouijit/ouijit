/**
 * What an installed ouid is, and whether this build's should replace it: the
 * same decisions for this computer's install and another machine's.
 */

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
 * Order of two builds: by semver, a prerelease before its release, then by
 * the build stamp after `+`.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (version: string) => {
    const [main = '', stamp = ''] = version.split('+');
    const dash = main.indexOf('-');
    const core = (dash < 0 ? main : main.slice(0, dash)).split('.').map((part) => Number(part) || 0);
    return { core, pre: dash < 0 ? '' : main.slice(dash + 1), stamp: Number(stamp) || 0 };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  if (x.pre !== y.pre) {
    if (!x.pre) return 1;
    if (!y.pre) return -1;
    const xs = x.pre.split('.');
    const ys = y.pre.split('.');
    for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
      if (xs[i] === undefined) return -1;
      if (ys[i] === undefined) return 1;
      const [xn, yn] = [Number(xs[i]), Number(ys[i])];
      const diff = !isNaN(xn) && !isNaN(yn) ? xn - yn : xs[i].localeCompare(ys[i]);
      if (diff) return Math.sign(diff);
    }
  }
  return Math.sign(x.stamp - y.stamp);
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
