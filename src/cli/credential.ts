import * as fs from 'node:fs';
import * as path from 'node:path';
import { authorizationIn, credentialFileIn } from '../credentialFile';
import { CREDENTIAL_FILE_VARIABLE } from '../sandbox/contract';

function read(file: string): string | null {
  try {
    return authorizationIn(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function inSession(): boolean {
  return !!(process.env[CREDENTIAL_FILE_VARIABLE] || process.env['OUIJIT_API_TOKEN']);
}

/** What this session's requests are authorized with; null outside one. */
export function readAuthorization(): string | null {
  const named = process.env[CREDENTIAL_FILE_VARIABLE];
  if (named) {
    const authorization = read(named);
    if (authorization) return authorization;
    throw new Error(`cannot read ${named}; a sandbox has to allow reading the file $${CREDENTIAL_FILE_VARIABLE} names`);
  }
  // A terminal opened by 1.15 or earlier was not told of the file. One in a sandbox
  // cannot read it either, and goes on with the token it was started with.
  const { OUIJIT_USER_DATA: userData, OUIJIT_SESSION_ID: id, OUIJIT_API_TOKEN: token } = process.env;
  const kept = userData && id ? read(credentialFileIn(path.join(userData, 'ouid'), id)) : null;
  return kept ?? (token ? `Bearer ${token}` : null);
}
