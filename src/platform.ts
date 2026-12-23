import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { userEnvLoaded } from './userEnv';

const execFileAsync = promisify(execFile);

// NSFileManager rather than Finder: moving to the Trash through Finder asks for Automation access.
const NS_TRASH = `function run(argv) {
  ObjC.import('Foundation');
  const error = Ref();
  const url = $.NSURL.fileURLWithPath(argv[0]);
  if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url, null, error)) {
    throw new Error(ObjC.unwrap(error[0].localizedDescription));
  }
}`;

/** A `trash` on the user's PATH: macOS's own from 15 on, or trash-cli. False where there is none. */
async function trashCommand(p: string): Promise<boolean> {
  await userEnvLoaded();
  try {
    await execFileAsync('trash', [p]);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** The freedesktop.org Trash in the user's home, with the record a file manager restores it from. */
async function freedesktopTrash(p: string): Promise<void> {
  const trash = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Trash');
  await fs.mkdir(path.join(trash, 'files'), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(trash, 'info'), { recursive: true, mode: 0o700 });
  const base = path.basename(p);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}.${n}`;
    const info = path.join(trash, 'info', `${name}.trashinfo`);
    try {
      const now = new Date();
      const deleted = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
      await fs.writeFile(info, `[Trash Info]\nPath=${encodeURI(p)}\nDeletionDate=${deleted}\n`, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    const target = path.join(trash, 'files', name);
    try {
      await fs.rename(p, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
        await fs.rm(info, { force: true });
        throw error;
      }
      await fs.cp(p, target, { recursive: true, verbatimSymlinks: true });
      await fs.rm(p, { recursive: true, force: true });
    }
    return;
  }
}

/** Into the system Trash. Deleted outright only on a system with no Trash. */
export async function trashItem(p: string): Promise<void> {
  if (await trashCommand(p)) return;
  if (process.platform === 'darwin') {
    await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', NS_TRASH, p]);
  } else if (process.platform === 'linux') {
    await freedesktopTrash(p);
  } else {
    await fs.rm(p, { recursive: true, force: true });
  }
}
