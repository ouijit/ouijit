import * as path from 'node:path';

const HEADER = 'Authorization: ';

export function sessionsDirIn(ouidDir: string): string {
  return path.join(ouidDir, 'sessions');
}

/**
 * Where a session's own credential is. A terminal opened by a version that did
 * not name the file finds it by this path, so moving it strands those still running.
 */
export function credentialFileIn(ouidDir: string, sessionId: string): string {
  return path.join(sessionsDirIn(ouidDir), sessionId, 'credential');
}

/** A whole header line, as curl's `-H @-` reads one. */
export function credentialText(token: string): string {
  return `${HEADER}Bearer ${token}\n`;
}

/** The header's value, from a credential file's text. */
export function authorizationIn(text: string): string {
  return text.trim().slice(HEADER.length);
}
