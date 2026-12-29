/** What downloads an update and puts it in place, which differs by how this copy of the app was installed. */

import { IDENTITY, assetName } from '../appIdentities.mjs';

export interface Release {
  version: string;
  url: string;
  assets: { name: string; url: string }[];
}

export function assetOf(release: Release, platform: NodeJS.Platform, extension: string) {
  const name = assetName(IDENTITY, platform, process.arch, extension);
  return release.assets.find((asset) => asset.name === name);
}

/** A test feed offers a build under no version it can be asked for by. */
export type UpdateSource = { release: Release } | { feed: string };

export type Outcome =
  | { kind: 'downloaded'; version: string | null }
  | { kind: 'none' }
  /** `again`: worth asking for the same version later, since nothing was wrong with it. */
  | { kind: 'error'; reason?: string; again?: boolean };

export interface InstallerEvents {
  /** An update is on its way. Told again as long as it keeps arriving. */
  downloading(): void;
  /** It is ready for the next restart. Told before `download` resolves. */
  downloaded(version: string | null): void;
  /** Restarting for it was not possible, and the app is still running. */
  installFailed(error: Error): void;
}

export interface UpdateInstaller {
  takes(release: Release): boolean;
  /** One at a time: a second call joins the first. */
  download(source: UpdateSource): Promise<Outcome>;
  readonly downloading: boolean;
  /** Stop waiting for a download that has gone quiet. */
  giveUp(): void;
  /** Why a restart now would not open what was downloaded, for the user; or null, and then only `restart` may follow. */
  prepareRestart(): string | null;
  /** Quit, and open again on what was downloaded. */
  restart(): void | Promise<void>;
  /** The app is quitting. */
  close(): void;
  /** Deletes what updates before this version left, once this one is known to run. */
  removeOldVersions(): Promise<void>;
}
