/**
 * Everything that has to differ between Ouijit and Ouijit Nightly for both to
 * be installed, and running, on one machine. Set when the app is built, by
 * buildIdentity.mts; undefined wherever that build step is not in play (tests,
 * the website), which reads as stable.
 */
declare const __OUIJIT_NIGHTLY__: boolean | undefined;
declare const __OUIJIT_BUILD_SHA__: string | undefined;

export const isNightly = typeof __OUIJIT_NIGHTLY__ !== 'undefined' && __OUIJIT_NIGHTLY__;
const buildSha = typeof __OUIJIT_BUILD_SHA__ !== 'undefined' ? __OUIJIT_BUILD_SHA__ : '';

/** What the user reads. */
export const PRODUCT_NAME = isNightly ? 'Ouijit Nightly' : 'Ouijit';

/** Electron's `app.name`: the packaged productName, which names the default userData dir and the keychain item. */
export const APP_NAME = isNightly ? 'ouijit-nightly' : 'ouijit';

/** Names things in namespaces both apps share: git refs, sandbox profiles, agent plugins, link URLs. */
export const APP_SLUG = isNightly ? 'ouijit-nightly' : 'ouijit';

/** Folder under `~` and `~/.config`. No spaces: shell scripts spell the latter. */
export const APP_FOLDER = isNightly ? 'Ouijit-nightly' : 'Ouijit';

/** The other app's, whose agent wrappers must never be taken for the real agents. */
export const OTHER_APP_FOLDER = isNightly ? 'Ouijit' : 'Ouijit-nightly';

export const LINK_SCHEME = `${APP_SLUG}:`;

/** ouid's bundle id, and what its launchd labels start with. forge.config.ts signs it as the same. */
export const OUID_ID = isNightly ? 'com.ouijit.nightly.ouid' : 'com.ouijit.ouid';

/** What ouid installs into, and keeps its data in, under `~` on a machine reached over SSH. */
export const REMOTE_FOLDER = `.${APP_SLUG}`;

/** Release tags are this and the version. forge.config.ts publishes under the same prefixes. */
export const RELEASE_TAG_PREFIX = isNightly ? 'nightly-' : 'v';

/** The version as a bug report should quote it: a nightly's names the commit it was built from. */
export function displayVersion(version: string): string {
  return isNightly && buildSha ? `${version}+${buildSha}` : version;
}
