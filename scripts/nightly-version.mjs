#!/usr/bin/env node
// Prints the version for a nightly built now, such as 1.13.1-nightly.20261222:
// a prerelease of the release that comes next, so it sorts above the last one.
//
// Usage: node scripts/nightly-version.mjs <latest-release-tag> [published-nightly-tag...]

import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { identityFor } from '../src/appIdentities.mjs';
import { compareVersions } from '../src/utils/semver.ts';

/** What `version` leads up to: a prerelease its own release, a release the next patch. */
function nextRelease(version) {
  const [core, prerelease] = version.split('-');
  if (prerelease) return core;
  const [major, minor, patch] = core.split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

export function nightlyVersion({ packageVersion, latestRelease, date, published }) {
  const [base] = [packageVersion, latestRelease].map(nextRelease).sort((a, b) => compareVersions(b, a));
  const version = `${base}-nightly.${date.toISOString().slice(0, 10).replaceAll('-', '')}`;
  let candidate = version;
  for (let n = 2; published.includes(candidate); n++) candidate = `${version}.${n}`;
  return candidate;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [release, ...tags] = process.argv.slice(2);
  if (!release) {
    console.error('Usage: node scripts/nightly-version.mjs <latest-release-tag> [published-nightly-tag...]');
    process.exit(1);
  }
  console.log(
    nightlyVersion({
      packageVersion: JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
      latestRelease: release.slice(identityFor(false).releaseTagPrefix.length),
      date: new Date(),
      published: tags.map((tag) => tag.slice(identityFor(true).releaseTagPrefix.length)),
    }),
  );
}
