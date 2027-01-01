import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { credentialText } from '../credentialFile';

/** A credential file holding `token`, for what a test runs as a session. */
export function tokenFile(token: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ouijit-token-')), 'credential');
  fs.writeFileSync(file, credentialText(token), { mode: 0o600 });
  return file;
}
