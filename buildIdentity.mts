// Which app a build is: Ouijit, or Ouijit Nightly with OUIJIT_NIGHTLY=1.
import { execFileSync } from 'node:child_process';
import { identityFor } from './src/appIdentities.ts';

export const nightly = process.env.OUIJIT_NIGHTLY === '1';
export const identity = identityFor(nightly);

function buildSha(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** Compile-time constants src/appIdentity.ts reads. */
export const identityDefines = {
  __OUIJIT_NIGHTLY__: JSON.stringify(nightly),
  __OUIJIT_BUILD_SHA__: JSON.stringify(nightly ? buildSha() : ''),
};
