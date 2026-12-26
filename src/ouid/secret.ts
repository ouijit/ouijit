import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getUserDataPath, ouidSocketPathFor } from '../paths';
import { connectSocket, type Connection } from './wire';

/**
 * What a client shows ouid to be served. Every process of the user's can
 * connect to the socket, a sandboxed one included, as neither Seatbelt under
 * nono's open network nor Landlock stops a connection; only one that can read
 * this file may make calls. No sandbox may be granted the folder it is in.
 */
function secretFile(userData: string): string {
  return path.join(userData, 'ouid', 'secret');
}

function readSecret(userData: string): string | undefined {
  try {
    return fs.readFileSync(secretFile(userData), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The install's secret, made the first time. */
export function ensureSecret(userData = getUserDataPath()): string {
  const kept = readSecret(userData);
  if (kept) return kept;
  const secret = randomBytes(32).toString('hex');
  const file = secretFile(userData);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const written = `${file}.${process.pid}`;
  fs.writeFileSync(written, secret, { mode: 0o600 });
  fs.renameSync(written, file);
  return secret;
}

export function sameSecret(given: unknown, secret: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return typeof given === 'string' && timingSafeEqual(digest(given), digest(secret));
}

/** Connect to the ouid serving `userData`, as a client it answers. */
export function connectOuid(userData = getUserDataPath(), options: { timeoutMs?: number } = {}): Promise<Connection> {
  return connectSocket(ouidSocketPathFor(userData), { ...options, secret: readSecret(userData) });
}
