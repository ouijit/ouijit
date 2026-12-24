import * as os from 'node:os';
import * as path from 'node:path';
import { APP_FOLDER } from './appIdentity';

/** The Ouijit dir holding the agent wrapper scripts (under bin/) and the CLI reference. */
export function getOuijitDir(folder = APP_FOLDER): string {
  return path.join(os.homedir(), '.config', folder);
}

export function getWrapperBinDir(folder = APP_FOLDER): string {
  return path.join(getOuijitDir(folder), 'bin');
}
