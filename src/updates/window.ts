/**
 * Which version a window of a script-made install runs. Every window open at
 * once runs the same one, since a newer app replaces the background server
 * with one an older app refuses. So the first to open takes the newest there
 * is, and the rest take what that one runs until all of them have quit.
 *
 * `.open` is held by every window, and names their version. `.starting` is
 * held while one decides, and by one that is restarting until it has gone, so
 * that no window can open in between. The kernel lets go of both for a window
 * that ends in any way.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { IDENTITY } from '../appIdentities.mjs';
import { getLogger } from '../logger';
import { describeError } from '../utils/describeError';
import { compareVersions } from '../utils/semver';
import { managedRoot } from './installKind';
import { LockFile, currentFolder, isChecked, recordedNames, versionFolder } from './record';

const DECIDE_SECONDS = 20;

/** On the command line once for each time a window has opened another version in its place. */
export const REOPENED = '--reopened';
const MOST_REOPENED = 3;

export class InstallWindow {
  private readonly starting: LockFile;
  private readonly open: LockFile;

  constructor(
    readonly root: string,
    /** The folder in `versions/` this process runs from. */
    readonly folder: string,
  ) {
    this.starting = new LockFile(path.join(root, '.starting'));
    this.open = new LockFile(path.join(root, '.open'));
  }

  /**
   * The executable to run in place of this one, with everything locked until
   * this process has ended; or null to go on with this one.
   */
  instead(): string | null {
    if (!this.starting.take('alone', DECIDE_SECONDS)) {
      this.open.take('shared');
      return null;
    }
    if (this.open.take('alone')) {
      const newest = this.switchToNewest();
      this.open.write(newest);
      if (newest !== this.folder) return this.executable(newest);
    } else {
      const theirs = this.open.read().trim();
      if (theirs !== this.folder && fs.existsSync(this.executable(theirs))) return this.executable(theirs);
    }
    this.open.take('shared');
    this.starting.release();
    return null;
  }

  /** Keeps other windows from opening until this process has ended or `stay` is called. False if one is open already. */
  leave(): boolean {
    if (!this.starting.take('alone', DECIDE_SECONDS)) return false;
    if (this.open.take('alone')) return true;
    this.stay();
    return false;
  }

  stay(): void {
    this.open.take('shared');
    this.starting.release();
  }

  /** With the locks `leave` takes. */
  switchToNewest(): string {
    const target = currentFolder(this.root);
    const ready = recordedNames(this.root, 'versions').filter((name) => isChecked(this.root, name));
    const choices = [this.folder, ...ready];
    if (target && fs.existsSync(this.executable(target))) choices.push(target);
    const newest = choices.sort(compareVersions).at(-1)!;
    if (newest !== target && ready.includes(newest)) {
      const current = path.join(this.root, 'current');
      fs.rmSync(`${current}.new`, { force: true });
      fs.symlinkSync(path.join('versions', newest), `${current}.new`);
      fs.renameSync(`${current}.new`, current);
    }
    return newest;
  }

  executable(name: string): string {
    return path.join(versionFolder(this.root, name), IDENTITY.slug);
  }

  close(): void {
    this.open.release();
    this.starting.release();
  }
}

let here: InstallWindow | null = null;

/** This process's, if the install script made its copy of the app. */
export function thisWindow(): InstallWindow | null {
  const root = managedRoot(process.execPath);
  if (root && here?.root !== root) here = new InstallWindow(root, path.basename(path.dirname(process.execPath)));
  return root ? here : null;
}

/** Opens the version this window has to be instead of this one. False if this is it. */
export function openRightVersion(relaunch: (executable: string, args: string[]) => void): boolean {
  const window = thisWindow();
  if (!window) return false;
  try {
    const executable = window.instead();
    const args = process.argv.slice(1);
    if (!executable) return false;
    if (args.filter((arg) => arg === REOPENED).length < MOST_REOPENED) {
      relaunch(executable, [...args, REOPENED]);
      return true;
    }
  } catch (error) {
    getLogger()
      .scope('updater:linux')
      .warn('could not choose a version', { error: describeError(error) });
  }
  window.stay();
  return false;
}
