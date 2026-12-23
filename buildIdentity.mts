// Which app a build is: Ouijit, or Ouijit Nightly with OUIJIT_NIGHTLY=1. Read by
// the Vite configs, the CLI build and forge.config.ts, so one variable switches
// the packaging and the code together.
import { execFileSync } from 'node:child_process';

export const nightly = process.env.OUIJIT_NIGHTLY === '1';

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
