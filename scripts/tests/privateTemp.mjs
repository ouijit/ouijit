import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A new folder for a run, out of the temp folder, which sandboxed agents can
 * read: what runs in it keeps working credentials there. A sandbox that cannot
 * make one outside the temp folder gets one in it.
 *
 * Short, as a socket's whole path has to fit in 104 bytes.
 */
export function privateTemp(prefix) {
  const make = (dir) => fs.realpathSync(fs.mkdtempSync(path.join(dir, prefix)));
  const own = path.join(os.homedir(), '.cache', 'ouijit-tests');
  try {
    fs.mkdirSync(own, { recursive: true, mode: 0o700 });
    return make(own);
  } catch {
    return make('/tmp');
  }
}
