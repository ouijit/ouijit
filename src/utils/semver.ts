/**
 * Comparing app versions: semver, with a prerelease before its release, then
 * the build stamp after `+`. Not a semver library: the stamp is a number.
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

export function semverGt(a: string, b: string): boolean {
  return compareVersions(a, b) > 0;
}

export function versionAtLeast(version: string, minimum: string): boolean {
  return compareVersions(version, minimum) >= 0;
}

export function isPrerelease(version: string): boolean {
  return version.split('+')[0].includes('-');
}
