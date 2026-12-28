/**
 * The names each app Ouijit ships as is installed and released under.
 * `website/public/install.sh` carries the same values, since it can import nothing.
 */
export const APP_IDENTITIES = {
  stable: {
    productName: 'Ouijit',
    /** The executable, the menu entry, the icon, the command and the install folder. */
    slug: 'ouijit',
    tagPrefix: 'v',
    /** Release files are `<assetPrefix>-<platform>-<arch>.<extension>`. */
    assetPrefix: 'ouijit',
  },
};

/** The app this build is. */
export const IDENTITY = APP_IDENTITIES.stable;

/** @param {{ assetPrefix: string }} identity @param {string} platform @param {string} arch */
export function assetBase(identity, platform, arch) {
  return `${identity.assetPrefix}-${platform}-${arch}`;
}

/** @param {{ assetPrefix: string }} identity @param {string} platform @param {string} arch @param {string} extension */
export function assetName(identity, platform, arch, extension) {
  return `${assetBase(identity, platform, arch)}.${extension}`;
}
