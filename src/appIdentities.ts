export interface AppIdentity {
  /** What the user reads, and the macOS bundle's name. */
  productName: string;
  /** Names things in namespaces both apps share: the package, git refs, sandbox profiles, agent plugins, links. */
  slug: string;
  /** Folder under `~` and `~/.config`. No spaces: shell scripts spell the latter. */
  folder: string;
  appBundleId: string;
  /** ouid's bundle id, and what its launchd labels start with. */
  ouidId: string;
  releaseTagPrefix: string;
  icons: string;
  envPrefix: string;
  /** What ouid installs into, and keeps its data in, under `~` on a machine reached over SSH. */
  remoteFolder: string;
  linkScheme: string;
}

export function identityFor(nightly: boolean): AppIdentity {
  const slug = nightly ? 'ouijit-nightly' : 'ouijit';
  return {
    productName: nightly ? 'Ouijit Nightly' : 'Ouijit',
    slug,
    folder: nightly ? 'Ouijit-nightly' : 'Ouijit',
    appBundleId: nightly ? 'com.ouijit.nightly' : 'com.electron.ouijit',
    ouidId: nightly ? 'com.ouijit.nightly.ouid' : 'com.ouijit.ouid',
    releaseTagPrefix: nightly ? 'nightly-' : 'v',
    icons: nightly ? 'src/assets/icons-nightly' : 'src/assets/icons',
    envPrefix: nightly ? 'OUIJIT_NIGHTLY' : 'OUIJIT',
    remoteFolder: `.${slug}`,
    linkScheme: `${slug}:`,
  };
}
