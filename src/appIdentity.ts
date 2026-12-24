import { identityFor } from './appIdentities.mjs';

/**
 * Set when the app is built, by buildIdentity.mjs; undefined wherever that
 * build step is not in play (tests, the website), which reads as stable.
 */
declare const __OUIJIT_NIGHTLY__: boolean | undefined;
declare const __OUIJIT_BUILD_SHA__: string | undefined;

export const isNightly = typeof __OUIJIT_NIGHTLY__ !== 'undefined' && __OUIJIT_NIGHTLY__;
const buildSha = typeof __OUIJIT_BUILD_SHA__ !== 'undefined' ? __OUIJIT_BUILD_SHA__ : '';

const identity = identityFor(isNightly);

export const PRODUCT_NAME = identity.productName;

/** Also Electron's `app.name`, which names the default userData dir and the keychain item. */
export const APP_SLUG = identity.slug;

export const APP_FOLDER = identity.folder;

/** The other app's, whose agent wrappers must never be taken for the real agents. */
export const OTHER_APP_FOLDER = identityFor(!isNightly).folder;

export const LINK_SCHEME = identity.linkScheme;
export const LINK_PREFIX = `${LINK_SCHEME}//`;

export const OUID_ID = identity.ouidId;

export const REMOTE_FOLDER = identity.remoteFolder;

export const RELEASE_TAG_PREFIX = identity.releaseTagPrefix;

export const ENV_PREFIX = identity.envPrefix;

/** The version as a bug report should quote it: a nightly's names the commit it was built from. */
export function displayVersion(version: string): string {
  return buildSha ? `${version}+${buildSha}` : version;
}
