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
import { getLogger } from '../logger';
import { describeError } from '../utils/describeError';
import { compareVersions } from '../utils/semver';
import { installOf, managedRoot } from './installKind';
import { LockFile, canRun, currentFolder, executableOf, isChecked, recordedNames } from './record';

const DECIDE_SECONDS = 20;
/** Restarting windows and uninstalling hold `.starting` for longer than one wait. */
const MOST_TRIES = 3;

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
   * this process has ended; or null to go on with this one, which holds its
   * lock by then. Throws if the locks can't be had, and then neither may run.
   */
  instead(waitSeconds = DECIDE_SECONDS): string | null {
    let tries = 1;
    while (!this.starting.take('alone', waitSeconds)) {
      if (tries++ === MOST_TRIES) throw new Error('another window kept its lock');
    }
    // It may have been uninstalled during the wait.
    if (!recordedNames(this.root, 'versions').includes(this.folder)) {
      this.close();
      throw new Error('this version is no longer installed');
    }
    if (this.open.take('alone')) {
      const newest = this.switchToNewest();
      this.open.write(newest);
      if (newest !== this.folder) return executableOf(this.root, newest);
    } else {
      const theirs = this.open.read().trim();
      if (theirs !== this.folder && canRun(this.root, theirs)) return executableOf(this.root, theirs);
    }
    if (!this.stay()) throw new Error('this window could not take its lock');
    return null;
  }

  /** Keeps other windows from opening until this process has ended or `stay` is called. False if one is open already. */
  leave(): boolean {
    if (!this.starting.take('alone', DECIDE_SECONDS)) return false;
    if (this.open.take('alone')) return true;
    this.stay();
    return false;
  }

  /** False if this window does not have its lock after all. */
  stay(): boolean {
    const held = this.open.take('shared');
    this.starting.release();
    return held;
  }

  /** `stay`, for a window that could not choose a version but still keeps others from doing so. */
  keep(): boolean {
    return this.starting.held && this.stay();
  }

  /** With the locks `leave` takes. */
  switchToNewest(): string {
    const target = currentFolder(this.root);
    const ready = recordedNames(this.root, 'versions').filter((name) => isChecked(this.root, name));
    const choices = [this.folder, ...ready];
    if (target && canRun(this.root, target)) choices.push(target);
    const newest = choices.sort(compareVersions).at(-1)!;
    if (newest !== target && ready.includes(newest)) {
      const current = path.join(this.root, 'current');
      fs.rmSync(`${current}.new`, { force: true });
      fs.symlinkSync(path.join('versions', newest), `${current}.new`);
      fs.renameSync(`${current}.new`, current);
    }
    return newest;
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
  return root ? windowIn(root) : null;
}

function windowIn(root: string): InstallWindow {
  if (here?.root !== root) here = new InstallWindow(root, path.basename(path.dirname(process.execPath)));
  return here;
}

/**
 * Whether this process is the one to start: it may have opened another version
 * in its place, or be `refused`, with its locks not to be had, or `damaged`.
 */
export function openRightVersion(
  relaunch: (executable: string, args: string[]) => void,
  waitSeconds?: number,
): 'start' | 'reopened' | 'refused' | 'damaged' {
  const { root, state } = installOf(process.execPath);
  if (state !== 'managed') return state === 'damaged' ? 'damaged' : 'start';
  const window = windowIn(root);
  try {
    const executable = window.instead(waitSeconds);
    const args = process.argv.slice(1);
    if (!executable) return 'start';
    if (args.filter((arg) => arg === REOPENED).length < MOST_REOPENED) {
      relaunch(executable, [...args, REOPENED]);
      return 'reopened';
    }
  } catch (error) {
    getLogger()
      .scope('updater:linux')
      .warn('could not choose a version', { error: describeError(error) });
  }
  return window.keep() ? 'start' : 'refused';
}
