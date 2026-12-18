#!/usr/bin/env node
/**
 * Builds from before betas kept to betas take any release above their own
 * version, so a beta numbered at or below the latest release offers its
 * testers that release.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const core = (version) => version.replace(/^v/, '').split(/[-+]/)[0].split('.').map(Number);

function above(a, b) {
  const [x, y] = [core(a), core(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** Why `version` cannot be built as a beta given the published tags, or null if it can. */
export function betaVersionProblem(version, tags) {
  if (!version.split('+')[0].includes('-')) return null;
  const releases = tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  const latest = releases.reduce((best, tag) => (!best || above(tag, best) ? tag : best), null);
  if (!latest || above(version, latest)) return null;
  return `${version} is a beta of ${core(version).join('.')}, which is not above the latest release ${latest}: number it past ${latest.slice(1)}.`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const tags = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin', 'v*'], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.split('refs/tags/')[1])
    .filter(Boolean);
  const problem = betaVersionProblem(version, tags);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  console.log(`${version}: ok`);
}
